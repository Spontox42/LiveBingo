export type ThemePreference = 'light' | 'dark' | 'auto';
export type TextSizePreference = 'sm' | 'md' | 'lg';

export interface DevicePreferences {
  theme: ThemePreference;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  notificationsEnabled: boolean;
  textSize: TextSizePreference;
  colorblindMode: boolean;
  showCellPseudo: boolean;
  showCellTime: boolean;
  keepAwake: boolean;
}

export const PREFERENCES_STORAGE_KEY = 'bingo-live:device-preferences:v1';

export const DEFAULT_DEVICE_PREFERENCES: DevicePreferences = {
  theme: 'auto',
  soundEnabled: true,
  vibrationEnabled: true,
  notificationsEnabled: true,
  textSize: 'md',
  colorblindMode: false,
  showCellPseudo: true,
  showCellTime: true,
  keepAwake: false,
};

export function loadDevicePreferences(): DevicePreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_DEVICE_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DEVICE_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<DevicePreferences>;
    return {
      theme:
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'auto'
          ? parsed.theme
          : DEFAULT_DEVICE_PREFERENCES.theme,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_DEVICE_PREFERENCES.soundEnabled,
      vibrationEnabled:
        typeof parsed.vibrationEnabled === 'boolean'
          ? parsed.vibrationEnabled
          : DEFAULT_DEVICE_PREFERENCES.vibrationEnabled,
      notificationsEnabled:
        typeof parsed.notificationsEnabled === 'boolean'
          ? parsed.notificationsEnabled
          : DEFAULT_DEVICE_PREFERENCES.notificationsEnabled,
      textSize:
        parsed.textSize === 'sm' || parsed.textSize === 'md' || parsed.textSize === 'lg'
          ? parsed.textSize
          : DEFAULT_DEVICE_PREFERENCES.textSize,
      colorblindMode:
        typeof parsed.colorblindMode === 'boolean'
          ? parsed.colorblindMode
          : DEFAULT_DEVICE_PREFERENCES.colorblindMode,
      showCellPseudo:
        typeof parsed.showCellPseudo === 'boolean'
          ? parsed.showCellPseudo
          : DEFAULT_DEVICE_PREFERENCES.showCellPseudo,
      showCellTime:
        typeof parsed.showCellTime === 'boolean'
          ? parsed.showCellTime
          : DEFAULT_DEVICE_PREFERENCES.showCellTime,
      keepAwake:
        typeof parsed.keepAwake === 'boolean'
          ? parsed.keepAwake
          : DEFAULT_DEVICE_PREFERENCES.keepAwake,
    };
  } catch {
    return { ...DEFAULT_DEVICE_PREFERENCES };
  }
}

export function saveDevicePreferences(prefs: DevicePreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function clearDevicePreferences(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PREFERENCES_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Calcule des initiales courtes (1 à 2 caractères) pour le mode daltonien.
 * Ex: "Alice Martin" -> "AM", "Bruno" -> "BR", "J-L" -> "JL".
 */
export function getPlayerInitials(pseudo: string): string {
  const cleaned = pseudo.trim();
  if (!cleaned) return '??';
  const words = cleaned.split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) {
    const first = Array.from(words[0])[0] ?? '';
    const second = Array.from(words[1])[0] ?? '';
    return `${first}${second}`.toUpperCase();
  }
  const chars = Array.from(cleaned);
  return chars.slice(0, 2).join('').toUpperCase();
}

export function getTextSizeMultiplier(size: TextSizePreference): number {
  if (size === 'sm') return 0.9;
  if (size === 'lg') return 1.16;
  return 1;
}

export function getAppVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0) {
    return __APP_VERSION__;
  }
  return '1.0.0';
}
