import { Readable } from 'node:stream';
import { google, type drive_v3 } from 'googleapis';
import type { GridSize, RoomData, RoomStatus } from '../../shared/types.ts';
import {
  executeWithBackoff,
  getHttpStatus,
  SlidingWindowRateLimiter,
  type BackoffOptions,
} from '../rateLimiter.ts';
import {
  buildAppProperties,
  DriveRateLimitError,
  EtagConflictError,
  StorageNotConfiguredError,
  toPublicStorageStatus,
  type CleanupInactiveOptions,
  type CleanupInactiveResult,
  type DriveRoundTripResult,
  type PublicStorageStatus,
  type RoomIndexEntry,
  type RoomStore,
  type StorageStatus,
  type StoredRoom,
} from './types.ts';

export interface DriveEnvCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  folderId: string;
}

export interface OwnerSessionCredentials {
  accessToken: string;
  folderId: string;
  folderName: string | null;
  ownerEmail: string | null;
}

export interface DriveFolderItem {
  id: string;
  name: string;
  modifiedTime?: string | null;
}

export interface DriveRoomStoreOptions {
  envCreds?: DriveEnvCredentials | null;
  overrideFolderId?: string;
  /** Limite d'écritures vers Google Drive (défaut : 25 écritures / 10 s) */
  maxWritesPerWindow?: number;
  writeWindowMs?: number;
  backoff?: BackoffOptions;
}

const VALID_ROOM_CODE_RE = /^[A-Z0-9]{6}$/;
const VALID_DRIVE_ID_RE = /^[a-zA-Z0-9_-]{5,128}$/;
const VALID_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const ROOM_FILENAME_RE = /^room-([A-Z0-9]{6})\.json$/;

/**
 * Échappe de façon stricte toute chaîne insérée dans une clause de requête Google Drive (`q`)
 * afin d'empêcher toute injection de filtre (`'` et `\` échappés, caractères de contrôle retirés).
 */
export function escapeDriveQueryLiteral(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'");
}

export function assertSafeRoomCode(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (!VALID_ROOM_CODE_RE.test(normalized)) {
    throw new Error('Code de salle invalide.');
  }
  return normalized;
}

export function assertSafeDriveId(id: string): string {
  const trimmed = id.trim();
  if (!VALID_DRIVE_ID_RE.test(trimmed)) {
    throw new Error('Identifiant de dossier Google Drive invalide.');
  }
  return trimmed;
}

export function assertSafeIsoTimestamp(iso: string): string {
  const trimmed = iso.trim();
  if (!VALID_ISO_UTC_RE.test(trimmed) || !Number.isFinite(Date.parse(trimmed))) {
    throw new Error('Horodatage ISO 8601 UTC invalide.');
  }
  return trimmed;
}

/**
 * Construit une requête `files.list` filtrant d'abord par `appProperties` avant toute lecture JSON.
 */
export function buildFindRoomByAppPropertiesQuery(folderId: string, roomCode: string): string {
  const safeFolder = escapeDriveQueryLiteral(assertSafeDriveId(folderId));
  const safeCode = escapeDriveQueryLiteral(assertSafeRoomCode(roomCode));
  return `'${safeFolder}' in parents and trashed = false and appProperties has { key='roomCode' and value='${safeCode}' }`;
}

/**
 * Requête de repli par nom exact échappé si un ancien fichier ne portait pas encore appProperties.
 */
export function buildFindRoomByNameQuery(folderId: string, roomCode: string): string {
  const safeFolder = escapeDriveQueryLiteral(assertSafeDriveId(folderId));
  const safeName = escapeDriveQueryLiteral(`room-${assertSafeRoomCode(roomCode)}.json`);
  return `name = '${safeName}' and '${safeFolder}' in parents and trashed = false`;
}

/**
 * Construit la requête paginée de recherche des salles inactives avant la date limite UTC.
 */
export function buildInactiveRoomsQuery(folderId: string, cutoffIso: string): string {
  const safeFolder = escapeDriveQueryLiteral(assertSafeDriveId(folderId));
  const safeCutoff = escapeDriveQueryLiteral(assertSafeIsoTimestamp(cutoffIso));
  return `'${safeFolder}' in parents and trashed = false and mimeType = 'application/json' and name contains 'room-' and modifiedTime < '${safeCutoff}'`;
}

