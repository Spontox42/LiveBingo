/**
 * Synthétiseur audio léger via Web Audio API pour les retours sonores de Bingo Live
 * (aucun fichier externe requis, fonctionne hors ligne et sous tout BASE_URL).
 */

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  volume: number,
  type: OscillatorType = 'triangle'
): void {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

/** Fanfare courte et joyeuse lors d'un Bingo (motif complété). */
export function playBingoFanfare(enabled = true): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    // Accord majeur ascendant C5 -> E5 -> G5 -> C6
    playTone(ctx, 523.25, 0.0, 0.16, 0.14, 'triangle');
    playTone(ctx, 659.25, 0.11, 0.16, 0.14, 'triangle');
    playTone(ctx, 783.99, 0.22, 0.18, 0.15, 'triangle');
    playTone(ctx, 1046.5, 0.34, 0.36, 0.16, 'sine');
  } catch {
    // ignore audio policy failures
  }
}

/** Double tonalité douce pour l'alerte "plus qu'une case". */
export function playOneCellLeftSound(enabled = true): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    playTone(ctx, 659.25, 0.0, 0.11, 0.09, 'sine');
    playTone(ctx, 880.0, 0.1, 0.16, 0.09, 'sine');
  } catch {
    // ignore
  }
}

/** Son discret lorsqu'un autre joueur coche une case. */
export function playPeerClaimSound(enabled = true): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    playTone(ctx, 587.33, 0.0, 0.09, 0.05, 'sine');
  } catch {
    // ignore
  }
}
