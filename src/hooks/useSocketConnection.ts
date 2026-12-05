import { useEffect, useSyncExternalStore } from 'react';
import {
  getSocketController,
  type BingoSocket,
  type ConnectionState,
  type SocketControllerSnapshot,
} from '../lib/socket.ts';

export type { ConnectionState };

export interface SocketConnectionInfo extends SocketControllerSnapshot {
  socket: BingoSocket;
  markResyncComplete: () => void;
  isForegroundOrRecentBackground: () => boolean;
}

export function useSocketConnection(): SocketConnectionInfo {
  const controller = getSocketController();
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot
  );

  useEffect(() => {
    controller.ensureConnected();
  }, [controller]);

  return {
    socket: controller.socket,
    ...snapshot,
    markResyncComplete: controller.markResyncComplete,
    isForegroundOrRecentBackground: controller.isForegroundOrRecentBackground,
  };
}
