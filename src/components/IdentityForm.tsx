import { useState, type FormEvent } from 'react';
import { Check, Lock } from 'lucide-react';
import {
  CURATED_PLAYER_COLORS,
  isValidHexColor,
  PSEUDO_MAX_LENGTH,
  PSEUDO_MIN_LENGTH,
  ROOM_PASSWORD_MAX_LENGTH,
  sanitizePseudo,
} from '../../shared/protocol.ts';
import { getContrastTextColor } from '../lib/colorContrast.ts';

export interface IdentityFormProps {
  initialPseudo?: string;
  initialColor?: string;
  submitLabel: string;
  busy?: boolean;
  error?: string | null;
  takenPseudos?: string[];
  requirePassword?: boolean;
  onSubmit: (pseudo: string, color: string, password?: string) => void;
  onCancel?: () => void;
}

export function IdentityForm({
  initialPseudo = '',
  initialColor = CURATED_PLAYER_COLORS[8].hex,
  submitLabel,
  busy = false,
  error = null,
  takenPseudos = [],
  requirePassword = false,
  onSubmit,
  onCancel,
}: IdentityFormProps) {
  const [pseudo, setPseudo] = useState(initialPseudo);
  const [color, setColor] = useState(
    isValidHexColor(initialColor) ? initialColor.toUpperCase() : CURATED_PLAYER_COLORS[8].hex
  );
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const cleanedPseudo = sanitizePseudo(pseudo);
  const contrastText = getContrastTextColor(color);
  const takenLower = new Set(takenPseudos.map((p) => p.toLowerCase()));
  const isDuplicate =
    cleanedPseudo.length >= PSEUDO_MIN_LENGTH && takenLower.has(cleanedPseudo.toLowerCase());

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (cleanedPseudo.length < PSEUDO_MIN_LENGTH || cleanedPseudo.length > PSEUDO_MAX_LENGTH) {
      setLocalError(
        `Votre pseudo doit contenir entre ${PSEUDO_MIN_LENGTH} et ${PSEUDO_MAX_LENGTH} caractères.`
      );
      return;
    }
    if (isDuplicate) {
      setLocalError(`Le pseudo « ${cleanedPseudo} » est déjà pris dans cette salle.`);
      return;
    }
    if (!isValidHexColor(color)) {
      setLocalError('Choisissez une couleur valide.');
      return;
    }
    if (requirePassword && password.trim().length === 0) {
      setLocalError('Entrez le mot de passe de la salle.');
      return;
    }
    setLocalError(null);
    onSubmit(cleanedPseudo, color.toUpperCase(), requirePassword ? password.trim() : undefined);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="player-pseudo-input" className="text-sm font-semibold text-slate-900">
            Votre pseudo
          </label>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {cleanedPseudo.length}/{PSEUDO_MAX_LENGTH}
          </span>
        </div>
        <input
          id="player-pseudo-input"
          type="text"
          value={pseudo}
          onChange={(e) => {
            setPseudo(e.target.value);
            if (localError) setLocalError(null);
          }}
          maxLength={PSEUDO_MAX_LENGTH}
          autoComplete="nickname"
          placeholder="Ex. Camille"
          required
          className="mt-1.5 w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
        />
        {isDuplicate && (
          <p className="mt-1.5 text-xs font-medium text-red-600">
            Ce pseudo est déjà utilisé par un autre joueur de la salle.
          </p>
        )}
      </div>

      {requirePassword && (
        <div>
          <label
            htmlFor="room-join-password"
            className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"
          >
            <Lock className="w-4 h-4 text-slate-500" />
            Mot de passe de la salle
          </label>
          <input
            id="room-join-password"
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (localError) setLocalError(null);
            }}
            maxLength={ROOM_PASSWORD_MAX_LENGTH}
            autoComplete="current-password"
            placeholder="Mot de passe communiqué par l’organisateur"
            required
            className="mt-1.5 w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
          />
        </div>
      )}

      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-900">Votre couleur</span>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer min-h-[36px]">
            <span>Choix libre</span>
            <input
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value.toUpperCase())}
              aria-label="Choisir une couleur libre"
              className="w-8 h-8 rounded-lg border border-slate-300 cursor-pointer bg-white p-0.5"
            />
          </label>
        </div>

        <div
          className="mt-2 grid grid-cols-6 gap-2"
          role="radiogroup"
          aria-label="Palette de 12 couleurs"
        >
          {CURATED_PLAYER_COLORS.map((swatch) => {
            const selected = color.toUpperCase() === swatch.hex.toUpperCase();
            const checkColor = getContrastTextColor(swatch.hex);
            return (
              <button
                key={swatch.hex}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={swatch.name}
                title={swatch.name}
                onClick={() => setColor(swatch.hex)}
                style={{ backgroundColor: swatch.hex }}
                className={`min-h-[44px] w-full rounded-xl flex items-center justify-center transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${
                  selected ? 'ring-2 ring-offset-2 ring-slate-900 scale-[1.03]' : 'hover:scale-[1.03]'
                }`}
              >
                {selected && <Check className="w-5 h-5 stroke-[2.75]" style={{ color: checkColor }} />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Aperçu temps réel d'une case validée */}
      <div className="flex items-center gap-4 pt-1">
        <div
          style={{ backgroundColor: color, color: contrastText }}
          className="w-24 h-24 shrink-0 rounded-xl p-2 flex flex-col justify-between shadow-sm border border-black/10"
        >
          <span className="text-[11px] font-semibold leading-tight line-clamp-3">
            Aperçu d’une case cochée
          </span>
          <div className="flex items-center justify-between gap-1 text-[10px] opacity-90 pt-1">
            <span className="font-semibold truncate">{cleanedPseudo || 'Votre pseudo'}</span>
            <span className="font-mono tabular-nums shrink-0">14:32</span>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-slate-600">
          Le texte s’adapte automatiquement en noir ou blanc pour rester lisible sur votre couleur.
          Vous pourrez changer de pseudo ou de couleur à tout moment.
        </p>
      </div>

      {(localError || error) && (
        <p className="text-sm font-medium text-red-600" role="alert">
          {localError || error}
        </p>
      )}

      <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-1">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[46px] px-4 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Annuler
          </button>
        )}
        <button
          type="submit"
          disabled={
            busy ||
            isDuplicate ||
            cleanedPseudo.length < PSEUDO_MIN_LENGTH ||
            (requirePassword && password.trim().length === 0)
          }
          className="min-h-[46px] px-5 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors disabled:opacity-50 w-full sm:w-auto"
        >
          {busy ? 'Enregistrement…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
