/**
 * Résolution des URLs serveur, publique, releases et assets.
 * Compatible déploiement web sous sous-chemin (GitHub Pages) et paquet Android Capacitor.
 */

import { sanitizePublicShareUrl } from './deepLinks.ts';
import { platform } from '../platform/index.ts';

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

export function isAndroidTarget(): boolean {
  return platform.isNative || import.meta.env.VITE_TARGET === 'android';
}

/**
 * Vérifie que VITE_SERVER_URL est bien configuré dans l'application native Android.
 * Retourne un message d'erreur clair en français au lieu de tenter de joindre localhost.
 */
export function getServerConfigError(): string | null {
  if (!platform.isNative) {
    return null;
  }

  const configured = import.meta.env.VITE_SERVER_URL?.trim() ?? '';
  if (!configured) {
    return 'Adresse du serveur non configurée (VITE_SERVER_URL est vide). Reconstruisez l’application Android avec l’adresse HTTPS du serveur Bingo Live.';
  }

  try {
    const parsed = new URL(configured);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return 'Adresse du serveur invalide (VITE_SERVER_URL doit commencer par https:// ou http://).';
    }
    if (LOCALHOST_HOSTS.has(parsed.hostname.toLowerCase())) {
      return 'Adresse du serveur invalide dans l’application Android : localhost ne peut pas être utilisé sur un téléphone. Configurez VITE_SERVER_URL avec l’adresse publique du serveur.';
    }
    return null;
  } catch {
    return 'Adresse du serveur invalide (VITE_SERVER_URL mal formé).';
  }
}

export function getServerUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (platform.isNative) {
    return '';
  }
  return window.location.origin;
}

export function getPublicBaseUrl(): string {
  const configured = import.meta.env.VITE_PUBLIC_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (platform.isNative) {
    const serverUrl = getServerUrl();
    if (serverUrl) return serverUrl;
  }
  const basePath = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  return `${window.location.origin}${basePath}`;
}

/**
 * Construit le lien web partageable pour les joueurs (/r/{code}).
 * Utilise VITE_PUBLIC_URL, jamais bingolive:// seul, et ne contient JAMAIS la clé admin.
 */
export function buildPlayerShareUrl(code: string): string {
  const cleanCode = code.trim().toUpperCase();
  const raw = `${getPublicBaseUrl()}/r/${encodeURIComponent(cleanCode)}`;
  try {
    return sanitizePublicShareUrl(raw);
  } catch {
    return raw;
  }
}

/**
 * Construit le lien privé administrateur remis au créateur (/r/{code}#admin={clé}).
 */
export function buildAdminRoomUrl(code: string, adminKey: string): string {
  return `${buildPlayerShareUrl(code)}#admin=${encodeURIComponent(adminKey)}`;
}

/**
 * URL facultative vers les Releases GitHub (affichée sur l'écran "Mettez l'application à jour").
 */
export function getReleasesUrl(): string | null {
  const raw = import.meta.env.VITE_RELEASES_URL?.trim() ?? '';
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Résout un asset statique relativement à BASE_URL.
 */
export function resolveAssetUrl(relativePath: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  const clean = relativePath.replace(/^\/+/, '');
  return `${base}/${clean}`;
}