/**
 * Construit la requête de listage des salles récentes dans le dossier Drive configuré.
 */
export function buildRecentRoomsQuery(folderId: string): string {
  const safeFolder = escapeDriveQueryLiteral(assertSafeDriveId(folderId));
  return `'${safeFolder}' in parents and trashed = false and mimeType = 'application/json' and name contains 'room-'`;
}

function extractEtag(headers: unknown, fallbackVersion?: string | null): string {
  if (headers && typeof headers === 'object') {
    const h = headers as Record<string, unknown>;
    const raw = h['etag'] ?? h['ETag'];
    if (typeof raw === 'string' && raw.length > 0) {
      return raw;
    }
    if (typeof (headers as { get?: (k: string) => string | null }).get === 'function') {
      const viaGet = (headers as { get: (k: string) => string | null }).get('etag');
      if (viaGet) return viaGet;
    }
  }
  return fallbackVersion ? `W/"v-${fallbackVersion}"` : '';
}

function isStrongOrWeakEtag(etag: string): boolean {
  return etag.startsWith('"') || etag.startsWith('W/"');
}

function readEnvCredentials(overrideFolderId?: string): DriveEnvCredentials | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN?.trim();
  const folderId = (overrideFolderId ?? process.env.GOOGLE_DRIVE_FOLDER_ID)?.trim();

  if (clientId && clientSecret && refreshToken && folderId) {
    return { clientId, clientSecret, refreshToken, folderId: assertSafeDriveId(folderId) };
  }
  return null;
}

/**
 * Implémentation Google Drive API v3 de RoomStore.
 * - Stocke chaque salle dans `room-{code}.json` dans GOOGLE_DRIVE_FOLDER_ID
 * - Utilise `appProperties` ({ roomCode, status, lastActivityAt }) + `files.list` paginé
 * - Protège les écritures avec verrou optimiste `If-Match / ETag`, limite de débit
 *   et backoff exponentiel automatique sur erreurs 429 / 503
 * - Nettoie les salles inactives > 30 jours (corbeille par défaut ou suppression définitive)
 */
export class DriveRoomStore implements RoomStore {
  private envCreds: DriveEnvCredentials | null;
  private ownerSession: OwnerSessionCredentials | null = null;
  private envDriveClient: drive_v3.Drive | null = null;
  private ownerDriveClient: drive_v3.Drive | null = null;
  private readonly fileIdByCode = new Map<string, string>();
  private readonly writeLimiter: SlidingWindowRateLimiter;
  private readonly backoffOptions: BackoffOptions;

  constructor(options?: DriveRoomStoreOptions) {
    this.envCreds =
      options?.envCreds !== undefined
        ? options.envCreds
        : readEnvCredentials(options?.overrideFolderId);

    this.writeLimiter = new SlidingWindowRateLimiter({
      maxRequests: options?.maxWritesPerWindow ?? 25,
      windowMs: options?.writeWindowMs ?? 10_000,
    });
    this.backoffOptions = options?.backoff ?? {};

    if (this.envCreds) {
      const oauth2Client = new google.auth.OAuth2(
        this.envCreds.clientId,
        this.envCreds.clientSecret
      );
      oauth2Client.setCredentials({ refresh_token: this.envCreds.refreshToken });
      this.envDriveClient = google.drive({ version: 'v3', auth: oauth2Client });
    }
  }

  getStatus(): StorageStatus {
    if (this.envCreds && this.envDriveClient) {
      return {
        mode: 'drive-env',
        configured: true,
        folderId: this.envCreds.folderId,
        folderName: null,
        ownerEmail: null,
      };
    }
    if (this.ownerSession && this.ownerDriveClient) {
      return {
        mode: 'drive-owner-session',
        configured: true,
        folderId: this.ownerSession.folderId,
        folderName: this.ownerSession.folderName,
        ownerEmail: this.ownerSession.ownerEmail,
      };
    }
    return {
      mode: 'unconfigured',
      configured: false,
      folderId: null,
      folderName: null,
      ownerEmail: null,
    };
  }

  getPublicStatus(): PublicStorageStatus {
    return toPublicStorageStatus(this.getStatus());
  }

  isConfigured(): boolean {
    return Boolean(
      (this.envCreds && this.envDriveClient) || (this.ownerSession && this.ownerDriveClient)
    );
  }

