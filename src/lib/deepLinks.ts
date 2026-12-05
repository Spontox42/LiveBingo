import { normalizeRoomCode, ROOM_CODE_LENGTH } from '../../shared/protocol.ts';

export interface ParsedBingoLink {
  code: string;
  adminKey: string | null;
  isTv: boolean;
  /** Route interne React Router (ex. "/r/A7K9P2" ou "/r/A7K9P2#admin=...") */
  targetPath: string;
}

const VALID_ADMIN_KEY_RE = /^[A-Za-z0-9._~-]{8,256}$/;

function extractAdminKeyFromFragment(rawHash: string): string | null {
  const clean = rawHash.replace(/^#/, '').trim();
  if (!clean) return null;
  const params = new URLSearchParams(clean);
  const candidate = params.get('admin')?.trim() ?? '';
  if (!candidate || !VALID_ADMIN_KEY_RE.test(candidate)) {
    return null;
  }
  return candidate;
}

function buildTargetPath(code: string, isTv: boolean, adminKey: string | null): string {
  const basePath = isTv ? `/r/${code}/tv` : `/r/${code}`;
  if (!isTv && adminKey) {
    return `${basePath}#admin=${encodeURIComponent(adminKey)}`;
  }
  return basePath;
}

/**
 * Analyse un texte scanné par QR code ou reçu via un lien profond Android :
 * - Code simple à 6 caractères (ex. "A7K9P2", "a7k-9p2")
 * - Lien web complet (ex. "https://user.github.io/bingo-live/r/A7K9P2#admin=...")
 * - Schéma natif (ex. "bingolive://r/A7K9P2", "bingolive://r/A7K9P2#admin=...")
 * - Mode TV (ex. "https://.../r/A7K9P2/tv")
 */
export function parseBingoLink(rawInput: string | null | undefined): ParsedBingoLink | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  // 1. Cas d'un code simple à 6 caractères (sans protocole ni slash, sans troncature silencieuse)
  if (!trimmed.includes('://') && !trimmed.includes('/') && !trimmed.includes(':')) {
    const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
    if (/^[A-Z0-9]{6}$/.test(compact)) {
      const code = normalizeRoomCode(compact);
      if (code.length === ROOM_CODE_LENGTH) {
        return {
          code,
          adminKey: null,
          isTv: false,
          targetPath: buildTargetPath(code, false, null),
        };
      }
    }
    return null;
  }

  // 2. Cas d'une URL complète (https://, http://, bingolive://) ou d'un chemin relatif (/r/CODE)
  let parsed: URL;
  try {
    if (trimmed.startsWith('/')) {
      parsed = new URL(trimmed, 'https://bingolive.invalid');
    } else {
      parsed = new URL(trimmed);
    }
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:' && protocol !== 'bingolive:') {
    return null;
  }

  // Pour bingolive://r/A7K9P2, parsed.hostname = "r" et parsed.pathname = "/A7K9P2"
  // Pour bingolive:///r/A7K9P2 ou https://host/sub/r/A7K9P2, pathname contient "/r/A7K9P2"
  const rawSegments =
    protocol === 'bingolive:' && parsed.hostname
      ? [parsed.hostname, ...parsed.pathname.split('/')]
      : parsed.pathname.split('/');

  const segments = rawSegments.map((s) => s.trim()).filter(Boolean);
  const rIndex = segments.findIndex((seg) => seg.toLowerCase() === 'r');
  if (rIndex === -1 || rIndex + 1 >= segments.length) {
    return null;
  }

  const rawCodeSeg = decodeSafe(segments[rIndex + 1]).trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(rawCodeSeg)) {
    return null;
  }
  const code = normalizeRoomCode(rawCodeSeg);
  if (code.length !== ROOM_CODE_LENGTH) {
    return null;
  }

  const trailing = segments[rIndex + 2]?.toLowerCase() ?? '';
  if (segments.length > rIndex + 3) {
    return null;
  }
  if (trailing && trailing !== 'tv') {
    return null;
  }

  const isTv = trailing === 'tv';
  const adminKey = extractAdminKeyFromFragment(parsed.hash);

  return {
    code,
    adminKey: isTv ? null : adminKey,
    isTv,
    targetPath: buildTargetPath(code, isTv, isTv ? null : adminKey),
  };
}

function decodeSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const VALID_DRIVE_HANDOFF_ID_RE = /^[A-Za-z0-9_-]{24,64}$/;

/**
 * Analyse un lien profond de retour après connexion Google Drive dans le navigateur système :
 * - bingolive://drive-auth?handoff=<id>
 * - bingolive://drive-auth#handoff=<id>
 * - https://.../drive-auth#handoff=<id>
 * Ne transporte JAMAIS de jeton OAuth2 : uniquement l'identifiant de relais PKCE.
 */
export function parseDriveAuthDeepLink(
  rawInput: string | null | undefined
): { handoffId: string } | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 1024) return null;

  let parsed: URL;
  try {
    if (trimmed.startsWith('/')) {
      parsed = new URL(trimmed, 'https://bingolive.invalid');
    } else {
      parsed = new URL(trimmed);
    }
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'bingolive:' && protocol !== 'https:' && protocol !== 'http:') {
    return null;
  }

  const rawSegments =
    protocol === 'bingolive:' && parsed.hostname
      ? [parsed.hostname, ...parsed.pathname.split('/')]
      : parsed.pathname.split('/');
  const segments = rawSegments.map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!segments.includes('drive-auth')) {
    return null;
  }

  const fromQuery = parsed.searchParams.get('handoff')?.trim() ?? '';
  const fromHash = new URLSearchParams(parsed.hash.replace(/^#/, '')).get('handoff')?.trim() ?? '';
  const candidate = fromQuery || fromHash;
  if (!candidate || !VALID_DRIVE_HANDOFF_ID_RE.test(candidate)) {
    return null;
  }

  return { handoffId: candidate };
}

/**
 * Garantit qu'un lien partagé aux joueurs est toujours un lien web (http/https),
 * jamais un schéma bingolive:// seul, et ne contient jamais la clé admin.
 */
export function sanitizePublicShareUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Le lien partagé doit être une URL web (http/https).');
  }
  parsed.hash = '';
  return parsed.toString();
}

