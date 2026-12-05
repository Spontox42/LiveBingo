/**
 * Résolution des URLs serveur, publique et assets compatible avec un déploiement
 * sous un sous-chemin (ex: GitHub Pages avec BASE_URL = '/bingo-live/').
 */

export function getServerUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return window.location.origin;
}

export function getPublicBaseUrl(): string {
  const configured = import.meta.env.VITE_PUBLIC_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  const basePath = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  return `${window.location.origin}${basePath}`;
}

/**
 * Construit le lien partageable pour les joueurs (/r/{code}).
 * Ne contient JAMAIS la clé admin.
 */
export function buildPlayerShareUrl(code: string): string {
  const cleanCode = code.trim().toUpperCase();
  return `${getPublicBaseUrl()}/r/${encodeURIComponent(cleanCode)}`;
}

/**
 * Construit le lien privé administrateur remis au créateur (/r/{code}#admin={clé}).
 */
export function buildAdminRoomUrl(code: string, adminKey: string): string {
  return `${buildPlayerShareUrl(code)}#admin=${encodeURIComponent(adminKey)}`;
}

/**
 * Résout un asset statique relativement à BASE_URL.
 */
export function resolveAssetUrl(relativePath: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  const clean = relativePath.replace(/^\/+/, '');
  return `${base}/${clean}`;
}