  setOwnerSession(session: OwnerSessionCredentials): void {
    const safeFolderId = assertSafeDriveId(session.folderId);
    const oauth2Client = new google.auth.OAuth2();
    oauth2Client.setCredentials({ access_token: session.accessToken });
    this.ownerSession = {
      ...session,
      folderId: safeFolderId,
    };
    this.ownerDriveClient = google.drive({ version: 'v3', auth: oauth2Client });
    this.fileIdByCode.clear();
  }

  clearOwnerSession(): void {
    this.ownerSession = null;
    this.ownerDriveClient = null;
    this.fileIdByCode.clear();
  }

  private getActiveClient(): { drive: drive_v3.Drive; folderId: string } {
    if (this.envCreds && this.envDriveClient) {
      return { drive: this.envDriveClient, folderId: this.envCreds.folderId };
    }
    if (this.ownerSession && this.ownerDriveClient) {
      return { drive: this.ownerDriveClient, folderId: this.ownerSession.folderId };
    }
    throw new StorageNotConfiguredError();
  }

  private assertWriteQuota(): void {
    const decision = this.writeLimiter.consume('drive-write');
    if (!decision.allowed) {
      throw new DriveRateLimitError();
    }
  }

  private callDrive<T>(operation: () => Promise<T>): Promise<T> {
    return executeWithBackoff(operation, this.backoffOptions);
  }

  /**
   * Recherche paginée par `appProperties` avant toute lecture de contenu JSON.
   */
  private async findRoomFile(
    drive: drive_v3.Drive,
    folderId: string,
    safeCode: string
  ): Promise<{ id: string; version?: string | null } | null> {
    const appPropsQuery = buildFindRoomByAppPropertiesQuery(folderId, safeCode);
    let pageToken: string | undefined;

    do {
      const listRes = await this.callDrive(() =>
        drive.files.list({
          q: appPropsQuery,
          fields: 'nextPageToken, files(id, name, version, appProperties)',
          pageSize: 10,
          pageToken,
          spaces: 'drive',
        })
      );
      const match = (listRes.data.files ?? []).find(
        (f) => f.id && (f.appProperties?.roomCode === safeCode || f.name === `room-${safeCode}.json`)
      );
      if (match?.id) {
        this.fileIdByCode.set(safeCode, match.id);
        return { id: match.id, version: match.version };
      }
      pageToken = listRes.data.nextPageToken ?? undefined;
    } while (pageToken);

    // Repli par nom exact échappé (compatibilité avec d'éventuels fichiers sans appProperties)
    const fallbackQuery = buildFindRoomByNameQuery(folderId, safeCode);
    const fallbackRes = await this.callDrive(() =>
      drive.files.list({
        q: fallbackQuery,
        fields: 'files(id, name, version)',
        pageSize: 1,
        spaces: 'drive',
      })
    );
    const fallbackFile = fallbackRes.data.files?.[0];
    if (!fallbackFile?.id) return null;
    this.fileIdByCode.set(safeCode, fallbackFile.id);
    return { id: fallbackFile.id, version: fallbackFile.version };
  }

  async getRoom(code: string): Promise<StoredRoom | null> {
    const safeCode = assertSafeRoomCode(code);
    const { drive, folderId } = this.getActiveClient();

    let fileId = this.fileIdByCode.get(safeCode) ?? null;
    if (!fileId) {
      const found = await this.findRoomFile(drive, folderId, safeCode);
      if (!found) return null;
      fileId = found.id;
    }

    try {
      const [metaRes, mediaRes] = await Promise.all([
        this.callDrive(() =>
          drive.files.get({
            fileId,
            fields: 'id, name, version, appProperties, trashed',
          })
        ),
        this.callDrive(() =>
          drive.files.get(
            {
              fileId,
              alt: 'media',
            },
            { responseType: 'text' }
          )
        ),
      ]);

      if (metaRes.data.trashed) {
        this.fileIdByCode.delete(safeCode);
        return null;
      }

      const rawBody =
        typeof mediaRes.data === 'string'
          ? mediaRes.data
          : JSON.stringify(mediaRes.data);
      const parsed = JSON.parse(rawBody) as RoomData;
      const etag =
        extractEtag(metaRes.headers, metaRes.data.version) ||
        extractEtag(mediaRes.headers, metaRes.data.version);

      return {
        data: parsed,
        etag,
        fileId,
        appProperties: buildAppProperties(parsed),
      };
    } catch (err) {
      const status = getHttpStatus(err);
      if (status === 404) {
        this.fileIdByCode.delete(safeCode);
        return null;
      }
      throw err;
    }
  }

