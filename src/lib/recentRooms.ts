import { isValidGridSize, normalizeRoomCode, ROOM_CODE_LENGTH } from '../../shared/protocol.ts';
import type { GridSize, PublicRoomState, RoomStatus } from '../../shared/types.ts';

export interface LocalRecentRoom {
  code: string;
  title: string;
  size: GridSize;
  status: RoomStatus;
  hasPassword: boolean;
  lastVisitedAt: string;
}

const RECENT_ROOMS_STORAGE_KEY = 'bingo-live:recent-rooms:v1';
const MAX_LOCAL_RECENT_ROOMS = 12;
const VALID_STATUSES: readonly RoomStatus[] = ['waiting', 'active', 'paused', 'finished'];

function isValidStatus(value: unknown): value is RoomStatus {
  return typeof value === 'string' && VALID_STATUSES.includes(value as RoomStatus);
}

/**
 * Lit les salles récemment visitées sur cet appareil (aucune clé admin ni secret stocké).
 */
export function loadLocalRecentRooms(): LocalRecentRoom[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(RECENT_ROOMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const result: LocalRecentRoom[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Partial<LocalRecentRoom>;
      const code = typeof obj.code === 'string' ? normalizeRoomCode(obj.code) : '';
      if (code.length !== ROOM_CODE_LENGTH || seen.has(code)) continue;
      seen.add(code);

      const title =
        typeof obj.title === 'string' && obj.title.trim().length > 0
          ? obj.title.trim().slice(0, 80)
          : `Salle ${code}`;
      const size: GridSize = isValidGridSize(obj.size) ? obj.size : 5;
      const status: RoomStatus = isValidStatus(obj.status) ? obj.status : 'active';
      const lastVisitedAt =
        typeof obj.lastVisitedAt === 'string' && Number.isFinite(Date.parse(obj.lastVisitedAt))
          ? obj.lastVisitedAt
          : new Date().toISOString();

      result.push({
        code,
        title,
        size,
        status,
        hasPassword: Boolean(obj.hasPassword),
        lastVisitedAt,
      });
      if (result.length >= MAX_LOCAL_RECENT_ROOMS) break;
    }

    return result.sort((a, b) => Date.parse(b.lastVisitedAt) - Date.parse(a.lastVisitedAt));
  } catch {
    return [];
  }
}

function saveLocalRecentRooms(items: LocalRecentRoom[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      RECENT_ROOMS_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_LOCAL_RECENT_ROOMS))
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Mémorise localement une salle visitée sur cet appareil (sans jamais stocker la clé admin).
 */
export function recordLocalRecentRoom(
  room: Pick<PublicRoomState, 'code' | 'title' | 'size' | 'status' | 'hasPassword'>
): void {
  const code = normalizeRoomCode(room.code);
  if (code.length !== ROOM_CODE_LENGTH) return;

  const existing = loadLocalRecentRooms().filter((item) => item.code !== code);
  const entry: LocalRecentRoom = {
    code,
    title: room.title.trim().slice(0, 80) || `Salle ${code}`,
    size: isValidGridSize(room.size) ? room.size : 5,
    status: isValidStatus(room.status) ? room.status : 'active',
    hasPassword: Boolean(room.hasPassword),
    lastVisitedAt: new Date().toISOString(),
  };

  saveLocalRecentRooms([entry, ...existing].slice(0, MAX_LOCAL_RECENT_ROOMS));
}

export function removeLocalRecentRoom(rawCode: string): LocalRecentRoom[] {
  const code = normalizeRoomCode(rawCode);
  const next = loadLocalRecentRooms().filter((item) => item.code !== code);
  saveLocalRecentRooms(next);
  return next;
}
