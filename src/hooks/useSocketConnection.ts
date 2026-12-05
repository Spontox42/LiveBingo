import { useEffect, useState } from 'react';
import { getBingoSocket, type BingoSocket } from '../lib/socket.ts';

export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected';

export interface SocketConnectionInfo {
  socket: BingoSocket;
  status: ConnectionState;
  connectionError: string | null;
  reconnectCount: number;
}

export function useSocketConnection(): SocketConnectionInfo {
  const socket = getBingoSocket();
  const [status, setStatus] = useState<ConnectionState>(
    socket.connected ? 'connected' : 'reconnecting'
  );
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [reconnectCount, setReconnectCount] = useState(0);

  useEffect(() => {
    let hadConnectedOnce = socket.connected;

    const handleConnect = () => {
      setStatus('connected');
      setConnectionError(null);
      if (hadConnectedOnce) {
        setReconnectCount((c) => c + 1);
      }
      hadConnectedOnce = true;
    };

    const handleDisconnect = () => {
      setStatus('reconnecting');
    };

    const handleConnectError = (err: Error) => {
      setConnectionError(err.message || 'Connexion au serveur impossible');
      setStatus('reconnecting');
    };

    const handleOffline = () => {
      setStatus('disconnected');
    };

    const handleOnline = () => {
      if (!socket.connected) {
        setStatus('reconnecting');
        socket.connect();
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    if (!socket.connected) {
      socket.connect();
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [socket]);

  return { socket, status, connectionError, reconnectCount };
}
