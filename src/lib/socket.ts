import { io, type Socket } from 'socket.io-client';
import {
  PROTOCOL_VERSION,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '../../shared/protocol.ts';
import { getServerUrl } from './urls.ts';

export type BingoSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let sharedSocket: BingoSocket | null = null;

export function getBingoSocket(): BingoSocket {
  if (!sharedSocket) {
    sharedSocket = io(getServerUrl(), {
      transports: ['websocket'],
      auth: {
        protocolVersion: PROTOCOL_VERSION,
      },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5000,
    });
  }
  return sharedSocket;
}
