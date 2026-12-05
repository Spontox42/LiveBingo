import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, Sparkles, X } from 'lucide-react';
import type { GridProposal } from '../../shared/types.ts';
import { getServerUrl } from '../lib/urls.ts';

export type AiApplyMode = 'fill_empty' | 'append_pool' | 'replace_grid';

export interface AiRoomQuota {
  used: number;
  limit: number;
  remaining: number;
  resetInSeconds: number;
}

export interface AiProposalModalProps {
  open: boolean;
  roomCode: string;
  adminKey: string;
  defaultTheme?: string;
  emptyCellCount: number;
  existingTexts: string[];
  onClose: () => void;
  onAddProposals: (selected: GridProposal[], mode: AiApplyMode) => void;
}

const TONE_OPTIONS = [
  { value: 'drôle', label: 'Drôle et léger' },
  { value: 'familial', label: 'Familial et tout public' },
  { value: 'festif', label: 'Festif / soirée' },
  { value: 'sarcastique', label: 'Sarcastique / taquin' },
  { value: 'absurde', label: 'Absurde / décalé' },
  { value: 'bienveillant', label: 'Bienveillant / positif' },
  { value: 'professionnel', label: 'Bureau / télétravail' },
  { value: 'pop-culture', label: 'Pop culture / ciné / séries' },
] as const;

const COUNT_PRESETS = [5, 9, 12, 16, 25] as const;

function formatResetWait(seconds: number): string {
  if (seconds <= 0) return 'quelques instants';
  if (seconds >= 60) {
    const mins = Math.ceil(seconds / 60);
    return `${mins} min`;
  }
  return `${seconds} s`;
}

