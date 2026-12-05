import crypto from 'node:crypto';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../shared/protocol.ts';

/**
 * Hache une clé haute entropie (adminKey ou playerSecret) avec un sel aléatoire de 16 octets.
 * Format: "sha256$<saltHex>$<digestHex>"
 */
export function hashToken(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHash('sha256').update(`${salt}:${secret}`).digest('hex');
  return `sha256$${salt}$${digest}`;
}

/**
 * Hache un mot de passe de salle choisi par un humain via scrypt (résistant au cassage hors ligne).
 * Format: "scrypt$<saltHex>$<derivedKeyHex>"
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyToken(secret: string | undefined, storedHash: string): boolean {
  if (!secret || typeof secret !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [algo, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;

  const expectedDigest = Buffer.from(expectedHex, 'hex');
  if (algo === 'sha256') {
    const actualDigest = crypto.createHash('sha256').update(`${salt}:${secret}`).digest();
    if (actualDigest.length !== expectedDigest.length) return false;
    return crypto.timingSafeEqual(actualDigest, expectedDigest);
  }
  if (algo === 'scrypt') {
    const actualDigest = crypto.scryptSync(secret, salt, expectedDigest.length);
    if (actualDigest.length !== expectedDigest.length) return false;
    return crypto.timingSafeEqual(actualDigest, expectedDigest);
  }
  return false;
}

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    const idx = crypto.randomInt(0, ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[idx];
  }
  return code;
}

export function generateAdminKey(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function generateEventId(): string {
  return crypto.randomUUID();
}

const ADMIN_SESSION_TOKEN_PREFIX = 'adm1';
const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 h
let fallbackSigningKey: Buffer | null = null;

function getAdminSessionSigningKey(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  if (!fallbackSigningKey) {
    fallbackSigningKey = crypto.randomBytes(32);
  }
  return fallbackSigningKey;
}

/**
 * Émet un jeton de session admin signé (HMAC-SHA256) lié à une salle précise et à son créateur.
 * Conservé uniquement en mémoire côté client (jamais écrit en localStorage).
 */
export function mintCreatorAdminToken(roomCode: string, creatorPlayerId: string): string {
  const payload = {
    c: roomCode.trim().toUpperCase(),
    p: creatorPlayerId.trim(),
    e: Date.now() + ADMIN_SESSION_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAdminSessionSigningKey())
    .update(`${ADMIN_SESSION_TOKEN_PREFIX}.${encodedPayload}`)
    .digest('base64url');
  return `${ADMIN_SESSION_TOKEN_PREFIX}.${encodedPayload}.${sig}`;
}

export function verifyCreatorAdminToken(
  token: string | undefined,
  expectedRoomCode: string,
  expectedCreatorPlayerId: string | null | undefined
): boolean {
  if (!token || typeof token !== 'string' || !expectedCreatorPlayerId) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [prefix, encodedPayload, providedSig] = parts;
  if (prefix !== ADMIN_SESSION_TOKEN_PREFIX || !encodedPayload || !providedSig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getAdminSessionSigningKey())
    .update(`${prefix}.${encodedPayload}`)
    .digest();

  let providedSigBuf: Buffer;
  try {
    providedSigBuf = Buffer.from(providedSig, 'base64url');
  } catch {
    return false;
  }
  if (providedSigBuf.length !== expectedSig.length) return false;
  if (!crypto.timingSafeEqual(providedSigBuf, expectedSig)) return false;

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as { c?: unknown; p?: unknown; e?: unknown };
    if (
      typeof parsed.c !== 'string' ||
      typeof parsed.p !== 'string' ||
      typeof parsed.e !== 'number'
    ) {
      return false;
    }
    if (!Number.isFinite(parsed.e) || parsed.e <= Date.now()) {
      return false;
    }
    return (
      parsed.c === expectedRoomCode.trim().toUpperCase() &&
      parsed.p === expectedCreatorPlayerId.trim()
    );
  } catch {
    return false;
  }
}
