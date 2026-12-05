import {
  Bell,
  Eye,
  Info,
  LogOut,
  Monitor,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Tv,
  Type,
  Vibrate,
  Volume2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { useDevicePreferences } from '../context/PreferencesContext.tsx';
import {
  getAppVersion,
  type TextSizePreference,
  type ThemePreference,
} from '../lib/preferences.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export interface DeviceSettingsPanelProps {
  roomCode?: string;
  onRequestLeaveAndErase?: () => void;
  onRequestNotificationPermission?: () => void;
}

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: 'light' | 'dark' | 'auto' }> =
  [
    { value: 'light', label: 'Clair', icon: 'light' },
    { value: 'dark', label: 'Sombre', icon: 'dark' },
    { value: 'auto', label: 'Automatique', icon: 'auto' },
  ];

const TEXT_SIZE_OPTIONS: Array<{ value: TextSizePreference; label: string }> = [
  { value: 'sm', label: 'Compact' },
  { value: 'md', label: 'Normal' },
  { value: 'lg', label: 'Grand' },
];

export function DeviceSettingsPanel({
  roomCode,
  onRequestLeaveAndErase,
  onRequestNotificationPermission,
}: DeviceSettingsPanelProps) {
  const { preferences, resolvedTheme, wakeLockActive, updatePreferences } = useDevicePreferences();
  const appVersion = getAppVersion();

  const handleToggleNotifications = (checked: boolean) => {
    updatePreferences({ notificationsEnabled: checked });
    if (checked && onRequestNotificationPermission) {
      onRequestNotificationPermission();
    }
  };

  return (
    <div className="space-y-4">
      {/* Apparence : Thème & Taille du texte */}
      <section
        aria-labelledby="settings-appearance-heading"
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-4 sm:p-5 space-y-4"
      >
        <h2
          id="settings-appearance-heading"
          className="text-sm font-bold text-slate-900 dark:text-slate-100"
        >
          Apparence & lisibilité
        </h2>

        {/* Thème clair / sombre / automatique */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
            Thème (actuellement {resolvedTheme === 'dark' ? 'sombre' : 'clair'})
          </span>
          <div
            role="radiogroup"
            aria-label="Choix du thème"
            className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800"
          >
            {THEME_OPTIONS.map((opt) => {
              const selected = preferences.theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => updatePreferences({ theme: opt.value })}
                  className={`min-h-[42px] px-2 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                    selected
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {opt.icon === 'light' && <Sun className="w-3.5 h-3.5 shrink-0" />}
                  {opt.icon === 'dark' && <Moon className="w-3.5 h-3.5 shrink-0" />}
                  {opt.icon === 'auto' && <Monitor className="w-3.5 h-3.5 shrink-0" />}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Taille du texte */}
        <div className="space-y-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400">
            <Type className="w-3.5 h-3.5" />
            Taille du texte
          </span>
          <div
            role="radiogroup"
            aria-label="Taille du texte"
            className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800"
          >
            {TEXT_SIZE_OPTIONS.map((opt) => {
              const selected = preferences.textSize === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => updatePreferences({ textSize: opt.value })}
                  className={`min-h-[42px] px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    selected
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Mode daltonien & affichage cases */}
        <div className="divide-y divide-slate-100 dark:divide-slate-800 pt-1">
          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Eye className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                Mode daltonien
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Affiche les initiales du joueur en fort contraste sur chaque case cochée.
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.colorblindMode}
              onChange={(e) => updatePreferences({ colorblindMode: e.target.checked })}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>

          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                Afficher le pseudo sur les cases
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Montre le nom du joueur en bas des cases validées.
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.showCellPseudo}
              onChange={(e) => updatePreferences({ showCellPseudo: e.target.checked })}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>

          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                Afficher l’heure sur les cases
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Masquer l’heure libère plus de place pour le texte sur petit écran (6×6).
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.showCellTime}
              onChange={(e) => updatePreferences({ showCellTime: e.target.checked })}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>
        </div>
      </section>

      {/* Retours sensoriels & écran allumé */}
      <section
        aria-labelledby="settings-alerts-heading"
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-4 sm:p-5 space-y-1"
      >
        <h2
          id="settings-alerts-heading"
          className="text-sm font-bold text-slate-900 dark:text-slate-100 pb-2"
        >
          Sons, vibrations & écran
        </h2>

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Volume2 className="w-4 h-4 text-slate-500 shrink-0" />
                Sons
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Fanfare Bingo, alerte « plus qu’une case » et validation adverse.
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.soundEnabled}
              onChange={(e) => updatePreferences({ soundEnabled: e.target.checked })}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>

          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Vibrate className="w-4 h-4 text-slate-500 shrink-0" />
                Vibrations
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Retour haptique lors des validations et des Bingo (appareils compatibles).
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.vibrationEnabled}
              onChange={(e) => updatePreferences({ vibrationEnabled: e.target.checked })}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>

          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Bell className="w-4 h-4 text-slate-500 shrink-0" />
                Notifications
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Alertes discrètes quand un autre joueur coche une case ou complète un Bingo.
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.notificationsEnabled}
              onChange={(e) => handleToggleNotifications(e.target.checked)}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>

          <label className="py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Smartphone className="w-4 h-4 text-slate-500 shrink-0" />
                Garder l’écran allumé
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Empêche la mise en veille pendant la partie
                {preferences.keepAwake
                  ? wakeLockActive
                    ? ' (verrouillage actif).'
                    : ' (non supporté par ce navigateur).'
                  : '.'}
              </span>
            </span>
            <input
              type="checkbox"
              checked={preferences.keepAwake}
              onChange={(e) => updatePreferences({ keepAwake: e.target.checked })}
              className="w-5 h-5 rounded accent-[#1D4ED8] shrink-0"
            />
          </label>
        </div>
      </section>

      {/* Mode TV & Installation PWA */}
      <section
        aria-labelledby="settings-app-heading"
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-4 sm:p-5 space-y-3.5"
      >
        <h2
          id="settings-app-heading"
          className="text-sm font-bold text-slate-900 dark:text-slate-100"
        >
          Application & affichage
        </h2>

        <div className="flex flex-wrap items-center gap-2.5">
          {roomCode && (
            <Link
              to={`/r/${roomCode}/tv`}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Tv className="w-4 h-4 text-[#1D4ED8]" />
              Ouvrir le mode TV (lecture seule)
            </Link>
          )}
          <PWAInstallButton showFallbackHint />
          <Link
            to="/confidentialite"
            className="min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            Confidentialité et règles
          </Link>
        </div>

        {/* Version de l'app & PROTOCOL_VERSION */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" />
            Bingo Live <strong className="font-mono text-slate-700 dark:text-slate-200">v{appVersion}</strong>
          </span>
          <span className="font-mono tabular-nums">
            PROTOCOL_VERSION = <strong className="text-slate-700 dark:text-slate-200">{PROTOCOL_VERSION}</strong>
          </span>
        </div>
      </section>

      {/* Quitter la salle & effacer mes données de cet appareil */}
      {onRequestLeaveAndErase && (
        <section
          aria-labelledby="settings-danger-heading"
          className="rounded-2xl bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-800/60 p-4 sm:p-5 space-y-3"
        >
          <div>
            <h2
              id="settings-danger-heading"
              className="text-sm font-bold text-red-900 dark:text-red-200 flex items-center gap-1.5"
            >
              <Trash2 className="w-4 h-4 shrink-0" />
              Quitter & effacer cet appareil
            </h2>
            <p className="mt-1 text-xs text-red-800/90 dark:text-red-200/80 leading-relaxed">
              Quitte la salle courante et supprime immédiatement votre identifiant, pseudo, couleur
              et préférences enregistrés localement sur cet appareil.
            </p>
          </div>
          <button
            type="button"
            onClick={onRequestLeaveAndErase}
            className="min-h-[44px] px-4 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            Quitter la salle et effacer mes données
          </button>
        </section>
      )}
    </div>
  );
}