  async createRoom(room: RoomData): Promise<StoredRoom> {
    const safeCode = assertSafeRoomCode(room.code);
    const { drive, folderId } = this.getActiveClient();
    const safeFolderId = assertSafeDriveId(folderId);

    this.assertWriteQuota();

    const existing = await this.findRoomFile(drive, safeFolderId, safeCode);
    if (existing) {
      throw new EtagConflictError(safeCode, `Le fichier room-${safeCode}.json existe déjà sur Drive`);
    }

    const appProperties = buildAppProperties(room);
    const body = JSON.stringify(room, null, 2);

    const createRes = await this.callDrive(() =>
      drive.files.create({
        requestBody: {
          name: `room-${safeCode}.json`,
          parents: [safeFolderId],
          mimeType: 'application/json',
          appProperties: {
            roomCode: appProperties.roomCode,
            status: appProperties.status,
            lastActivityAt: appProperties.lastActivityAt,
            ...(appProperties.title ? { title: appProperties.title } : {}),
            ...(appProperties.size ? { size: appProperties.size } : {}),
            ...(appProperties.hasPassword ? { hasPassword: appProperties.hasPassword } : {}),
            ...(appProperties.playerCount ? { playerCount: appProperties.playerCount } : {}),
            ...(appProperties.maxPlayers !== undefined
              ? { maxPlayers: appProperties.maxPlayers }
              : {}),
            ...(appProperties.currentRound ? { currentRound: appProperties.currentRound } : {}),
            ...(appProperties.creatorPlayerId
              ? { creatorPlayerId: appProperties.creatorPlayerId }
              : {}),
          },
        },
        media: {
          mimeType: 'application/json',
          body: Readable.from([body]),
        },
        fields: 'id, name, version, appProperties',
      })
    );

    const fileId = createRes.data.id;
    if (!fileId) {
      throw new Error('Google Drive API n’a pas renvoyé d’identifiant de fichier à la création.');
    }
    this.fileIdByCode.set(safeCode, fileId);

    let etag = extractEtag(createRes.headers, createRes.data.version);
    if (!isStrongOrWeakEtag(etag)) {
      const metaRes = await this.callDrive(() =>
        drive.files.get({ fileId, fields: 'id, version' })
      );
      etag = extractEtag(metaRes.headers, metaRes.data.version);
    }

    return {
      data: room,
      etag,
      fileId,
      appProperties,
    };
  }

  async updateRoom(
    code: string,
    room: RoomData,
    expectedEtag: string,
    knownFileId?: string
  ): Promise<StoredRoom> {
    const safeCode = assertSafeRoomCode(code);
    const { drive, folderId } = this.getActiveClient();

    this.assertWriteQuota();

    let fileId = knownFileId ?? this.fileIdByCode.get(safeCode) ?? null;
    if (!fileId) {
      const found = await this.findRoomFile(drive, folderId, safeCode);
      if (!found) {
        throw new Error(`Fichier room-${safeCode}.json introuvable sur Google Drive`);
      }
      fileId = found.id;
    }

    const appProperties = buildAppProperties(room);
    const body = JSON.stringify(room, null, 2);

    const customHeaders: Record<string, string> = {};
    if (expectedEtag && isStrongOrWeakEtag(expectedEtag)) {
      customHeaders['If-Match'] = expectedEtag;
    }

    try {
      const updateRes = await this.callDrive(() =>
        drive.files.update(
          {
            fileId,
            requestBody: {
              appProperties: {
                roomCode: appProperties.roomCode,
                status: appProperties.status,
                lastActivityAt: appProperties.lastActivityAt,
                ...(appProperties.title ? { title: appProperties.title } : {}),
                ...(appProperties.size ? { size: appProperties.size } : {}),
                ...(appProperties.hasPassword ? { hasPassword: appProperties.hasPassword } : {}),
                ...(appProperties.playerCount ? { playerCount: appProperties.playerCount } : {}),
                ...(appProperties.maxPlayers !== undefined
                  ? { maxPlayers: appProperties.maxPlayers }
                  : {}),
                ...(appProperties.currentRound ? { currentRound: appProperties.currentRound } : {}),
                ...(appProperties.creatorPlayerId
                  ? { creatorPlayerId: appProperties.creatorPlayerId }
                  : {}),
              },
            },
            media: {
              mimeType: 'application/json',
              body: Readable.from([body]),
            },
            fields: 'id, name, version, appProperties',
          },
          {
            headers: customHeaders,
          }
        )
      );

      let nextEtag = extractEtag(updateRes.headers, updateRes.data.version);
      if (!isStrongOrWeakEtag(nextEtag)) {
        const metaRes = await this.callDrive(() =>
          drive.files.get({ fileId, fields: 'id, version' })
        );
        nextEtag = extractEtag(metaRes.headers, metaRes.data.version);
      }

      return {
        data: room,
        etag: nextEtag,
        fileId,
        appProperties,
      };
    } catch (err) {
      const status = getHttpStatus(err);
      if (status === 412) {
        throw new EtagConflictError(safeCode);
      }
      throw err;
    }
  }

