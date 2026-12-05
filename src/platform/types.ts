/**
 * Contrat unique des fonctionnalités dépendantes de la plateforme (Web / Capacitor Android).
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
  /** Vrai uniquement dans le paquet natif Capacitor (Android) */
  readonly isNative: boolean;
  /** Maintient l'écran allumé (Wake Lock sur le web, KeepAwake sur Capacitor) */
  keepAwake(enabled: boolean): Promise<boolean>;
  /** Retour haptique court ou motif de vibration */
  vibrate(pattern?: number | number[]): void;
  /** Partage natif ou copie dans le presse-papiers en repli */
  share(payload: SharePayload): Promise<'shared' | 'copied' | 'failed'>;
  /** Exporte un fichier (téléchargement sur le web, partage natif dans l'app) */
  exportFile(payload: ExportFilePayload): Promise<'shared' | 'downloaded' | 'failed'>;
  /** Copie directe dans le presse-papiers */
  copyToClipboard(text: string): Promise<boolean>;
  /** Demande la permission de notifications locales (uniquement sur action utilisateur) */
  requestNotificationPermission(): Promise<boolean>;
  /** Envoie une notification locale si la permission est déjà accordée */
  notify(title: string, options?: NotificationOptions): Promise<boolean>;
  /** Scan d'un QR code (ML Kit BarcodeScanner sur Android, null sur web) */
  scanQrCode(): Promise<string | null>;
  /** Applique la couleur et le contraste de la barre d'état Android */
  setStatusBarTheme(theme: 'light' | 'dark'): Promise<void>;
  /** Masque l'écran de démarrage natif une fois l'interface prête */
  hideSplashScreen(): Promise<void>;
  /** Ouvre une URL externe http/https en toute sécurité */
  openExternalUrl(url: string): void;
  /** Intercepte le bouton retour matériel (Android) ou popstate (web) */
  onBackButton(handler: (info: { canGoBack: boolean }) => void): () => void;
  /** Écoute les liens profonds reçus à chaud (bingolive:// ou https://) */
  onAppUrlOpen(handler: (url: string) => void): () => void;
  /** Récupère l'éventuel lien profond ayant lancé l'application à froid */
  getLaunchUrl(): Promise<string | null>;
  /** Écoute les transitions pause / resume de l'application */
  onLifecycle(handlers: { onPause: () => void; onResume: () => void }): () => void;
  /** Quitte proprement l'application Android */
  exitApp(): void;
}
