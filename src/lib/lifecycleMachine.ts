/**
 * Machine d'état du cycle de vie pause / resume (Étape 7 — Android / Capacitor).
 *
 * Règles :
 * - Sur `pause` : garde la connexion WebSocket active pendant 30 s (pauseGraceMs),
 *   puis déconnecte proprement pour préserver la batterie.
 * - Sur `resume` : annule le délai de grâce, reconnecte si nécessaire et demande
 *   un rechargement complet de l'état de la salle (`room:resync`).
 * - Tant que la resynchronisation n'est pas terminée, `areInteractionsBlocked()`
 *   vaut `true` afin de désactiver les clics sur la grille.
 */

export type LifecyclePhase =
  | 'active'
  | 'paused_grace'
  | 'paused_disconnected'
  | 'resuming';

export interface LifecycleCallbacks {
  isConnected: () => boolean;
  connect: () => void;
  disconnect: () => void;
  requestResync: () => void;
  onStateChange?: (snapshot: LifecycleSnapshot) => void;
}

export interface LifecycleSnapshot {
  phase: LifecyclePhase;
  interactionsBlocked: boolean;
  needsResync: boolean;
  pausedAtMs: number | null;
}

export const DEFAULT_PAUSE_GRACE_MS = 30_000;

export class ConnectionLifecycleMachine {
  private phase: LifecyclePhase = 'active';
  private needsResync = false;
  private pausedAtMs: number | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pauseGraceMs: number;
  private readonly callbacks: LifecycleCallbacks;

  constructor(callbacks: LifecycleCallbacks, pauseGraceMs = DEFAULT_PAUSE_GRACE_MS) {
    this.callbacks = callbacks;
    this.pauseGraceMs = Math.max(100, Math.floor(pauseGraceMs));
  }

  getSnapshot(): LifecycleSnapshot {
    return {
      phase: this.phase,
      interactionsBlocked: this.areInteractionsBlocked(),
      needsResync: this.needsResync,
      pausedAtMs: this.pausedAtMs,
    };
  }

  areInteractionsBlocked(): boolean {
    return this.phase === 'resuming' || this.phase === 'paused_disconnected' || this.needsResync;
  }

  /**
   * Indique si l'application est au premier plan ou en arrière-plan récent
   * (dans la fenêtre de grâce de 30 s) — utile pour filtrer les notifications locales.
   */
  isForegroundOrRecentBackground(): boolean {
    return this.phase === 'active' || this.phase === 'paused_grace' || this.phase === 'resuming';
  }

  onPause(nowMs = Date.now()): LifecycleSnapshot {
    if (this.phase === 'paused_grace' || this.phase === 'paused_disconnected') {
      return this.getSnapshot();
    }

    this.clearTimer();
    this.pausedAtMs = nowMs;

    if (!this.callbacks.isConnected()) {
      this.phase = 'paused_disconnected';
      this.needsResync = true;
      return this.emitState();
    }

    this.phase = 'paused_grace';
    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null;
      if (this.phase !== 'paused_grace') return;
      this.phase = 'paused_disconnected';
      this.needsResync = true;
      this.callbacks.disconnect();
      this.emitState();
    }, this.pauseGraceMs);

    return this.emitState();
  }

  onResume(): LifecycleSnapshot {
    this.clearTimer();
    const wasPaused = this.phase === 'paused_grace' || this.phase === 'paused_disconnected';
    this.pausedAtMs = null;

    if (!wasPaused && this.phase === 'active' && this.callbacks.isConnected() && !this.needsResync) {
      return this.getSnapshot();
    }

    this.phase = 'resuming';
    this.needsResync = true;
    const snap = this.emitState();

    if (this.callbacks.isConnected()) {
      this.callbacks.requestResync();
    } else {
      this.callbacks.connect();
    }

    return snap;
  }

  /**
   * À appeler lorsque le socket se (re)connecte : si la machine attendait
   * une reconnexion post-pause, déclenche immédiatement la resynchronisation.
   */
  onSocketConnected(): LifecycleSnapshot {
    if (this.phase === 'resuming') {
      this.callbacks.requestResync();
    }
    return this.getSnapshot();
  }

  /**
   * À appeler dès que l'état complet de la salle a été rechargé après `resume`.
   */
  onResyncComplete(): LifecycleSnapshot {
    if (this.phase === 'resuming' || this.needsResync) {
      this.needsResync = false;
      if (this.phase === 'resuming') {
        this.phase = 'active';
      }
      return this.emitState();
    }
    return this.getSnapshot();
  }

  dispose(): void {
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.disconnectTimer !== null) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  private emitState(): LifecycleSnapshot {
    const snap = this.getSnapshot();
    this.callbacks.onStateChange?.(snap);
    return snap;
  }
}