export function AiProposalModal({
  open,
  roomCode,
  adminKey,
  defaultTheme = '',
  emptyCellCount,
  existingTexts,
  onClose,
  onAddProposals,
}: AiProposalModalProps) {
  const [theme, setTheme] = useState(defaultTheme);
  const [tone, setTone] = useState<string>(TONE_OPTIONS[0].value);
  const [countStr, setCountStr] = useState<string>(() =>
    String(emptyCellCount > 0 ? Math.min(25, Math.max(5, emptyCellCount)) : 9)
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotaReached, setQuotaReached] = useState(false);
  const [quota, setQuota] = useState<AiRoomQuota | null>(null);
  const [proposals, setProposals] = useState<GridProposal[]>([]);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [applyMode, setApplyMode] = useState<AiApplyMode>(
    emptyCellCount > 0 ? 'fill_empty' : 'append_pool'
  );

  useEffect(() => {
    if (!open) return;

    setError(null);
    setApplyMode(emptyCellCount > 0 ? 'fill_empty' : 'append_pool');
    setTheme((prev) => (prev.trim().length > 0 ? prev : defaultTheme));
    setCountStr(String(emptyCellCount > 0 ? Math.min(25, Math.max(5, emptyCellCount)) : 9));

    const controller = new AbortController();
    const serverUrl = getServerUrl();
    fetch(`${serverUrl}/api/rooms/${encodeURIComponent(roomCode)}/suggest-cells/quota`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${adminKey}`,
      },
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          quota?: AiRoomQuota;
        } | null;
        if (data?.ok && data.quota) {
          setQuota(data.quota);
          if (data.quota.remaining <= 0) {
            setQuotaReached(true);
            setError(
              `Quota de propositions IA atteint pour cette salle (${data.quota.used}/${data.quota.limit} appels utilisés). Réessayez dans ${formatResetWait(data.quota.resetInSeconds)}.`
            );
          } else {
            setQuotaReached(false);
          }
        }
      })
      .catch(() => {
        // Ignoré si annulé ou hors-ligne ; l'erreur sera affichée à la soumission
      });

    return () => controller.abort();
  }, [open, roomCode, adminKey, defaultTheme, emptyCellCount]);

  if (!open) return null;

  const isQuotaExhausted = quotaReached || (quota !== null && quota.remaining <= 0);
  const selectedCount = selectedIndices.size;

  const handleGenerate = async () => {
    const cleanTheme = theme.trim();
    if (cleanTheme.length < 2) {
      setError('Indiquez un thème d’au moins 2 caractères (ex. « Soirée entre amis »).');
      return;
    }

    const parsedCount = Number(countStr.trim());
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 36) {
      setError('Choisissez un nombre de cases entier entre 1 et 36.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const serverUrl = getServerUrl();
      const response = await fetch(
        `${serverUrl}/api/rooms/${encodeURIComponent(roomCode)}/suggest-cells`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminKey}`,
          },
          body: JSON.stringify({
            theme: cleanTheme,
            tone,
            count: parsedCount,
            existingTexts,
          }),
        }
      );

      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        error?: string;
        proposals?: GridProposal[];
        quota?: AiRoomQuota;
      } | null;

      if (data?.quota) {
        setQuota(data.quota);
        setQuotaReached(data.quota.remaining <= 0);
      }

      if (!response.ok || !data?.ok || !Array.isArray(data.proposals)) {
        if (response.status === 429 || data?.code === 'AI_ROOM_QUOTA_EXCEEDED') {
          setQuotaReached(true);
        }
        setError(
          data?.error ??
            (response.status === 429
              ? 'Le quota de propositions IA est atteint pour cette salle. Patientez avant de réessayer.'
              : 'Impossible de générer des propositions pour le moment. Réessayez.')
        );
        return;
      }

      setProposals(data.proposals);
      setSelectedIndices(new Set(data.proposals.map((_, i) => i)));
    } catch {
      setError('Erreur réseau lors de l’appel au serveur. Vérifiez votre connexion et réessayez.');
    } finally {
      setLoading(false);
    }
  };

  const toggleIndex = (idx: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) {
        next.delete(idx);
      } else {
        next.add(idx);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    setSelectedIndices(new Set(proposals.map((_, i) => i)));
  };

  const handleSelectNone = () => {
    setSelectedIndices(new Set());
  };

  const handleConfirmAdd = () => {
    const chosen = proposals.filter((_, idx) => selectedIndices.has(idx));
    if (chosen.length === 0) return;
    onAddProposals(chosen, applyMode);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-proposal-modal-title"
      onClick={() => {
        if (!loading) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-white border border-slate-200 shadow-2xl flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* En-tête */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="ai-proposal-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2"
            >
              <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              Proposer des cases avec l’IA
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Générez des idées par thème et choisissez celles à ajouter à votre grille.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            aria-label="Fermer les propositions IA"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Corps scrollable */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {/* Indicateur de quota par salle */}
          {quota && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs ${
                isQuotaExhausted
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <span className="font-medium">
                {isQuotaExhausted
                  ? 'Quota de cette salle atteint'
                  : 'Appels IA disponibles pour cette salle'}
              </span>
              <span className="font-mono tabular-nums font-bold">
                {quota.remaining}/{quota.limit} restants
              </span>
            </div>
          )}

          {/* Formulaire Thème / Ton / Nombre */}
          <div className="space-y-3.5">
            <div>
              <label htmlFor="ai-theme-input" className="block text-xs font-semibold text-slate-800">
                Thème
              </label>
              <input
                id="ai-theme-input"
                type="text"
                value={theme}
                onChange={(e) => {
                  setTheme(e.target.value);
                  if (error && !isQuotaExhausted) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!loading && !isQuotaExhausted) void handleGenerate();
                  }
                }}
                maxLength={120}
                disabled={loading}
                placeholder="Ex. Soirée entre amis, mariage, réunion visio, road trip…"
                className="mt-1 w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] disabled:opacity-60"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="ai-tone-select" className="block text-xs font-semibold text-slate-800">
                  Ton
                </label>
                <select
                  id="ai-tone-select"
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  disabled={loading}
                  className="mt-1 w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] disabled:opacity-60"
                >
                  {TONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="ai-count-input" className="block text-xs font-semibold text-slate-800">
                  Nombre de propositions (1 à 36)
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <input
                    id="ai-count-input"
                    type="number"
                    min={1}
                    max={36}
                    value={countStr}
                    onChange={(e) => setCountStr(e.target.value)}
                    disabled={loading}
                    className="w-20 min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] disabled:opacity-60"
                  />
                  <div className="flex flex-wrap gap-1 flex-1">
                    {COUNT_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={loading}
                        onClick={() => setCountStr(String(preset))}
                        className={`min-h-[36px] px-2 rounded-lg border text-xs font-mono tabular-nums font-semibold transition-colors ${
                          Number(countStr) === preset
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={loading || isQuotaExhausted || theme.trim().length < 2}
                onClick={() => void handleGenerate()}
                className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-45"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Génération en cours…
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    {proposals.length > 0 ? 'Générer d’autres propositions' : 'Générer des propositions'}
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Message d'erreur ou de quota atteint */}
          {error && (
            <div
              role="alert"
              className={`rounded-xl border px-3.5 py-3 flex items-start gap-2.5 text-xs sm:text-sm ${
                isQuotaExhausted
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <p className="font-medium leading-relaxed">{error}</p>
            </div>
          )}

          {/* Liste des propositions sélectionnables */}
          {proposals.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-900">
                  Choisissez les cases à ajouter ({selectedCount}/{proposals.length})
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Tout cocher
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectNone}
                    className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Tout décocher
                  </button>
                </div>
              </div>

              <ul className="space-y-1.5 max-h-[250px] overflow-y-auto pr-1">
                {proposals.map((item, idx) => {
                  const checked = selectedIndices.has(idx);
                  return (
                    <li key={`${idx}-${item.text}`}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => toggleIndex(idx)}
                        className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                          checked
                            ? 'bg-blue-50/70 border-[#1D4ED8]/50 text-slate-900'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                            checked
                              ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                              : 'bg-white border-slate-300'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5" />}
                        </span>
                        {item.emoji && (
                          <span className="text-base shrink-0" aria-hidden="true">
                            {item.emoji}
                          </span>
                        )}
                        <span className="text-sm font-medium leading-snug break-words flex-1">
                          {item.text}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              {/* Choix de destination */}
              <fieldset className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
                <legend className="text-xs font-bold text-slate-800 px-1">
                  Où ajouter la sélection ?
                </legend>
                <div className="space-y-1.5 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-800">
                    <input
                      type="radio"
                      name="aiApplyMode"
                      value="fill_empty"
                      checked={applyMode === 'fill_empty'}
                      onChange={() => setApplyMode('fill_empty')}
                      className="accent-[#1D4ED8]"
                    />
                    <span>
                      Compléter les cases vides ({emptyCellCount} disponibles) et placer le surplus
                      en réserve
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-slate-800">
                    <input
                      type="radio"
                      name="aiApplyMode"
                      value="append_pool"
                      checked={applyMode === 'append_pool'}
                      onChange={() => setApplyMode('append_pool')}
                      className="accent-[#1D4ED8]"
                    />
                    <span>Ajouter uniquement à la réserve de propositions</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-slate-800">
                    <input
                      type="radio"
                      name="aiApplyMode"
                      value="replace_grid"
                      checked={applyMode === 'replace_grid'}
                      onChange={() => setApplyMode('replace_grid')}
                      className="accent-[#1D4ED8]"
                    />
                    <span>Remplacer les cases de la grille (le surplus va en réserve)</span>
                  </label>
                </div>
              </fieldset>
            </div>
          )}
        </div>

        {/* Pied de modale */}
        <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Fermer
          </button>
          {proposals.length > 0 && (
            <button
              type="button"
              disabled={selectedCount === 0}
              onClick={handleConfirmAdd}
              className="min-h-[44px] px-5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors disabled:opacity-40"
            >
              Ajouter la sélection ({selectedCount})
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
