import { CURATED_PLAYER_COLORS } from '../../shared/protocol.ts';

export interface DeviceIdentity {
  playerId: string;
  playerSecret: string;
  lastPseudo?: string;
  lastColor?: string;
}

const IDENTITY_STORAGE_KEY = 'bingo-live:device-identity:v1';

function generateRandomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pl-${generateRandomHex(16)}`;
}

export function getOrCreateDeviceIdentity(): DeviceIdentity {
  try {
    const raw = window.localStorage.getItem(IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeviceIdentity>;
      if (
        typeof parsed.playerId === 'string' &&
        parsed.playerId.length >= 8 &&
        typeof parsed.playerSecret === 'string' &&
        parsed.playerSecret.length >= 16
      ) {
        return {
          playerId: parsed.playerId,
          playerSecret: parsed.playerSecret,
          lastPseudo: typeof parsed.lastPseudo === 'string' ? parsed.lastPseudo : undefined,
          lastColor: typeof parsed.lastColor === 'string' ? parsed.lastColor : undefined,
        };
      }
    }
  } catch {
    // ignore corrupted storage
  }

  const created: DeviceIdentity = {
    playerId: generateUuid(),
    playerSecret: generateRandomHex(32),
    lastColor: CURATED_PLAYER_COLORS[Math.floor(Math.random() * CURATED_PLAYER_COLORS.length)].hex,
  };
  saveDeviceIdentity(created);
  return created;
}

export function saveDeviceIdentity(identity: DeviceIdentity): void {
  try {
    window.localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // ignore storage quota errors
  }
}

export function updateSavedPreferences(pseudo: string, color: string): DeviceIdentity {
  const current = getOrCreateDeviceIdentity();
  const next: DeviceIdentity = {
    ...current,
    lastPseudo: pseudo,
    lastColor: color,
  };
  saveDeviceIdentity(next);
  return next;
}

export function clearAllDeviceData(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith('bingo-live:')) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
      }
    }
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const sessionKeys: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (key && key.startsWith('bingo-live:')) {
          sessionKeys.push(key);
        }
      }
      for (const key of sessionKeys) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Extrait la clé admin depuis le fragment URL (#admin=...) sans jamais la transmettre dans une requête GET.
 */
export function extractAdminKeyFromHash(hash: string): string | null {
  if (!hash) return null;
  const cleaned = hash.replace(/^#/, '');
  const params = new URLSearchParams(cleaned);
  const key = params.get('admin')?.trim();
  return key && key.length >= 8 ? key : null;
}
