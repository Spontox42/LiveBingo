import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { platform } from '../platform/index.ts';

export interface PWAInstallButtonProps {
  compact?: boolean;
  showFallbackHint?: boolean;
}

export function PWAInstallButton({
  compact = false,
  showFallbackHint = false,
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (platform.isNative) {
    return null;
  }

  if (isInstalled) {
    if (!showFallbackHint) return null;
    return (
      <p className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">
        Application déjà installée sur l’écran d’accueil.
      </p>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        className={`${
          compact ? 'min-h-[40px] px-3 text-xs' : 'min-h-[44px] px-4 text-sm w-full sm:w-auto'
        } rounded-xl bg-[#1D4ED8] text-white font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap`}
      >
        <Download className="w-4 h-4 shrink-0" />
        Installer l’application
      </button>
    );
  }

  if (isIOS || showFallbackHint) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className={`${
            compact ? 'min-h-[40px] px-3 text-xs' : 'min-h-[44px] px-4 text-sm w-full sm:w-auto'
          } rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap`}
        >
          <Smartphone className="w-4 h-4 shrink-0" />
          {isIOS ? 'Ajouter sur iPhone / iPad' : 'Installer sur l’écran d’accueil'}
        </button>

        {showGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-guide-title"
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 shadow-xl space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3
                  id="pwa-install-guide-title"
                  className="text-base font-bold text-slate-900 dark:text-slate-100"
                >
                  Installer Bingo Live
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Fermer les instructions d'installation"
                  className="min-h-[40px] min-w-[40px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {isIOS ? (
                <ol className="list-decimal list-inside space-y-1.5 text-sm text-slate-600 dark:text-slate-300">
                  <li>
                    Appuyez sur le bouton <strong>Partager</strong> dans la barre de Safari.
                  </li>
                  <li>
                    Faites défiler et choisissez <strong>Sur l’écran d’accueil</strong>.
                  </li>
                  <li>
                    Appuyez sur <strong>Ajouter</strong> en haut à droite.
                  </li>
                </ol>
              ) : (
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Ouvrez le menu de votre navigateur (⋮ ou icône d’installation dans la barre
                  d’adresse) puis choisissez <strong>Installer l’application</strong> ou{' '}
                  <strong>Ajouter à l’écran d’accueil</strong>.
                </p>
              )}
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-semibold"
              >
                Fermer
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
