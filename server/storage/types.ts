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

export interface RoomIndexEntry {
  code: string;
  fileId: string;
  status: RoomData['status'];
  lastActivityAt: string;
  title?: string;
  size?: RoomData['size'];
  hasPassword?: boolean;
  playerCount?: number;
  maxPlayers?: number | null;
  currentRound?: number;
  creatorPlayerId?: string;
}

export interface RoomStore {
  getStatus(): StorageStatus;
  getPublicStatus(): PublicStorageStatus;
  isConfigured(): boolean;
  getRoom(code: string): Promise<StoredRoom | null>;
  createRoom(room: RoomData): Promise<StoredRoom>;
  updateRoom(code: string, room: RoomData, expectedEtag: string, knownFileId?: string): Promise<StoredRoom>;
  listRecentRooms(limit: number): Promise<RoomIndexEntry[]>;
  cleanupInactiveRooms(cutoffIso: string, options: CleanupInactiveOptions): Promise<CleanupInactiveResult>;
  testRoundTrip(): Promise<DriveRoundTripResult>;
}

export function toPublicStorageStatus(status: StorageStatus): PublicStorageStatus {
  return {
    mode: status.mode,
    configured: status.configured,
  };
}

/**
 * Google Drive limite chaque entrée `appProperties` (clé + valeur) à 124 octets UTF-8.
 * On tronque donc proprement le titre en octets UTF-8 (<= 96 octets) pour éviter toute erreur 400 Drive.
 */
function truncateUtf8Bytes(raw: string, maxBytes: number): string {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (Buffer.byteLength(cleaned, 'utf8') <= maxBytes) {
    return cleaned;
  }
  let out = '';
  let bytes = 0;
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out.trim();
}

export function buildAppProperties(room: RoomData): DriveAppProperties {
  const activePlayerCount = room.players.filter((p) => !p.excluded).length;
  return {
    roomCode: room.code,
    status: room.status,
    lastActivityAt: room.lastActivityAt,
    title: truncateUtf8Bytes(room.title, 96),
    size: String(room.size),
    hasPassword: room.passwordHash ? '1' : '0',
    playerCount: String(activePlayerCount),
    maxPlayers: room.settings?.maxPlayers != null ? String(room.settings.maxPlayers) : '',
    currentRound: String(Math.max(1, room.currentRound || 1)),
    ...(room.creatorPlayerId ? { creatorPlayerId: truncateUtf8Bytes(room.creatorPlayerId, 80) } : {}),
  };
}
