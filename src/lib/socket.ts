import { io, type Socket } from 'socket.io-client';
import {
  OUTDATED_CLIENT_MESSAGE,
  PROTOCOL_VERSION,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '../../shared/protocol.ts';
import { platform } from '../platform/index.ts';
import {
  ConnectionLifecycleMachine,
  DEFAULT_PAUSE_GRACE_MS,
  type LifecyclePhase,
} from './lifecycleMachine.ts';
import { getServerConfigError, getServerUrl } from './urls.ts';

export type BingoSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected';

export interface SocketControllerSnapshot {
  status: ConnectionState;
  connectionError: string | null;
  serverConfigError: string | null;
  outdatedClient: boolean;
  reconnectCount: number;
  resyncRequestId: number;
  lifecyclePhase: LifecyclePhase;
  interactionsBlocked: boolean;
}

type SnapshotListener = () => void;

class BingoSocketController {
  readonly socket: BingoSocket;
  private readonly lifecycle: ConnectionLifecycleMachine;
  private readonly listeners = new Set<SnapshotListener>();
  private hadConnectedOnce = false;
  private snapshot: SocketControllerSnapshot;

  constructor() {
    const serverConfigError = getServerConfigError();
    const serverUrl = getServerUrl();

    this.socket = io(serverUrl || undefined, {
      transports: ['websocket'],
      autoConnect: !serverConfigError,
      auth: {
        protocolVersion: PROTOCOL_VERSION,
      },
      reconnection: !serverConfigError,
      reconnectionAttempts: serverConfigError ? 0 : Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5000,
    });

    this.snapshot = {
      status: serverConfigError
        ? 'disconnected'
        : this.socket.connected
          ? 'connected'
          : 'reconnecting',
      connectionError: serverConfigError,
      serverConfigError,
      outdatedClient: false,
      reconnectCount: 0,
      resyncRequestId: 0,
      lifecyclePhase: 'active',
      interactionsBlocked: Boolean(serverConfigError),
    };

    this.lifecycle = new ConnectionLifecycleMachine(
      {
        isConnected: () => this.socket.connected,
        connect: () => {
          if (this.snapshot.serverConfigError || this.snapshot.outdatedClient) return;
          if (!this.socket.connected) {
            this.updateSnapshot({ status: 'reconnecting' });
            this.socket.connect();
          }
        },
        disconnect: () => {
          if (this.socket.connected) {
            this.socket.disconnect();
          }
          this.updateSnapshot({ status: 'disconnected' });
        },
        requestResync: () => {
          this.updateSnapshot({
            resyncRequestId: this.snapshot.resyncRequestId + 1,
          });
        },
        onStateChange: (lifeSnap) => {
          this.updateSnapshot({
            lifecyclePhase: lifeSnap.phase,
            interactionsBlocked:
              lifeSnap.interactionsBlocked ||
              Boolean(this.snapshot.serverConfigError) ||
              this.snapshot.outdatedClient,
          });
        },
      },
      DEFAULT_PAUSE_GRACE_MS
    );

    if (!serverConfigError) {
      this.bindEvents();
    }
  }

  private bindEvents(): void {
    this.socket.on('connect', () => {
      const wasConnectedBefore = this.hadConnectedOnce;
      this.hadConnectedOnce = true;

      const nextReconnectCount = wasConnectedBefore
        ? this.snapshot.reconnectCount + 1
        : this.snapshot.reconnectCount;

      const lifeSnap = this.lifecycle.getSnapshot();
      const shouldRequestResync = wasConnectedBefore && lifeSnap.phase !== 'resuming';

      this.updateSnapshot({
        status: 'connected',
        connectionError: null,
        reconnectCount: nextReconnectCount,
        resyncRequestId: shouldRequestResync
          ? this.snapshot.resyncRequestId + 1
          : this.snapshot.resyncRequestId,
      });

      this.lifecycle.onSocketConnected();
    });

    this.socket.on('disconnect', () => {
      const lifeSnap = this.lifecycle.getSnapshot();
      const isIntentionalPause = lifeSnap.phase === 'paused_disconnected';
      this.updateSnapshot({
        status: isIntentionalPause || this.snapshot.outdatedClient ? 'disconnected' : 'reconnecting',
      });
    });

    this.socket.on('connect_error', (err: Error) => {
      const message = err?.message?.trim() || 'Connexion au serveur impossible';
      const isOutdated = message === OUTDATED_CLIENT_MESSAGE;

      if (isOutdated) {
        this.socket.io.opts.reconnection = false;
        this.socket.disconnect();
      }

      this.updateSnapshot({
        status: isOutdated ? 'disconnected' : 'reconnecting',
        connectionError: message,
        outdatedClient: this.snapshot.outdatedClient || isOutdated,
        interactionsBlocked: true,
      });
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('offline', () => {
        this.updateSnapshot({ status: 'disconnected' });
      });

      window.addEventListener('online', () => {
        if (this.snapshot.serverConfigError || this.snapshot.outdatedClient) return;
        const lifeSnap = this.lifecycle.getSnapshot();
        if (lifeSnap.phase === 'paused_disconnected') return;
        if (!this.socket.connected) {
          this.updateSnapshot({ status: 'reconnecting' });
          this.socket.connect();
        }
      });
    }

    // Cycle de vie natif (Android pause/resume : grâce de 30 s puis déconnexion propre ;
    // sur resume : reconnexion + resynchronisation complète avec clics verrouillés)
    if (platform.isNative) {
      platform.onLifecycle({
        onPause: () => {
          this.lifecycle.onPause();
        },
        onResume: () => {
          if (this.snapshot.serverConfigError || this.snapshot.outdatedClient) return;
          this.lifecycle.onResume();
        },
      });
    }
  }

  getSnapshot = (): SocketControllerSnapshot => {
    return this.snapshot;
  };

  subscribe = (listener: SnapshotListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  markResyncComplete = (): void => {
    this.lifecycle.onResyncComplete();
  };

  isForegroundOrRecentBackground = (): boolean => {
    if (!platform.isNative) {
      return typeof document === 'undefined' ? true : !document.hidden;
    }
    return this.lifecycle.isForegroundOrRecentBackground();
  };

  ensureConnected(): void {
    if (this.snapshot.serverConfigError || this.snapshot.outdatedClient) return;
    if (this.lifecycle.getSnapshot().phase === 'paused_disconnected') return;
    if (!this.socket.connected) {
      this.socket.connect();
    }
  }

  private updateSnapshot(patch: Partial<SocketControllerSnapshot>): void {
    const next: SocketControllerSnapshot = {
      ...this.snapshot,
      ...patch,
    };
    next.interactionsBlocked =
      this.lifecycle.areInteractionsBlocked() ||
      Boolean(next.serverConfigError) ||
      next.outdatedClient;

    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

let sharedController: BingoSocketController | null = null;

export function getSocketController(): BingoSocketController {
  if (!sharedController) {
    sharedController = new BingoSocketController();
  }
  return sharedController;
}

export function getBingoSocket(): BingoSocket {
  return getSocketController().socket;
}
