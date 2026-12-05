import type { IncomingMessage } from 'node:http';

/**
 * Origines mobiles Capacitor autorisées par défaut pour l'application Android (et iOS).
 * Exactes uniquement (pas de port arbitraire, pas de joker).
 */
export const DEFAULT_NATIVE_ORIGINS: ReadonlySet<string> = new Set([
  'https://localhost',
  'capacitor://localhost',
]);

export function normalizeOrigin(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') return null;

  try {
    const parsed = new URL(trimmed);
    if (!['http:', 'https:', 'capacitor:'].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    // Une origine HTTP ne doit contenir ni chemin significatif ni query/hash
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
      return null;
    }
    if (!parsed.host) return null;
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(envValue: string | undefined): Set<string> {
  const set = new Set<string>(DEFAULT_NATIVE_ORIGINS);
  if (!envValue) return set;
  for (const part of envValue.split(',')) {
    const normalized = normalizeOrigin(part);
    if (normalized) set.add(normalized);
  }
  return set;
}

export function getRequestSelfOrigins(req: IncomingMessage, appUrl?: string): Set<string> {
  const selfOrigins = new Set<string>();
  const hostHeader = req.headers['host'];

  if (typeof hostHeader === 'string' && hostHeader.trim()) {
    const cleanHost = hostHeader.trim().toLowerCase();
    // Empêche toute injection dans l'en-tête Host
    if (/^[a-z0-9.-]+(?::\d{1,5})?$/.test(cleanHost)) {
      selfOrigins.add(`http://${cleanHost}`);
      selfOrigins.add(`https://${cleanHost}`);
    }
  }

  if (appUrl) {
    const normalized = normalizeOrigin(appUrl);
    if (normalized) selfOrigins.add(normalized);
  }

  return selfOrigins;
}

/**
 * Vérifie si l'en-tête Origin de la requête est autorisé :
 * - Même origine que le serveur (Host / APP_URL)
 * - Origine Android/Capacitor (`https://localhost`, `capacitor://localhost`)
 * - Ou explicitement présent dans ALLOWED_ORIGINS (ex. GitHub Pages `https://<user>.github.io`)
 * Refuse systématiquement toute origine inconnue ou forgée.
 */
export function isOriginAllowed(
  req: IncomingMessage,
  allowedOrigins: Set<string>,
  options?: { appUrl?: string; allowMissingOrigin?: boolean }
): boolean {
  const rawOrigin = req.headers['origin'];
  if (!rawOrigin || typeof rawOrigin !== 'string') {
    return Boolean(options?.allowMissingOrigin);
  }

  const normalized = normalizeOrigin(rawOrigin);
  if (!normalized) return false;

  if (allowedOrigins.has(normalized)) {
    return true;
  }

  const selfOrigins = getRequestSelfOrigins(req, options?.appUrl);
  return selfOrigins.has(normalized);
}
