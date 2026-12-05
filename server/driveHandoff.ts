import crypto from 'node:crypto';

const HANDOFF_TTL_MS = 5 * 60_000;
const HANDOFF_READY_TTL_MS = 2 * 60_000;
const SETUP_SESSION_TTL_MS = 30 * 60_000;
const MAX_PENDING_HANDOFFS = 100;
const MAX_SETUP_SESSIONS = 50;

export const OWNER_SETUP_TOKEN_PREFIX = 'setup_';

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,64}$/;
const HANDOFF_ID_RE = /^[A-Za-z0-9_-]{24,64}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{32,128}$/;

interface HandoffEntry {
  challenge: string;
  status: 'pending' | 'ready';
  expiresAt: number;
  accessToken: string | null;
  ownerEmail: string | null;
}

interface SetupSessionEntry {
  accessToken: string;
  ownerEmail: string | null;
  expiresAt: number;
}

export type HandoffStartResult =
  | { ok: true; handoffId: string; expiresInSeconds: number }
  | { ok: false; statusCode: number; error: string };

export type HandoffCompleteResult =
  | { ok: true }
  | { ok: false; statusCode: number; error: string };

export type HandoffClaimResult =
  | { ok: true; status: 'pending' }
  | {
      ok: true;
      status: 'ready';
      setupToken: string;
      owner: { email: string | null };
    }
  | { ok: false; statusCode: number; error: string };

export type ResolvedSetupToken =
  | { isSetupToken: false }
  | { isSetupToken: true; accessToken: string | null; ownerEmail: string | null };

function computePkceChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Gestionnaire en mémoire vive du relais PKCE (S256) permettant à l'application Android
 * d'ouvrir le navigateur système pour la connexion Google Drive (RFC 8252) tout en
 * gardant le jeton OAuth2 Google strictement côté serveur.
 */
export class DriveHandoffStore {
  private readonly handoffs = new Map<string, HandoffEntry>();
  private readonly setupSessions = new Map<string, SetupSessionEntry>();

  private prune(now: number): void {
    for (const [id, entry] of this.handoffs.entries()) {
      if (entry.expiresAt <= now) {
        this.handoffs.delete(id);
      }
    }
    for (const [token, session] of this.setupSessions.entries()) {
      if (session.expiresAt <= now) {
        this.setupSessions.delete(token);
      }
    }
  }

  start(rawChallenge: unknown, now = Date.now()): HandoffStartResult {
    const challenge = typeof rawChallenge === 'string' ? rawChallenge.trim() : '';
    if (!CHALLENGE_RE.test(challenge)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Paramètre de sécurité (challenge PKCE) invalide.',
      };
    }

    this.prune(now);
    while (this.handoffs.size >= MAX_PENDING_HANDOFFS) {
      const oldestKey = this.handoffs.keys().next().value;
      if (!oldestKey) break;
      this.handoffs.delete(oldestKey);
    }

    const handoffId = crypto.randomBytes(24).toString('base64url');
    this.handoffs.set(handoffId, {
      challenge,
      status: 'pending',
      expiresAt: now + HANDOFF_TTL_MS,
      accessToken: null,
      ownerEmail: null,
    });

    return {
      ok: true,
      handoffId,
      expiresInSeconds: Math.floor(HANDOFF_TTL_MS / 1000),
    };
  }

  complete(
    rawHandoffId: unknown,
    accessToken: string,
    ownerEmail: string | null,
    now = Date.now()
  ): HandoffCompleteResult {
    const handoffId = typeof rawHandoffId === 'string' ? rawHandoffId.trim() : '';
    if (!HANDOFF_ID_RE.test(handoffId)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Identifiant de session de connexion invalide.',
      };
    }

    this.prune(now);
    const entry = this.handoffs.get(handoffId);
    if (!entry) {
      return {
        ok: false,
        statusCode: 404,
        error: 'Session de connexion introuvable ou expirée. Relancez depuis l’application.',
      };
    }
    if (entry.status !== 'pending') {
      return {
        ok: false,
        statusCode: 409,
        error: 'Cette session de connexion a déjà été utilisée.',
      };
    }

    entry.status = 'ready';
    entry.accessToken = accessToken;
    entry.ownerEmail = ownerEmail;
    entry.expiresAt = Math.min(entry.expiresAt, now + HANDOFF_READY_TTL_MS);

    return { ok: true };
  }

  claim(
    rawHandoffId: unknown,
    rawVerifier: unknown,
    now = Date.now()
  ): HandoffClaimResult {
    const handoffId = typeof rawHandoffId === 'string' ? rawHandoffId.trim() : '';
    const verifier = typeof rawVerifier === 'string' ? rawVerifier.trim() : '';
    if (!HANDOFF_ID_RE.test(handoffId) || !VERIFIER_RE.test(verifier)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Paramètres de récupération de session invalides.',
      };
    }

    this.prune(now);
    const entry = this.handoffs.get(handoffId);
    if (!entry) {
      return {
        ok: false,
        statusCode: 404,
        error: 'Session de connexion expirée. Relancez la connexion Google Drive.',
      };
    }

    const computedChallenge = computePkceChallenge(verifier);
    if (!timingSafeStringEqual(computedChallenge, entry.challenge)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Vérification de sécurité de la session refusée.',
      };
    }

    if (entry.status !== 'ready' || !entry.accessToken) {
      return { ok: true, status: 'pending' };
    }

    // Usage unique : suppression atomique immédiate dès récupération
    const { accessToken, ownerEmail } = entry;
    this.handoffs.delete(handoffId);

    while (this.setupSessions.size >= MAX_SETUP_SESSIONS) {
      const oldestKey = this.setupSessions.keys().next().value;
      if (!oldestKey) break;
      this.setupSessions.delete(oldestKey);
    }

    const setupToken = `${OWNER_SETUP_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
    this.setupSessions.set(setupToken, {
      accessToken,
      ownerEmail,
      expiresAt: now + SETUP_SESSION_TTL_MS,
    });

    return {
      ok: true,
      status: 'ready',
      setupToken,
      owner: { email: ownerEmail },
    };
  }

  resolveSetupToken(bearerToken: string, now = Date.now()): ResolvedSetupToken {
    if (!bearerToken.startsWith(OWNER_SETUP_TOKEN_PREFIX)) {
      return { isSetupToken: false };
    }
    this.prune(now);
    const session = this.setupSessions.get(bearerToken);
    if (!session) {
      return { isSetupToken: true, accessToken: null, ownerEmail: null };
    }
    return {
      isSetupToken: true,
      accessToken: session.accessToken,
      ownerEmail: session.ownerEmail,
    };
  }

  revokeSetupToken(bearerToken: string): void {
    if (bearerToken.startsWith(OWNER_SETUP_TOKEN_PREFIX)) {
      this.setupSessions.delete(bearerToken);
    }
  }

  clear(): void {
    this.handoffs.clear();
    this.setupSessions.clear();
  }
}
