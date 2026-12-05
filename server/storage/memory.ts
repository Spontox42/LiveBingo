import crypto from 'node:crypto';
import type { RoomData } from '../../shared/types.ts';
import {
  buildAppProperties,
  EtagConflictError,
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

interface MemoryEntry {
  data: RoomData;
  etag: string;
  version: number;
  fileId: string;
  trashed: boolean;
}

export interface MemoryRoomStoreOptions {
  /** Latence réseau simulée (en ms) pour tester la concurrence et les retries */
  latencyMs?: number;
}

function cloneRoom(room: RoomData): RoomData {
  return JSON.parse(JSON.stringify(room)) as RoomData;
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Implémentation en mémoire de RoomStore réservée UNIQUEMENT aux tests automatisés.
 * Ne jamais utiliser en production.
 */
export class MemoryRoomStore implements RoomStore {
  private readonly rooms = new Map<string, MemoryEntry>();
  private readonly pendingWriteConflicts = new Map<string, Array<((room: RoomData) => void) | undefined>>();
  private latencyMs: number;
  public writeCount = 0;
  public readCount = 0;
  public conflictCount = 0;
  public cleanupCallCount = 0;
  public readonly trashedRoomCodes: string[] = [];
  public readonly permanentlyDeletedRoomCodes: string[] = [];

  constructor(options?: MemoryRoomStoreOptions) {
    this.latencyMs = Math.max(0, options?.latencyMs ?? 0);
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  getStatus(): StorageStatus {
    return {
      mode: 'memory-test',
      configured: true,
      folderId: 'memory-test-folder',
      folderName: 'Memory Test Store',
      ownerEmail: null,
    };
  }

  getPublicStatus(): PublicStorageStatus {
    return toPublicStorageStatus(this.getStatus());
  }

  isConfigured(): boolean {
    return true;
  }

  async getRoom(code: string): Promise<StoredRoom | null> {
    await delay(this.latencyMs);
    this.readCount += 1;
    const entry = this.rooms.get(code.toUpperCase());
    if (!entry || entry.trashed) return null;
    const cloned = cloneRoom(entry.data);
    return {
      data: cloned,
      etag: entry.etag,
      fileId: entry.fileId,
      appProperties: buildAppProperties(cloned),
    };
  }

  async createRoom(room: RoomData): Promise<StoredRoom> {
    await delay(this.latencyMs);
    const key = room.code.toUpperCase();
    const existing = this.rooms.get(key);
    if (existing && !existing.trashed) {
      throw new EtagConflictError(key, `La salle ${key} existe déjà`);
    }
    this.writeCount += 1;
    const cloned = cloneRoom(room);
    const entry: MemoryEntry = {
      data: cloned,
      version: 1,
      etag: `"mem-v1-${crypto.randomBytes(4).toString('hex')}"`,
      fileId: `mem-file-${key}`,
      trashed: false,
    };
    this.rooms.set(key, entry);
    return {
      data: cloneRoom(entry.data),
      etag: entry.etag,
      fileId: entry.fileId,
      appProperties: buildAppProperties(entry.data),
    };
  }

  async updateRoom(
    code: string,
    room: RoomData,
    expectedEtag: string,
    _knownFileId?: string
  ): Promise<StoredRoom> {
    await delay(this.latencyMs);
    const key = code.toUpperCase();
    const existing = this.rooms.get(key);
    if (!existing || existing.trashed) {
      throw new Error(`Salle ${key} introuvable dans MemoryRoomStore`);
    }

    const queue = this.pendingWriteConflicts.get(key);
    if (queue && queue.length > 0) {
      const mutator = queue.shift();
      if (queue.length === 0) {
        this.pendingWriteConflicts.delete(key);
      }
      const nextData = cloneRoom(existing.data);
      if (mutator) mutator(nextData);
      const nextVersion = existing.version + 1;
      this.rooms.set(key, {
        data: nextData,
        version: nextVersion,
        etag: `"mem-v${nextVersion}-ext-${crypto.randomBytes(4).toString('hex')}"`,
        fileId: existing.fileId,
        trashed: false,
      });
      this.conflictCount += 1;
      throw new EtagConflictError(key);
    }

    if (existing.etag !== expectedEtag) {
      this.conflictCount += 1;
      throw new EtagConflictError(key);
    }

    this.writeCount += 1;
    const nextVersion = existing.version + 1;
    const updated: MemoryEntry = {
      data: cloneRoom(room),
      version: nextVersion,
      etag: `"mem-v${nextVersion}-${crypto.randomBytes(4).toString('hex')}"`,
      fileId: existing.fileId,
      trashed: false,
    };
    this.rooms.set(key, updated);
    return {
      data: cloneRoom(updated.data),
      etag: updated.etag,
      fileId: updated.fileId,
      appProperties: buildAppProperties(updated.data),
    };
  }

  async listRecentRooms(limit: number): Promise<RoomIndexEntry[]> {
    await delay(this.latencyMs);
    const safeLimit = Math.max(1, Math.min(30, Math.floor(limit)));
    return Array.from(this.rooms.values())
      .filter((entry) => !entry.trashed)
      .sort((a, b) => Date.parse(b.data.lastActivityAt) - Date.parse(a.data.lastActivityAt))
      .slice(0, safeLimit)
      .map((entry) => ({
        code: entry.data.code,
        fileId: entry.fileId,
        status: entry.data.status,
        lastActivityAt: entry.data.lastActivityAt,
        title: entry.data.title,
        size: entry.data.size,
        hasPassword: Boolean(entry.data.passwordHash),
        playerCount: entry.data.players.filter((p) => !p.excluded).length,
        maxPlayers: entry.data.settings?.maxPlayers ?? null,
        currentRound: entry.data.currentRound,
        creatorPlayerId: entry.data.creatorPlayerId ?? undefined,
      }));
  }

  async cleanupInactiveRooms(
    cutoffIso: string,
    options: CleanupInactiveOptions
  ): Promise<CleanupInactiveResult> {
    await delay(this.latencyMs);
    this.cleanupCallCount += 1;
    const cutoffMs = Date.parse(cutoffIso);
    let scanned = 0;
    const removedRoomCodes: string[] = [];

    for (const [code, entry] of this.rooms.entries()) {
      if (entry.trashed) continue;
      scanned += 1;
      const activityMs = Date.parse(entry.data.lastActivityAt);
      if (!Number.isFinite(activityMs) || activityMs >= cutoffMs) continue;

      if (options.permanent) {
        this.rooms.delete(code);
        this.permanentlyDeletedRoomCodes.push(code);
      } else {
        entry.trashed = true;
        this.trashedRoomCodes.push(code);
      }
      removedRoomCodes.push(code);
    }

    return {
      scanned,
      removedCount: removedRoomCodes.length,
      removedRoomCodes,
      mode: options.permanent ? 'permanent' : 'trash',
    };
  }

  async testRoundTrip(): Promise<DriveRoundTripResult> {
    return {
      ok: true,
      steps: {
        create: true,
        read: true,
        updateWithEtag: true,
        cleanup: true,
      },
      message: 'MemoryRoomStore opérationnel (environnement de test uniquement).',
    };
  }

  /**
   * Utilitaire de test uniquement : simule une modification externe concurrente
   * pour tester la gestion des conflits ETag (HTTP 412).
   */
  simulateExternalMutation(code: string, mutate: (room: RoomData) => void): void {
    const key = code.toUpperCase();
    const existing = this.rooms.get(key);
    if (!existing) throw new Error(`Salle ${key} introuvable`);
    const nextData = cloneRoom(existing.data);
    mutate(nextData);
    const nextVersion = existing.version + 1;
    this.rooms.set(key, {
      data: nextData,
      version: nextVersion,
      etag: `"mem-v${nextVersion}-ext-${crypto.randomBytes(4).toString('hex')}"`,
      fileId: existing.fileId,
      trashed: existing.trashed,
    });
  }

  /**
   * Utilitaire de test uniquement : force la prochaine tentative d'écriture sur cette salle
   * à échouer en HTTP 412 EtagConflictError (avec mutation externe optionnelle).
   */
  injectNextWriteConflict(code: string, mutate?: (room: RoomData) => void): void {
    const key = code.toUpperCase();
    const existing = this.pendingWriteConflicts.get(key) ?? [];
    existing.push(mutate);
    this.pendingWriteConflicts.set(key, existing);
  }
}
