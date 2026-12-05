import type { RoomTimer, TimeDisplayMode } from '../../shared/types.ts';

/**
 * Calcul WCAG de luminance relative pour choisir automatiquement un texte noir ou blanc
 * à contraste optimal sur la couleur choisie par un joueur.
 */

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return {
    r: parseInt(cleaned.slice(0, 2), 16),
    g: parseInt(cleaned.slice(2, 4), 16),
    b: parseInt(cleaned.slice(4, 6), 16),
  };
}

function channelLuminance(channel: number): number {
  const sRgb = channel / 255;
  return sRgb <= 0.03928 ? sRgb / 12.92 : Math.pow((sRgb + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return (
    0.2126 * channelLuminance(rgb.r) +
    0.7152 * channelLuminance(rgb.g) +
    0.0722 * channelLuminance(rgb.b)
  );
}

/**
 * Retourne '#0F172A' (noir profond) ou '#FFFFFF' (blanc pur) selon le meilleur ratio WCAG.
 */
export function getContrastTextColor(bgHex: string): '#0F172A' | '#FFFFFF' {
  const lum = getRelativeLuminance(bgHex);
  const contrastWithWhite = (1.0 + 0.05) / (lum + 0.05);
  const contrastWithBlack = (lum + 0.05) / (0.0 + 0.05);
  return contrastWithBlack >= contrastWithWhite ? '#0F172A' : '#FFFFFF';
}

/**
 * Formate un horodatage UTC ISO 8601 serveur en HH:mm dans le fuseau horaire local du lecteur.
 */
export function formatLocalTimeHHmm(isoUtc: string): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '--:--';
  return new Intl.DateTimeFormat('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/**
 * Formate une durée en millisecondes sous forme MM:SS ou H:MM:SS.
 */
export function formatDurationMmSs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Calcule le temps écoulé actuel du chronomètre de salle (en ms).
 */
export function computeTimerElapsedMs(timer: RoomTimer, nowMs: number): number {
  const base = Math.max(0, timer.elapsedMs || 0);
  if (!timer.runningSince) return base;
  const sinceMs = Date.parse(timer.runningSince);
  if (!Number.isFinite(sinceMs)) return base;
  return base + Math.max(0, nowMs - sinceMs);
}

/**
 * Formate l'heure de validation d'une case selon le mode choisi par l'administrateur :
 * - 'clock' : heure réelle (ex. "14:32")
 * - 'relative' : temps écoulé (ex. "il y a 3 min")
 * - 'since_start' : temps depuis le début de la manche (ex. "+04:18")
 */
export function formatClaimTime(
  isoUtc: string,
  mode: TimeDisplayMode,
  roundStartedAt: string | null | undefined,
  nowMs: number
): string {
  if (mode === 'clock') {
    return formatLocalTimeHHmm(isoUtc);
  }

  const claimMs = Date.parse(isoUtc);
  if (!Number.isFinite(claimMs)) return '--:--';

  if (mode === 'relative') {
    const diffSec = Math.max(0, Math.floor((nowMs - claimMs) / 1000));
    if (diffSec < 45) return 'à l’instant';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `il y a ${diffMin} min`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) {
      const remMin = diffMin % 60;
      return remMin > 0 ? `il y a ${diffHours} h ${String(remMin).padStart(2, '0')}` : `il y a ${diffHours} h`;
    }
    return formatLocalTimeHHmm(isoUtc);
  }

  // mode === 'since_start'
  const startMs = roundStartedAt ? Date.parse(roundStartedAt) : NaN;
  if (!Number.isFinite(startMs)) {
    return formatLocalTimeHHmm(isoUtc);
  }
  return `+${formatDurationMmSs(Math.max(0, claimMs - startMs))}`;
}