  /**
   * Liste les salles récentes depuis `files.list` (triées par `modifiedTime desc`)
   * sans télécharger le JSON complet grâce aux métadonnées `appProperties`.
   */
  async listRecentRooms(limit: number): Promise<RoomIndexEntry[]> {
    const safeLimit = Math.max(1, Math.min(30, Math.floor(limit)));
    const { drive, folderId } = this.getActiveClient();
    const query = buildRecentRoomsQuery(folderId);

    const listRes = await this.callDrive(() =>
      drive.files.list({
        q: query,
        fields: 'files(id, name, modifiedTime, appProperties)',
        orderBy: 'modifiedTime desc',
        pageSize: Math.min(50, safeLimit + 10),
        spaces: 'drive',
      })
    );

    const validStatuses = new Set<RoomStatus>(['waiting', 'active', 'paused', 'finished']);
    const entries: RoomIndexEntry[] = [];
    const seen = new Set<string>();

    for (const file of listRes.data.files ?? []) {
      if (!file.id) continue;
      const propCode = file.appProperties?.roomCode?.trim().toUpperCase();
      const nameMatch = file.name ? ROOM_FILENAME_RE.exec(file.name) : null;
      const code =
        propCode && VALID_ROOM_CODE_RE.test(propCode)
          ? propCode
          : nameMatch?.[1] ?? null;

      if (!code || seen.has(code)) continue;
      seen.add(code);
      this.fileIdByCode.set(code, file.id);

      const rawStatus = file.appProperties?.status as RoomStatus | undefined;
      const status: RoomStatus =
        rawStatus && validStatuses.has(rawStatus) ? rawStatus : 'active';
      const lastActivityAt =
        file.appProperties?.lastActivityAt &&
        Number.isFinite(Date.parse(file.appProperties.lastActivityAt))
          ? file.appProperties.lastActivityAt
          : file.modifiedTime ?? new Date().toISOString();

      const parsedSize = Number(file.appProperties?.size);
      const size: GridSize | undefined =
        parsedSize === 3 || parsedSize === 4 || parsedSize === 5 || parsedSize === 6
          ? parsedSize
          : undefined;

      const parsedPlayers = Number(file.appProperties?.playerCount);
      const playerCount =
        Number.isInteger(parsedPlayers) && parsedPlayers >= 0 ? parsedPlayers : undefined;

      const rawMaxPlayers = file.appProperties?.maxPlayers;
      const parsedMaxPlayers =
        rawMaxPlayers && rawMaxPlayers.length > 0 ? Number(rawMaxPlayers) : null;
      const maxPlayers =
        rawMaxPlayers === undefined
          ? undefined
          : parsedMaxPlayers !== null && Number.isInteger(parsedMaxPlayers) && parsedMaxPlayers >= 2
            ? parsedMaxPlayers
            : null;

      const parsedRound = Number(file.appProperties?.currentRound);
      const currentRound =
        Number.isInteger(parsedRound) && parsedRound >= 1 ? parsedRound : undefined;

      const title = file.appProperties?.title?.trim() || undefined;
      const hasPassword =
        file.appProperties?.hasPassword === '1'
          ? true
          : file.appProperties?.hasPassword === '0'
            ? false
            : undefined;

      const creatorPlayerId = file.appProperties?.creatorPlayerId?.trim() || undefined;

      entries.push({
        code,
        fileId: file.id,
        status,
        lastActivityAt,
        title,
        size,
        hasPassword,
        playerCount,
        maxPlayers,
        currentRound,
        creatorPlayerId,
      });

      if (entries.length >= safeLimit) break;
    }

    return entries;
  }

