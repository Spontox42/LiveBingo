/**
 * Abstraction unique des fonctionnalités dépendantes de la plateforme.
 * Implémentation Web pour les étapes 1 à 6 ; sera remplacée par Capacitor à l'étape 7
 * sans modifier le reste du code applicatif.
 */

export interface SharePayload {
  title: string;
  text?: string;
  url?: string;
}

export interface ExportFilePayload {
  blob: Blob;
  filename: string;
  mimeType: string;
  title?: string;
}

export interface PlatformAdapter {
  /** Maintient l'écran allumé (Wake Lock API sur le web, KeepAwake sur Capacitor) */
  keepAwake(enabled: boolean): Promise<boolean>;
  /** Retour haptique court */
  vibrate(pattern?: number | number[]): void;
  /** Partage natif ou copie dans le presse-papiers en repli */
  share(payload: SharePayload): Promise<'shared' | 'copied' | 'failed'>;
  /** Exporte un fichier (téléchargement sur le web, partage natif dans l'app) */
  exportFile(payload: ExportFilePayload): Promise<'shared' | 'downloaded' | 'failed'>;
  /** Copie directe dans le presse-papiers */
  copyToClipboard(text: string): Promise<boolean>;
  /** Notification locale (si permission accordée) */
  notify(title: string, options?: NotificationOptions): Promise<boolean>;
  /** Scan de QR code (non disponible nativement sur navigateur web -> retourne null) */
  scanQrCode(): Promise<string | null>;
  /** Ouvre une URL externe en toute sécurité */
  openExternalUrl(url: string): void;
  /** Intercepte le bouton retour matériel / navigateur */
  onBackButton(handler: () => void): () => void;
}

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}

let activeWakeLock: WakeLockSentinelLike | null = null;

async function copyTextWeb(text: string): Promise<boolean> {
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

export const platform: PlatformAdapter = {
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
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share(payload);
        return 'shared';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'failed';
        }
      }
    }
    const fallbackText = payload.url ?? payload.text ?? payload.title;
    const copied = await copyTextWeb(fallbackText);
    return copied ? 'copied' : 'failed';
  },

  async exportFile(payload: ExportFilePayload): Promise<'shared' | 'downloaded' | 'failed'> {
    // Dans l'app native / WebView mobile (Capacitor), on privilégie le partage natif de fichier
    const isNativeWrapper =
      typeof window !== 'undefined' &&
      Boolean((window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());

    if (
      isNativeWrapper &&
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof File !== 'undefined'
    ) {
      try {
        const file = new File([payload.blob], payload.filename, { type: payload.mimeType });
        const canShareFiles =
          typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : false;
        if (canShareFiles) {
          await navigator.share({
            title: payload.title ?? payload.filename,
            files: [file],
          });
          return 'shared';
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'failed';
        }
      }
    }

    // Sur le web (et en repli), téléchargement direct du fichier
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

  async notify(title: string, options?: NotificationOptions): Promise<boolean> {
    if (typeof window === 'undefined' || !('Notification' in window)) return false;
    if (Notification.permission === 'granted') {
      new Notification(title, options);
      return true;
    }
    if (Notification.permission !== 'denied') {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        new Notification(title, options);
        return true;
      }
    }
    return false;
  },

  async scanQrCode(): Promise<string | null> {
    // Sera implémenté avec un plugin Capacitor à l'étape 7
    return null;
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

  onBackButton(handler: () => void): () => void {
    if (typeof window === 'undefined') return () => {};
    const listener = () => handler();
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  },
};
