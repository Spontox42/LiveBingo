import type { DriveAppProperties, RoomData } from '../../shared/types.ts';

export interface StoredRoom {
  data: RoomData;
  etag: string;
  fileId: string;
  appProperties: DriveAppProperties;
}

export interface StorageStatus {
  mode: 'drive-env' | 'drive-owner-session' | 'memory-test' | 'unconfigured';
  configured: boolean;
  folderId: string | null;
  folderName: string | null;
  ownerEmail: string | null;
}

export interface DriveRoundTripResult {
  ok: boolean;
  steps: {
    create: boolean;
    read: boolean;
    updateWithEtag: boolean;
    cleanup: boolean;
  };
  message: string;
}

export class EtagConflictError extends Error {
  public readonly code = 'ETAG_CONFLICT' as const;
  public readonly roomCode: string;

  constructor(roomCode: string, message?: string) {
    super(message ?? `Conflit ETag (412) lors de l'écriture de la salle ${roomCode}`);
    this.name = 'EtagConflictError';
    this.roomCode = roomCode;
  }
}

export class StorageNotConfiguredError extends Error {
  public readonly code = 'STORAGE_NOT_CONFIGURED' as const;

  constructor(
    message = 'Stockage Google Drive non configuré. Renseignez les variables serveur Google Drive ou connectez le Drive du propriétaire.'
  ) {
    super(message);
    this.name = 'StorageNotConfiguredError';
  }
}

export interface RoomStore {
  getStatus(): StorageStatus;
  isConfigured(): boolean;
  getRoom(code: string): Promise<StoredRoom | null>;
  createRoom(room: RoomData): Promise<StoredRoom>;
  updateRoom(code: string, room: RoomData, expectedEtag: string, knownFileId?: string): Promise<StoredRoom>;
  testRoundTrip(): Promise<DriveRoundTripResult>;
}

export function buildAppProperties(room: RoomData): DriveAppProperties {
  return {
    roomCode: room.code,
    status: room.status,
    lastActivityAt: room.lastActivityAt,
  };
}