  /**
   * Nettoie les salles inactives depuis plus de 30 jours dans GOOGLE_DRIVE_FOLDER_ID :
   * recherche paginée via `files.list` sur `modifiedTime` + `appProperties` (sans télécharger
   * le JSON), puis mise à la corbeille ou suppression définitive selon `options.permanent`.
   */
  async cleanupInactiveRooms(
    cutoffIso: string,
    options: CleanupInactiveOptions
  ): Promise<CleanupInactiveResult> {
    const safeCutoff = assertSafeIsoTimestamp(cutoffIso);
    const cutoffMs = Date.parse(safeCutoff);
    const { drive, folderId } = this.getActiveClient();
    const query = buildInactiveRoomsQuery(folderId, safeCutoff);

    let scanned = 0;
    const removedRoomCodes: string[] = [];
    let pageToken: string | undefined;

    do {
      const listRes = await this.callDrive(() =>
        drive.files.list({
          q: query,
          fields: 'nextPageToken, files(id, name, modifiedTime, appProperties)',
          pageSize: 100,
          pageToken,
          spaces: 'drive',
        })
      );

      const files = listRes.data.files ?? [];
      for (const file of files) {
        if (!file.id) continue;
        scanned += 1;

        const propCode = file.appProperties?.roomCode?.trim().toUpperCase();
        const nameMatch = file.name ? ROOM_FILENAME_RE.exec(file.name) : null;
        const roomCode =
          propCode && VALID_ROOM_CODE_RE.test(propCode)
            ? propCode
            : nameMatch?.[1] ?? null;

        if (!roomCode) continue;

        const activityRef = file.appProperties?.lastActivityAt ?? file.modifiedTime ?? null;
        const activityMs = activityRef ? Date.parse(activityRef) : NaN;
        if (!Number.isFinite(activityMs) || activityMs >= cutoffMs) {
          continue;
        }

        this.assertWriteQuota();
        if (options.permanent) {
          await this.callDrive(() => drive.files.delete({ fileId: file.id! }));
        } else {
          await this.callDrive(() =>
            drive.files.update({
              fileId: file.id!,
              requestBody: { trashed: true },
              fields: 'id, trashed',
            })
          );
        }

        this.fileIdByCode.delete(roomCode);
        removedRoomCodes.push(roomCode);
      }

      pageToken = listRes.data.nextPageToken ?? undefined;
    } while (pageToken);

    return {
      scanned,
      removedCount: removedRoomCodes.length,
      removedRoomCodes,
      mode: options.permanent ? 'permanent' : 'trash',
    };
  }

  /**
   * Test complet de bout en bout sur GOOGLE_DRIVE_FOLDER_ID :
   * création -> lecture -> mise à jour avec If-Match -> suppression.
   */
  async testRoundTrip(): Promise<DriveRoundTripResult> {
    const { drive, folderId } = this.getActiveClient();
    const safeFolderId = assertSafeDriveId(folderId);
    const steps = {
      create: false,
      read: false,
      updateWithEtag: false,
      cleanup: false,
    };

    const probeName = `bingo-live-probe-${Date.now()}.json`;
    let probeFileId: string | null = null;

    try {
      this.assertWriteQuota();
      const createRes = await this.callDrive(() =>
        drive.files.create({
          requestBody: {
            name: probeName,
            parents: [safeFolderId],
            mimeType: 'application/json',
            appProperties: {
              roomCode: 'PROBE0',
              status: 'active',
              lastActivityAt: new Date().toISOString(),
            },
          },
          media: {
            mimeType: 'application/json',
            body: Readable.from([JSON.stringify({ probe: true, step: 1 })]),
          },
          fields: 'id, version',
        })
      );

      probeFileId = createRes.data.id ?? null;
      if (!probeFileId) {
        throw new Error('Impossible de créer le fichier test sur Drive.');
      }
      steps.create = true;

      const [metaRes, mediaRes] = await Promise.all([
        this.callDrive(() => drive.files.get({ fileId: probeFileId!, fields: 'id, version' })),
        this.callDrive(() =>
          drive.files.get({ fileId: probeFileId!, alt: 'media' }, { responseType: 'text' })
        ),
      ]);
      const parsed = JSON.parse(
        typeof mediaRes.data === 'string' ? mediaRes.data : JSON.stringify(mediaRes.data)
      ) as { probe?: boolean };
      if (!parsed.probe) {
        throw new Error('Contenu relu invalide depuis Google Drive.');
      }
      const etag = extractEtag(metaRes.headers, metaRes.data.version);
      steps.read = true;

      const headers: Record<string, string> = {};
      if (isStrongOrWeakEtag(etag)) {
        headers['If-Match'] = etag;
      }
      this.assertWriteQuota();
      await this.callDrive(() =>
        drive.files.update(
          {
            fileId: probeFileId!,
            media: {
              mimeType: 'application/json',
              body: Readable.from([JSON.stringify({ probe: true, step: 2 })]),
            },
            fields: 'id, version',
          },
          { headers }
        )
      );
      steps.updateWithEtag = true;

      await this.callDrive(() => drive.files.delete({ fileId: probeFileId! }));
      probeFileId = null;
      steps.cleanup = true;

      return {
        ok: true,
        steps,
        message: 'Google Drive vérifié : création, lecture, mise à jour (If-Match) et nettoyage réussis.',
      };
    } catch (err) {
      if (probeFileId) {
        try {
          await this.callDrive(() => drive.files.delete({ fileId: probeFileId! }));
          steps.cleanup = true;
        } catch {
          // ignore cleanup error
        }
      }
      const message = err instanceof Error ? err.message : 'Erreur Google Drive inconnue';
      return {
        ok: false,
        steps,
        message,
      };
    }
  }
}

