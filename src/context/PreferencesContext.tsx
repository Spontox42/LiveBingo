import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  clearDevicePreferences,
  DEFAULT_DEVICE_PREFERENCES,
  loadDevicePreferences,
  saveDevicePreferences,
  type DevicePreferences,
} from '../lib/preferences.ts';
import { platform } from '../platform/index.ts';

interface PreferencesContextValue {
  preferences: DevicePreferences;
  resolvedTheme: 'light' | 'dark';
  wakeLockActive: boolean;
  updatePreferences: (patch: Partial<DevicePreferences>) => void;
  resetPreferences: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function detectSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<DevicePreferences>(() => loadDevicePreferences());
  const [systemDark, setSystemDark] = useState<boolean>(() => detectSystemDark());
  const [wakeLockActive, setWakeLockActive] = useState(false);

  // Écoute le thème système pour le mode "automatique"
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  const resolvedTheme: 'light' | 'dark' =
    preferences.theme === 'auto' ? (systemDark ? 'dark' : 'light') : preferences.theme;

  // Applique le thème (.dark + color-scheme + meta theme-color) et la taille de texte
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.classList.toggle('dark', resolvedTheme === 'dark');
    root.style.colorScheme = resolvedTheme;
    root.dataset.textSize = preferences.textSize;

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', resolvedTheme === 'dark' ? '#0F172A' : '#F8FAFC');
    }
  }, [resolvedTheme, preferences.textSize]);

  // Maintien de l'écran allumé via src/platform (Wake Lock sur le web + réacquisition après retour d'onglet)
  useEffect(() => {
    let cancelled = false;
    const syncWakeLock = async () => {
      const ok = await platform.keepAwake(preferences.keepAwake);
      if (!cancelled) {
        setWakeLockActive(preferences.keepAwake && ok);
      }
    };
    void syncWakeLock();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && preferences.keepAwake) {
        void syncWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [preferences.keepAwake]);

  const updatePreferences = useCallback((patch: Partial<DevicePreferences>) => {
    setPreferences((prev) => {
      const next: DevicePreferences = { ...prev, ...patch };
      saveDevicePreferences(next);
      return next;
    });
  }, []);

  const resetPreferences = useCallback(() => {
    clearDevicePreferences();
    setPreferences({ ...DEFAULT_DEVICE_PREFERENCES });
    void platform.keepAwake(false);
    setWakeLockActive(false);
  }, []);

  const value = useMemo<PreferencesContextValue>(
    () => ({
      preferences,
      resolvedTheme,
      wakeLockActive,
      updatePreferences,
      resetPreferences,
    }),
    [preferences, resolvedTheme, wakeLockActive, updatePreferences, resetPreferences]
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function useDevicePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error('useDevicePreferences doit être utilisé dans PreferencesProvider');
  }
  return ctx;
}
