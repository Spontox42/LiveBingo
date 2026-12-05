import { AlertTriangle, ArrowUpCircle, ExternalLink, RefreshCw } from 'lucide-react';
import { OUTDATED_CLIENT_MESSAGE, PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { getAppVersion } from '../lib/preferences.ts';
import { getReleasesUrl } from '../lib/urls.ts';
import { platform } from '../platform/index.ts';

export function UpdateRequiredScreen() {
  const releasesUrl = getReleasesUrl();
  const appVersion = getAppVersion();

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="update-required-title"
      className="fixed inset-0 z-[100] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-5 safe-top safe-bottom"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-5 text-center">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center">
          <ArrowUpCircle className="w-7 h-7 text-[#1D4ED8] dark:text-blue-400" />
        </div>

        <div className="space-y-2">
          <h1
            id="update-required-title"
            className="text-xl font-bold text-slate-900 dark:text-slate-100"
          >
            {OUTDATED_CLIENT_MESSAGE}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            Cette version de Bingo Live n’est plus compatible avec le serveur. Installez la
            dernière version pour continuer à rejoindre les salles.
          </p>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-mono text-slate-600 dark:text-slate-300">
          Bingo Live v{appVersion} · PROTOCOL_VERSION = {PROTOCOL_VERSION}
        </div>

        <div className="space-y-2.5">
          {releasesUrl && (
            <button
              type="button"
              onClick={() => platform.openExternalUrl(releasesUrl)}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center justify-center gap-2"
            >
              <span>Télécharger la dernière version</span>
              <ExternalLink className="w-4 h-4 shrink-0" />
            </button>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors inline-flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-4 h-4 shrink-0" />
            <span>Réessayer</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function ServerConfigErrorScreen({ message }: { message: string }) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="server-config-error-title"
      className="fixed inset-0 z-[100] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-5 safe-top safe-bottom"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800/60 shadow-2xl p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400" />
          </div>
          <h1
            id="server-config-error-title"
            className="text-lg font-bold text-slate-900 dark:text-slate-100"
          >
            Serveur non configuré
          </h1>
        </div>

        <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{message}</p>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Dans le build Android, renseignez la variable{' '}
          <span className="font-mono font-semibold">VITE_SERVER_URL</span> (ex.{' '}
          <span className="font-mono">https://votre-serveur.example.com</span>) avant d’exécuter{' '}
          <span className="font-mono">npm run cap:sync</span>.
        </div>
      </div>
    </div>
  );
}
