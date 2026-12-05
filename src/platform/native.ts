import { App } from '@capacitor/app';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { BarcodeFormat, BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { sanitizePublicShareUrl } from '../lib/deepLinks.ts';
import type { ExportFilePayload, PlatformAdapter, SharePayload } from './types.ts';
import { copyTextWeb } from './web.ts';

const NOTIFICATION_CHANNEL_ID = 'bingo-live-events';
let channelInitialized = false;
let nextNotificationId = 1000;

async function ensureNotificationChannel(): Promise<void> {
  if (channelInitialized) return;
  try {
    await LocalNotifications.createChannel({
      id: NOTIFICATION_CHANNEL_ID,
      name: 'Alertes de partie Bingo Live',
      description: 'Validations des joueurs et alertes BINGO en cours de partie',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
    channelInitialized = true;
  } catch {
    // Certains appareils ou versions d'Android ignorent createChannel
  }
}

export function createNativePlatform(): PlatformAdapter {
  return {
    isNative: true,

    async keepAwake(enabled: boolean): Promise<boolean> {
      try {
        if (enabled) {
          await KeepAwake.keepAwake();
        } else {
          await KeepAwake.allowSleep();
        }
        return true;
      } catch {
        return false;
      }
    },

    vibrate(pattern: number | number[] = 18): void {
      try {
        if (Array.isArray(pattern)) {
          if (pattern.length >= 4) {
            void Haptics.notification({ type: NotificationType.Success });
          } else {
            void Haptics.notification({ type: NotificationType.Warning });
          }
          return;
        }
        if (pattern <= 20) {
          void Haptics.impact({ style: ImpactStyle.Light });
        } else if (pattern <= 40) {
          void Haptics.impact({ style: ImpactStyle.Medium });
        } else {
          void Haptics.vibrate({ duration: pattern });
        }
      } catch {
        // ignore haptics errors on unsupported devices
      }
    },

    async share(payload: SharePayload): Promise<'shared' | 'copied' | 'failed'> {
      let safeUrl: string | undefined;
      if (payload.url) {
        try {
          safeUrl = sanitizePublicShareUrl(payload.url);
        } catch {
          return 'failed';
        }
      }

      try {
        await Share.share({
          title: payload.title,
          text: payload.text,
          url: safeUrl,
          dialogTitle: payload.title,
        });
        return 'shared';
      } catch (err) {
        // L'utilisateur a fermé la feuille de partage native ou Share indisponible
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('cancel') || msg.includes('abort')) {
          return 'failed';
        }
      }

      const fallbackText = safeUrl ?? payload.text ?? payload.title;
      const copied = await copyTextWeb(fallbackText);
      return copied ? 'copied' : 'failed';
    },

    async exportFile(payload: ExportFilePayload): Promise<'shared' | 'downloaded' | 'failed'> {
      // 1. Web Share API avec fichier (supporté dans Android System WebView moderne)
      if (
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

      // 2. Partage natif texte pour les exports CSV si le partage de fichier direct n'est pas disponible
      if (payload.mimeType.startsWith('text/')) {
        try {
          const text = await payload.blob.text();
          await Share.share({
            title: payload.title ?? payload.filename,
            text,
            dialogTitle: payload.title ?? payload.filename,
          });
          return 'shared';
        } catch {
          // fallback téléchargement ci-dessous
        }
      }

      // 3. Repli téléchargement local dans la WebView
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
      try {
        const current = await LocalNotifications.checkPermissions();
        if (current.display === 'granted') {
          await ensureNotificationChannel();
          return true;
        }
        const requested = await LocalNotifications.requestPermissions();
        if (requested.display === 'granted') {
          await ensureNotificationChannel();
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },

    async notify(title: string, options?: NotificationOptions): Promise<boolean> {
      try {
        // Ne demande JAMAIS la permission automatiquement ici (uniquement via Réglages)
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted') {
          return false;
        }
        await ensureNotificationChannel();
        nextNotificationId = nextNotificationId >= 2_000_000_000 ? 1000 : nextNotificationId + 1;
        await LocalNotifications.schedule({
          notifications: [
            {
              id: nextNotificationId,
              title,
              body: options?.body ?? '',
              channelId: NOTIFICATION_CHANNEL_ID,
              schedule: { at: new Date(Date.now() + 50) },
              autoCancel: true,
            },
          ],
        });
        return true;
      } catch {
        return false;
      }
    },

    async scanQrCode(): Promise<string | null> {
      try {
        const { supported } = await BarcodeScanner.isSupported();
        if (!supported) {
          throw new Error('Le scanner de QR code n’est pas pris en charge sur cet appareil.');
        }

        // Vérifie la disponibilité du module Google Barcode Scanner sur Android
        try {
          const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
          if (!available) {
            await BarcodeScanner.installGoogleBarcodeScannerModule();
          }
        } catch {
          // Continuer vers scan() si la vérification de module n'est pas requise
        }

        const perm = await BarcodeScanner.checkPermissions();
        if (perm.camera !== 'granted' && perm.camera !== 'limited') {
          const requested = await BarcodeScanner.requestPermissions();
          if (requested.camera !== 'granted' && requested.camera !== 'limited') {
            throw new Error(
              'Autorisation caméra refusée. Activez l’accès à la caméra dans les paramètres Android pour scanner un QR code.'
            );
          }
        }

        const { barcodes } = await BarcodeScanner.scan({
          formats: [BarcodeFormat.QrCode],
        });

        const first = barcodes.find((b) => Boolean(b.rawValue || b.displayValue));
        return first?.rawValue ?? first?.displayValue ?? null;
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        // Annulation volontaire par l'utilisateur -> retourne null silencieusement
        if (msg.includes('cancel')) {
          return null;
        }
        throw err;
      }
    },

    async setStatusBarTheme(theme: 'light' | 'dark'): Promise<void> {
      try {
        await StatusBar.setOverlaysWebView({ overlay: false });
        if (theme === 'dark') {
          await StatusBar.setStyle({ style: Style.Dark });
          await StatusBar.setBackgroundColor({ color: '#0F172A' });
        } else {
          await StatusBar.setStyle({ style: Style.Light });
          await StatusBar.setBackgroundColor({ color: '#FFFFFF' });
        }
      } catch {
        // ignore on devices without configurable status bar
      }
    },

    async hideSplashScreen(): Promise<void> {
      try {
        await SplashScreen.hide();
      } catch {
        // ignore if already hidden
      }
    },

    openExternalUrl(url: string): void {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
        const anchor = document.createElement('a');
        anchor.href = parsed.toString();
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
      } catch {
        // ignore invalid URL
      }
    },

    onBackButton(handler: (info: { canGoBack: boolean }) => void): () => void {
      let disposed = false;
      let handle: { remove: () => Promise<void> } | null = null;

      void App.addListener('backButton', ({ canGoBack }) => {
        if (!disposed) handler({ canGoBack });
      }).then((listener) => {
        if (disposed) {
          void listener.remove();
        } else {
          handle = listener;
        }
      });

      return () => {
        disposed = true;
        if (handle) {
          void handle.remove();
          handle = null;
        }
      };
    },

    onAppUrlOpen(handler: (url: string) => void): () => void {
      let disposed = false;
      let handle: { remove: () => Promise<void> } | null = null;

      void App.addListener('appUrlOpen', ({ url }) => {
        if (!disposed && url) handler(url);
      }).then((listener) => {
        if (disposed) {
          void listener.remove();
        } else {
          handle = listener;
        }
      });

      return () => {
        disposed = true;
        if (handle) {
          void handle.remove();
          handle = null;
        }
      };
    },

    async getLaunchUrl(): Promise<string | null> {
      try {
        const result = await App.getLaunchUrl();
        return result?.url ?? null;
      } catch {
        return null;
      }
    },

    onLifecycle(handlers: { onPause: () => void; onResume: () => void }): () => void {
      let disposed = false;
      const handles: Array<{ remove: () => Promise<void> }> = [];

      const register = (promise: Promise<{ remove: () => Promise<void> }>) => {
        void promise.then((listener) => {
          if (disposed) {
            void listener.remove();
          } else {
            handles.push(listener);
          }
        });
      };

      register(
        App.addListener('pause', () => {
          if (!disposed) handlers.onPause();
        })
      );
      register(
        App.addListener('resume', () => {
          if (!disposed) handlers.onResume();
        })
      );

      return () => {
        disposed = true;
        for (const h of handles) {
          void h.remove();
        }
        handles.length = 0;
      };
    },

    exitApp(): void {
      void App.exitApp();
    },
  };
}