/**
 * Helpers dédiés au panneau de connexion propriétaire (validation du jeton Bearer côté serveur).
 */
export async function validateOwnerAccessToken(
  accessToken: string
): Promise<{ email: string | null; displayName: string | null }> {
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: accessToken });
  const drive = google.drive({ version: 'v3', auth: oauth2Client });
  const about = await executeWithBackoff(() =>
    drive.about.get({ fields: 'user(emailAddress, displayName)' })
  );
  return {
    email: about.data.user?.emailAddress ?? null,
    displayName: about.data.user?.displayName ?? null,
  };
}

export async function listOwnerDriveFolders(accessToken: string): Promise<DriveFolderItem[]> {
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: accessToken });
  const drive = google.drive({ version: 'v3', auth: oauth2Client });
  const res = await executeWithBackoff(() =>
    drive.files.list({
      q: "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
      fields: 'files(id, name, modifiedTime)',
      orderBy: 'modifiedTime desc',
      pageSize: 30,
      spaces: 'drive',
    })
  );
  return (res.data.files ?? [])
    .filter((f): f is { id: string; name: string; modifiedTime?: string | null } =>
      Boolean(f.id && f.name)
    )
    .map((f) => ({
      id: f.id,
      name: f.name,
      modifiedTime: f.modifiedTime ?? null,
    }));
}

export async function createOwnerDriveFolder(
  accessToken: string,
  folderName: string
): Promise<DriveFolderItem> {
  const cleanName = folderName.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80);
  if (cleanName.length < 1) {
    throw new Error('Le nom du dossier ne peut pas être vide.');
  }
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: accessToken });
  const drive = google.drive({ version: 'v3', auth: oauth2Client });
  const res = await executeWithBackoff(() =>
    drive.files.create({
      requestBody: {
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
      },
      fields: 'id, name, modifiedTime',
    })
  );
  if (!res.data.id || !res.data.name) {
    throw new Error('Impossible de créer le dossier sur Google Drive.');
  }
  return {
    id: res.data.id,
    name: res.data.name,
    modifiedTime: res.data.modifiedTime ?? null,
  };
}

export async function getOwnerDriveFolderMetadata(
  accessToken: string,
  folderId: string
): Promise<DriveFolderItem> {
  const safeId = assertSafeDriveId(folderId);
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: accessToken });
  const drive = google.drive({ version: 'v3', auth: oauth2Client });
  const res = await executeWithBackoff(() =>
    drive.files.get({
      fileId: safeId,
      fields: 'id, name, mimeType, trashed, modifiedTime',
    })
  );
  if (res.data.trashed || res.data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('Le dossier sélectionné est introuvable ou dans la corbeille.');
  }
  return {
    id: res.data.id!,
    name: res.data.name ?? safeId,
    modifiedTime: res.data.modifiedTime ?? null,
  };
}
