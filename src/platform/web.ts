import { sanitizePublicShareUrl } from '../lib/deepLinks.ts';
import type { ExportFilePayload, PlatformAdapter, SharePayload } from './types.ts';

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}

let activeWakeLock: WakeLockSentinelLike | null = null;

export async function copyTextWeb(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function createWebPlatform(): PlatformAdapter {
  return {
    isNative: false,

    async keepAwake(enabled: boolean): Promise<boolean> {
      if (typeof navigator === 'undefined') return false;
      const wakeLockApi = (
        navigator as Navigator & {
          wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
        }
      ).wakeLock;

      if (!enabled) {
        if (activeWakeLock && !activeWakeLock.released) {
          try {
            await activeWakeLock.release();
          } catch {
            // ignore
          }
        }
        activeWakeLock = null;
        return true;
      }

      if (!wakeLockApi) return false;
      try {
        activeWakeLock = await wakeLockApi.request('screen');
        return true;
      } catch {
        return false;
      }
    },

    vibrate(pattern: number | number[] = 18): void {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(pattern);
        }
      } catch {
        // ignore unsupported browsers
      }
    },

    async share(payload: SharePayload): Promise<'shared' | 'copied' | 'failed'> {
      const safePayload: SharePayload = {
        ...payload,
        url: payload.url ? sanitizePublicShareUrl(payload.url) : undefined,
      };
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share(safePayload);
          return 'shared';
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return 'failed';
          }
        }
      }
      const fallbackText = safePayload.url ?? safePayload.text ?? safePayload.title;
      const copied = await copyTextWeb(fallbackText);
      return copied ? 'copied' : 'failed';
    },

    async exportFile(payload: ExportFilePayload): Promise<'shared' | 'downloaded' | 'failed'> {
      try {
        const url = URL.createObjectURL(payload.blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = payload.filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(() => URL.revokeObjectURL(url), 2500);
        return 'downloaded';
      } catch {
        return 'failed';
      }
    },

    async copyToClipboard(text: string): Promise<boolean> {
      return copyTextWeb(text);
    },

    async requestNotificationPermission(): Promise<boolean> {
      if (typeof window === 'undefined' || !('Notification' in window)) return false;
      if (Notification.permission === 'granted') return true;
      if (Notification.permission === 'denied') return false;
      try {
        const result = await Notification.requestPermission();
        return result === 'granted';
      } catch {
        return false;
      }
    },

    async notify(title: string, options?: NotificationOptions): Promise<boolean> {
      if (typeof window === 'undefined' || !('Notification' in window)) return false;
      if (Notification.permission !== 'granted') return false;
      try {
        new Notification(title, options);
        return true;
      } catch {
        return false;
      }
    },

    async scanQrCode(): Promise<string | null> {
      return null;
    },

    async setStatusBarTheme(): Promise<void> {
      // Géré via <meta name="theme-color"> sur le web
    },

    async hideSplashScreen(): Promise<void> {
      // Aucun splash natif sur le web
    },

    openExternalUrl(url: string): void {
      try {
        const parsed = new URL(url, window.location.origin);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
        const anchor = document.createElement('a');
        anchor.href = parsed.toString();
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.click();
      } catch {
        // ignore invalid URL
      }
    },

    onBackButton(handler: (info: { canGoBack: boolean }) => void): () => void {
      if (typeof window === 'undefined') return () => {};
      const listener = () => handler({ canGoBack: window.history.length > 1 });
      window.addEventListener('popstate', listener);
      return () => window.removeEventListener('popstate', listener);
    },

    onAppUrlOpen(): () => void {
      return () => {};
    },

    async getLaunchUrl(): Promise<string | null> {
      return null;
    },

    onLifecycle(handlers: { onPause: () => void; onResume: () => void }): () => void {
      if (typeof document === 'undefined') return () => {};
      const onVisibility = () => {
        if (document.visibilityState === 'hidden') {
          handlers.onPause();
        } else if (document.visibilityState === 'visible') {
          handlers.onResume();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => document.removeEventListener('visibilitychange', onVisibility);
    },

    exitApp(): void {
      // Sans effet dans un navigateur web
    },
  };
}
