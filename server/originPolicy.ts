import type { IncomingMessage } from 'node:http';

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    // Support custom schemes like capacitor://localhost
    const trimmed = raw.trim().replace(/\/+$/, '').toLowerCase();
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s]+$/.test(trimmed)) {
      return trimmed;
    }
    return null;
  }
}

export function parseAllowedOrigins(envValue: string | undefined): Set<string> {
  const set = new Set<string>();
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
  const forwardedHost = req.headers['x-forwarded-host'];
  const hosts = new Set<string>();

  if (typeof hostHeader === 'string' && hostHeader.trim()) {
    hosts.add(hostHeader.trim().toLowerCase());
  }
  if (typeof forwardedHost === 'string' && forwardedHost.trim()) {
    for (const h of forwardedHost.split(',')) {
      const clean = h.trim().toLowerCase();
      if (clean) hosts.add(clean);
    }
  }

  for (const host of hosts) {
    selfOrigins.add(`http://${host}`);
    selfOrigins.add(`https://${host}`);
  }

  if (appUrl) {
    const normalized = normalizeOrigin(appUrl);
    if (normalized) selfOrigins.add(normalized);
  }

  return selfOrigins;
}

/**
 * Vérifie si l'en-tête Origin de la requête est autorisé :
 * - Même origine que le serveur (Host / X-Forwarded-Host / APP_URL)
 * - Ou explicitement présent dans ALLOWED_ORIGINS
 * En l'absence d'en-tête Origin (ex: clients non-navigateur / tests Node),
 * la connexion est autorisée uniquement si `allowMissingOrigin` est vrai.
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
