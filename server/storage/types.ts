import type { DriveAppProperties, RoomData } from '../../shared/types.ts';

export interface StoredRoom {
  data: RoomData;
  etag: string;
  fileId: string;
  appProperties: DriveAppProperties;
}

/**
 * Statut public de stockage exposé sur /api/health :
 * n'expose JAMAIS d'identifiant de dossier Google Drive, de jeton OAuth2 ni d'e-mail propriétaire.
 */
export interface PublicStorageStatus {
  mode: 'drive-env' | 'drive-owner-session' | 'memory-test' | 'unconfigured';
  configured: boolean;
}

/**
 * Statut interne côté serveur uniquement (ne jamais renvoyer tel quel aux navigateurs).
 */
export interface StorageStatus extends PublicStorageStatus {
  folderId: string | null;
  folderName: string | null;
  ownerEmail: string | null;
}

export interface CleanupInactiveOptions {
  /** false (défaut) = mise à la corbeille ; true = suppression définitive */
  permanent: boolean;
}

export interface CleanupInactiveResult {
  scanned: number;
  removedCount: number;
  removedRoomCodes: string[];
  mode: 'trash' | 'permanent';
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

export class DriveRateLimitError extends Error {
  public readonly code = 'DRIVE_RATE_LIMITED' as const;

  constructor(
    message = 'Trop d’écritures vers Google Drive en ce moment. Patientez quelques secondes et réessayez.'
  ) {
    super(message);
    this.name = 'DriveRateLimitError';
  }
}

export interface RoomStore {
  getStatus(): StorageStatus;
  getPublicStatus(): PublicStorageStatus;
  isConfigured(): boolean;
  getRoom(code: string): Promise<StoredRoom | null>;
  createRoom(room: RoomData): Promise<StoredRoom>;
  updateRoom(code: string, room: RoomData, expectedEtag: string, knownFileId?: string): Promise<StoredRoom>;
  cleanupInactiveRooms(cutoffIso: string, options: CleanupInactiveOptions): Promise<CleanupInactiveResult>;
  testRoundTrip(): Promise<DriveRoundTripResult>;
}

export function toPublicStorageStatus(status: StorageStatus): PublicStorageStatus {
  return {
    mode: status.mode,
    configured: status.configured,
  };
}

export function buildAppProperties(room: RoomData): DriveAppProperties {
  return {
    roomCode: room.code,
    status: room.status,
    lastActivityAt: room.lastActivityAt,
  };
}
