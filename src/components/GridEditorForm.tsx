import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ClipboardPaste,
  Dices,
  Download,
  Lock,
  Shuffle,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react';
import {
  buildGridFromProposals,
  createExportedGridJson,
  DEFAULT_FREE_CENTER_EMOJI,
  DEFAULT_FREE_CENTER_TEXT,
  parseExportedGridJson,
  parseListTextToProposals,
  QUICK_EMOJIS,
  resizeCellsPreservingContent,
} from '../../shared/gridUtils.ts';
import {
  CELL_EMOJI_MAX_LENGTH,
  CELL_TEXT_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  getCenterCellIndex,
  MAX_MAX_PLAYERS,
  MAX_POOL_ITEMS,
  MIN_MAX_PLAYERS,
  ROOM_PASSWORD_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  VALID_GRID_SIZES,
} from '../../shared/protocol.ts';
import type { GridProposal, GridSize } from '../../shared/types.ts';
import { AiProposalModal, type AiApplyMode } from './AiProposalModal.tsx';

export const SAMPLE_GRID_TITLE = 'Bingo de la soirée';
export const SAMPLE_GRID_DESCRIPTION =
  'Cochez chaque moment dès qu’il se produit autour de vous.';
export const SAMPLE_GRID_PROPOSALS: GridProposal[] = [
  { emoji: '💬', text: 'Quelqu’un dit « on verra bien »' },
  { emoji: '🍻', text: 'Un verre renversé' },
  { emoji: '🎵', text: 'Débat sur la musique' },
  { emoji: '📱', text: 'Téléphone à 1% de batterie' },
  { emoji: '😂', text: 'Fous rires incontrôlables' },
  { emoji: '👀', text: 'Quelqu’un cherche ses clés' },
  { emoji: '🎬', text: 'Photo de groupe floue' },
  { emoji: '⚡', text: '« J’arrive dans 5 minutes »' },
  { emoji: '🎵', text: 'Chanson chantée faux' },
  { emoji: '🍕', text: 'Débat fromage ou dessert' },
  { emoji: '⏰', text: 'Un retard de plus de 20 min' },
  { emoji: '💬', text: 'Anecdote déjà racontée 3 fois' },
  { emoji: '🔥', text: 'Quelqu’un parle du travail' },
  { emoji: '👀', text: 'Un voisin mentionné' },
  { emoji: '⚡', text: 'Changement de programme soudain' },
  { emoji: '🍕', text: '« C’est qui qui a ramené ça ? »' },
  { emoji: '🎉', text: 'Toast improvisé' },
  { emoji: '💬', text: 'Silence gênant de 3 secondes' },
  { emoji: '🎯', text: 'Quelqu’un propose un jeu' },
  { emoji: '😂', text: 'Erreur de prénom' },
  { emoji: '📱', text: 'Demande du code Wi-Fi' },
  { emoji: '🎉', text: '« On se refait ça vite ! »' },
  { emoji: '🔥', text: 'Danse improvisée' },
  { emoji: '🏆', text: 'Dernier parti de la soirée' },
  { emoji: '☕', text: 'Quelqu’un propose un café tardif' },
  { emoji: '💡', text: 'Idée de voyage jamais réalisée' },
  { emoji: '🎬', text: 'Citation de film culte' },
  { emoji: '📱', text: 'Quelqu’un montre une vidéo drôle' },
  { emoji: '🍕', text: 'Commande de nourriture de minuit' },
  { emoji: '🎵', text: 'Tout le monde chante le refrain' },
];

export interface GridEditorSubmitValues {
  title: string;
  description: string;
  size: GridSize;
  freeCenter: boolean;
  cells: GridProposal[];
  pool: GridProposal[];
  maxPlayers: number | null;
  password: string | null;
}

export interface GridEditorFormProps {
  mode: 'create' | 'edit';
  initialTitle?: string;
  initialDescription?: string;
  initialSize?: GridSize;
  initialFreeCenter?: boolean;
  initialCells?: GridProposal[];
  initialPool?: GridProposal[];
  initialMaxPlayers?: number | null;
  /** En mode édition, indique quels indices ont déjà des validations dans la manche courante */
  claimedCellIndices?: Set<number>;
  /** En mode édition, taille actuelle sur le serveur pour prévenir d'une nouvelle manche */
  currentServerSize?: GridSize;
  /** En mode édition admin, code de la salle et clé admin pour l'assistant Gemini */
  roomCode?: string;
  adminKey?: string;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  submitLabel: string;
  footerHint?: string;
  onSubmit: (values: GridEditorSubmitValues) => void;
}

function makeEmptyCells(size: GridSize, freeCenter: boolean): GridProposal[] {
  const centerIdx = freeCenter && size % 2 === 1 ? getCenterCellIndex(size) : null;
  return Array.from({ length: size * size }, (_, idx) =>
    centerIdx !== null && idx === centerIdx
      ? { text: DEFAULT_FREE_CENTER_TEXT, emoji: DEFAULT_FREE_CENTER_EMOJI }
      : { text: '', emoji: '' }
  );
}

export function GridEditorForm({
  mode,
  initialTitle = '',
  initialDescription = '',
  initialSize = 5,
  initialFreeCenter = false,
  initialCells,
  initialPool = [],
  initialMaxPlayers = null,
  claimedCellIndices,
  currentServerSize,
  roomCode,
  adminKey,
  busy = false,
  disabled = false,
  error = null,
  submitLabel,
  footerHint,
  onSubmit,
}: GridEditorFormProps) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [size, setSize] = useState<GridSize>(initialSize);
  const [freeCenter, setFreeCenter] = useState<boolean>(
    initialSize % 2 === 1 ? initialFreeCenter : false
  );
  const [cells, setCells] = useState<GridProposal[]>(() => {
    if (initialCells && initialCells.length === initialSize * initialSize) {
      return initialCells.map((c) => ({ text: c.text, emoji: c.emoji ?? '' }));
    }
    return makeEmptyCells(initialSize, initialFreeCenter);
  });
  const [pool, setPool] = useState<GridProposal[]>(() =>
    initialPool.map((p) => ({ text: p.text, emoji: p.emoji ?? '' }))
  );

  // Options d'accès (affichées en mode création)
  const [maxPlayersInput, setMaxPlayersInput] = useState<string>(
    initialMaxPlayers !== null ? String(initialMaxPlayers) : ''
  );
  const [passwordInput, setPasswordInput] = useState<string>('');

  const [listPanelOpen, setListPanelOpen] = useState(false);
  const [listText, setListText] = useState('');
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [emojiPickerIndex, setEmojiPickerIndex] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [infoNote, setInfoNote] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isOddSize = size % 2 === 1;
  const centerIdx = freeCenter && isOddSize ? getCenterCellIndex(size) : null;
  const totalCells = size * size;
  const neededNonCenter = totalCells - (centerIdx !== null ? 1 : 0);
  const filledCount = cells.filter((c) => c.text.trim().length > 0).length;
  const emptyNonCenterCount = cells.filter(
    (c, idx) => idx !== centerIdx && c.text.trim().length === 0
  ).length;
  const canUseAiProposals = mode === 'edit' && Boolean(roomCode) && Boolean(adminKey);

  const handleSizeChange = (nextSize: GridSize) => {
    if (nextSize === size) return;
    const nextFreeCenter = nextSize % 2 === 1 ? freeCenter : false;
    const resized = resizeCellsPreservingContent(cells, size, freeCenter, nextSize, nextFreeCenter);
    setSize(nextSize);
    setFreeCenter(nextFreeCenter);
    setCells(resized);
    setLocalError(null);
    setInfoNote(null);
  };

  const handleToggleFreeCenter = (enabled: boolean) => {
    if (!isOddSize) return;
    const nextCells = resizeCellsPreservingContent(cells, size, freeCenter, size, enabled);
    setFreeCenter(enabled);
    setCells(nextCells);
    setLocalError(null);
  };

  const handleCellTextChange = (index: number, value: string) => {
    setCells((prev) => prev.map((item, i) => (i === index ? { ...item, text: value } : item)));
    if (localError) setLocalError(null);
  };

  const handleCellEmojiChange = (index: number, value: string) => {
    setCells((prev) =>
      prev.map((item, i) =>
        i === index ? { ...item, emoji: value.slice(0, CELL_EMOJI_MAX_LENGTH) } : item
      )
    );
  };

  const handleFillSample = () => {
    setTitle(SAMPLE_GRID_TITLE);
    setDescription(SAMPLE_GRID_DESCRIPTION);
    setPool([...SAMPLE_GRID_PROPOSALS]);
    const built = buildGridFromProposals(size, freeCenter, SAMPLE_GRID_PROPOSALS, {
      shuffle: false,
    });
    setCells(built);
    setLocalError(null);
    setInfoNote(
      `Exemple chargé avec une réserve de ${SAMPLE_GRID_PROPOSALS.length} propositions (tirage aléatoire disponible).`
    );
  };

  const handleOpenListImport = () => {
    const existingList =
      pool.length > 0
        ? pool
        : cells.filter((c, idx) => idx !== centerIdx && c.text.trim().length > 0);
    setListText(
      existingList.map((p) => (p.emoji ? `${p.emoji} ${p.text}` : p.text)).join('\n')
    );
    setListPanelOpen((v) => !v);
  };

  const handleApplyList = (drawRandomly: boolean) => {
    const parsed = parseListTextToProposals(listText);
    if (parsed.length === 0) {
      setLocalError('Ajoutez au moins une ligne pour importer la liste.');
      return;
    }
    setPool(parsed);
    const centerCell =
      centerIdx !== null && cells[centerIdx]
        ? cells[centerIdx]
        : { text: DEFAULT_FREE_CENTER_TEXT, emoji: DEFAULT_FREE_CENTER_EMOJI };

    const built = buildGridFromProposals(size, freeCenter, parsed, {
      freeCenterCell: centerCell,
      shuffle: drawRandomly,
    });
    setCells(built);
    setListPanelOpen(false);
    setLocalError(null);
    setInfoNote(
      parsed.length > neededNonCenter
        ? `${parsed.length} propositions enregistrées dans la réserve (${neededNonCenter} tirées pour la grille ${size}×${size}).`
        : `${parsed.length} propositions importées dans la grille.`
    );
  };

  const handleLocalShuffle = () => {
    const centerCell =
      centerIdx !== null && cells[centerIdx]
        ? cells[centerIdx]
        : { text: DEFAULT_FREE_CENTER_TEXT, emoji: DEFAULT_FREE_CENTER_EMOJI };

    const source =
      pool.length >= neededNonCenter
        ? pool
        : cells.filter((_, idx) => idx !== centerIdx);

    const built = buildGridFromProposals(size, freeCenter, source, {
      freeCenterCell: centerCell,
      shuffle: true,
    });
    setCells(built);
    setInfoNote(
      pool.length > neededNonCenter
        ? `Nouveau tirage aléatoire depuis la réserve (${pool.length} propositions).`
        : 'Cases mélangées aléatoirement.'
    );
  };

  const handleExportJson = () => {
    const payload = createExportedGridJson({
      title: title || 'grille-bingo-live',
      description,
      size,
      freeCenter,
      cells,
      pool,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const slug = (title.trim() || 'bingo-live')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${slug || 'bingo-live'}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setInfoNote('Grille exportée au format JSON.');
  };

  const handleImportJsonFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseExportedGridJson(text);
      if (!parsed.ok) {
        setLocalError(parsed.error);
        return;
      }
      setTitle(parsed.data.title);
      setDescription(parsed.data.description);
      setSize(parsed.data.size);
      setFreeCenter(parsed.data.freeCenter);
      setCells(parsed.data.cells);
      setPool(parsed.data.pool);
      setLocalError(null);
      setInfoNote(`Grille « ${parsed.data.title} » (${parsed.data.size}×${parsed.data.size}) importée.`);
    } catch {
      setLocalError('Impossible de lire ce fichier JSON.');
    }
  };

  const mergeUniqueIntoPool = (basePool: GridProposal[], additions: GridProposal[]): GridProposal[] => {
    const seen = new Set(basePool.map((p) => p.text.trim().toLowerCase()));
    const merged = [...basePool];
    for (const item of additions) {
      const cleanText = item.text.trim().slice(0, CELL_TEXT_MAX_LENGTH);
      if (!cleanText) continue;
      const key = cleanText.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({
        text: cleanText,
        emoji: (item.emoji ?? '').trim().slice(0, CELL_EMOJI_MAX_LENGTH),
      });
      if (merged.length >= MAX_POOL_ITEMS) break;
    }
    return merged;
  };

  const handleApplyAiProposals = (selected: GridProposal[], applyMode: AiApplyMode) => {
    if (selected.length === 0) return;

    const sanitized = selected.map((item) => ({
      text: item.text.trim().slice(0, CELL_TEXT_MAX_LENGTH),
      emoji: (item.emoji ?? '').trim().slice(0, CELL_EMOJI_MAX_LENGTH),
    }));

    if (applyMode === 'append_pool') {
      const nextPool = mergeUniqueIntoPool(pool, sanitized);
      const addedPool = nextPool.length - pool.length;
      setPool(nextPool);
      setLocalError(null);
      setInfoNote(
        addedPool > 0
          ? `${addedPool} ${addedPool > 1 ? 'propositions ajoutées' : 'proposition ajoutée'} à la réserve.`
          : 'Toutes les propositions sélectionnées étaient déjà dans la réserve.'
      );
      return;
    }

    if (applyMode === 'replace_grid') {
      let cursor = 0;
      const nextCells = cells.map((cell, idx) => {
        if (idx === centerIdx) return cell;
        if (cursor < sanitized.length) {
          const picked = sanitized[cursor];
          cursor += 1;
          return picked;
        }
        return cell;
      });
      const overflow = sanitized.slice(cursor);
      const nextPool = mergeUniqueIntoPool(pool, sanitized);
      setCells(nextCells);
      setPool(nextPool);
      setLocalError(null);
      setInfoNote(
        overflow.length > 0
          ? `${cursor} cases remplacées dans la grille et ${overflow.length} placées en réserve.`
          : `${cursor} ${cursor > 1 ? 'cases remplacées' : 'case remplacée'} dans la grille.`
      );
      return;
    }

    // Mode par défaut : compléter les cases vides puis placer le surplus en réserve
    let cursor = 0;
    const nextCells = cells.map((cell, idx) => {
      if (idx === centerIdx || cell.text.trim().length > 0) return cell;
      if (cursor < sanitized.length) {
        const picked = sanitized[cursor];
        cursor += 1;
        return picked;
      }
      return cell;
    });
    const overflow = sanitized.slice(cursor);
    const nextPool = overflow.length > 0 ? mergeUniqueIntoPool(pool, overflow) : pool;
    setCells(nextCells);
    if (overflow.length > 0) {
      setPool(nextPool);
    }
    setLocalError(null);
    if (cursor > 0 && overflow.length > 0) {
      setInfoNote(
        `${cursor} ${cursor > 1 ? 'cases complétées' : 'case complétée'} dans la grille et ${overflow.length} ajoutées à la réserve.`
      );
    } else if (cursor > 0) {
      setInfoNote(
        `${cursor} ${cursor > 1 ? 'cases complétées' : 'case complétée'} dans la grille.`
      );
    } else {
      setInfoNote(
        `Aucune case vide : ${overflow.length} ${overflow.length > 1 ? 'propositions ajoutées' : 'proposition ajoutée'} à la réserve.`
      );
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (cleanTitle.length < 1) {
      setLocalError('Donnez un titre à votre grille.');
      return;
    }

    const emptyIdx = cells.findIndex((c) => c.text.trim().length === 0);
    if (emptyIdx !== -1) {
      setLocalError(`Remplissez toutes les ${totalCells} cases (la case #${emptyIdx + 1} est vide).`);
      return;
    }

    let maxPlayers: number | null = null;
    if (mode === 'create' && maxPlayersInput.trim() !== '') {
      const n = Number(maxPlayersInput.trim());
      if (!Number.isInteger(n) || n < MIN_MAX_PLAYERS || n > MAX_MAX_PLAYERS) {
        setLocalError(
          `Le nombre maximal de joueurs doit être entre ${MIN_MAX_PLAYERS} et ${MAX_MAX_PLAYERS}.`
        );
        return;
      }
      maxPlayers = n;
    }

    const password =
      mode === 'create' && passwordInput.trim().length > 0 ? passwordInput.trim() : null;

    setLocalError(null);
    onSubmit({
      title: cleanTitle,
      description: description.trim(),
      size,
      freeCenter: isOddSize ? freeCenter : false,
      cells: cells.map((c) => ({
        text: c.text.trim().slice(0, CELL_TEXT_MAX_LENGTH),
        emoji: c.emoji.trim().slice(0, CELL_EMOJI_MAX_LENGTH),
      })),
      pool: pool.map((p) => ({
        text: p.text.trim().slice(0, CELL_TEXT_MAX_LENGTH),
        emoji: p.emoji.trim().slice(0, CELL_EMOJI_MAX_LENGTH),
      })),
      maxPlayers,
      password,
    });
  };

  const willStartNewRound = mode === 'edit' && currentServerSize !== undefined && size !== currentServerSize;

  return (
    <>
    <form onSubmit={handleSubmit} className="space-y-5">
      {/* Titre & Description */}
      <div className="space-y-3.5">
        <div>
          <label htmlFor={`${mode}-grid-title`} className="block text-sm font-semibold text-slate-900">
            Titre de la grille
          </label>
          <input
            id={`${mode}-grid-title`}
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (localError) setLocalError(null);
            }}
            maxLength={TITLE_MAX_LENGTH}
            placeholder="Ex. Bingo de la soirée du vendredi"
            required
            className="mt-1.5 w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm sm:text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
          />
        </div>

        <div>
          <div className="flex items-baseline justify-between">
            <label
              htmlFor={`${mode}-grid-desc`}
              className="block text-sm font-semibold text-slate-900"
            >
              Description <span className="font-normal text-slate-500">(facultative)</span>
            </label>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {description.length}/{DESCRIPTION_MAX_LENGTH}
            </span>
          </div>
          <textarea
            id={`${mode}-grid-desc`}
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={DESCRIPTION_MAX_LENGTH}
            placeholder="Règles rapides, thème de la soirée ou contexte…"
            className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
          />
        </div>
      </div>

      {/* Taille 3x3 à 6x6 + Case centrale libre */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start pt-1">
        <div className="space-y-1.5">
          <span className="block text-sm font-semibold text-slate-900">Taille de la grille</span>
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
            {VALID_GRID_SIZES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => handleSizeChange(s)}
                className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold font-mono tabular-nums transition-colors whitespace-nowrap ${
                  size === s
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s}×{s}
              </button>
            ))}
          </div>
          {willStartNewRound && (
            <p className="text-xs font-medium text-amber-800">
              Changer la taille en cours de partie démarrera une nouvelle manche.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="block text-sm font-semibold text-slate-900">Case centrale</span>
          <label
            className={`min-h-[44px] px-3 rounded-xl border flex items-center gap-2.5 text-sm select-none ${
              isOddSize
                ? 'border-slate-200 bg-white text-slate-800 cursor-pointer'
                : 'border-slate-100 bg-slate-50 text-slate-400 cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              checked={isOddSize && freeCenter}
              disabled={!isOddSize}
              onChange={(e) => handleToggleFreeCenter(e.target.checked)}
              className="w-4 h-4 accent-[#1D4ED8] rounded"
            />
            <span>
              Case centrale libre {isOddSize ? '(⭐)' : '(tailles 3×3 et 5×5 uniquement)'}
            </span>
          </label>
        </div>
      </div>

      {/* Options salle (mode création uniquement) */}
      {mode === 'create' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div>
            <label
              htmlFor="create-max-players"
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
            >
              <Users className="w-3.5 h-3.5 text-slate-400" />
              Nombre max de joueurs <span className="font-normal text-slate-500">(facultatif)</span>
            </label>
            <input
              id="create-max-players"
              type="number"
              min={MIN_MAX_PLAYERS}
              max={MAX_MAX_PLAYERS}
              value={maxPlayersInput}
              onChange={(e) => setMaxPlayersInput(e.target.value)}
              placeholder="Illimité"
              className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-mono tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
          </div>
          <div>
            <label
              htmlFor="create-room-password"
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
            >
              <Lock className="w-3.5 h-3.5 text-slate-400" />
              Mot de passe de salle <span className="font-normal text-slate-500">(facultatif)</span>
            </label>
            <input
              id="create-room-password"
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              maxLength={ROOM_PASSWORD_MAX_LENGTH}
              autoComplete="new-password"
              placeholder="Aucun mot de passe"
              className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
          </div>
        </div>
      )}

      {/* Barre d'outils : Exemple, Import liste / Réserve, Mélanger, Import/Export JSON */}
      <div className="space-y-2.5 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-slate-900">
            Cases ({filledCount}/{totalCells})
            {pool.length > 0 && (
              <span className="ml-2 text-xs font-normal text-slate-500">
                · Réserve : {pool.length} propositions
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {canUseAiProposals && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setAiModalOpen(true)}
                className="min-h-[38px] px-3 rounded-lg border border-blue-200 bg-blue-50 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Proposer des cases
              </button>
            )}
            {mode === 'create' && (
              <button
                type="button"
                onClick={handleFillSample}
                className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Exemple
              </button>
            )}
            <button
              type="button"
              onClick={handleOpenListImport}
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              Import liste / Réserve
            </button>
            <button
              type="button"
              onClick={handleLocalShuffle}
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {pool.length > neededNonCenter ? (
                <Dices className="w-3.5 h-3.5" />
              ) : (
                <Shuffle className="w-3.5 h-3.5" />
              )}
              {pool.length > neededNonCenter ? 'Tirage aléatoire' : 'Mélanger'}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Importer JSON
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Exporter JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleImportJsonFile(e)}
              className="hidden"
            />
          </div>
        </div>

        {/* Panneau Import en liste + Réserve */}
        {listPanelOpen && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <label
                htmlFor={`${mode}-list-textarea`}
                className="text-xs font-semibold text-slate-800"
              >
                Import en liste (une ligne = une case, emoji en début de ligne optionnel)
              </label>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {parseListTextToProposals(listText).length} lignes
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Vous pouvez saisir plus de {neededNonCenter} propositions : elles seront conservées en
              réserve pour les tirages aléatoires et les mélanges.
            </p>
            <textarea
              id={`${mode}-list-textarea`}
              rows={6}
              value={listText}
              onChange={(e) => setListText(e.target.value)}
              placeholder={'🎵 Chanson chantée faux\n🍕 Débat fromage ou dessert\nUn verre renversé'}
              className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setListPanelOpen(false)}
                className="min-h-[38px] px-3 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200/60"
              >
                Fermer
              </button>
              <button
                type="button"
                onClick={() => handleApplyList(false)}
                className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100"
              >
                Remplir dans l’ordre
              </button>
              <button
                type="button"
                onClick={() => handleApplyList(true)}
                className="min-h-[38px] px-3.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
              >
                <Dices className="w-3.5 h-3.5" />
                Tirer au sort ({neededNonCenter})
              </button>
            </div>
          </div>
        )}

        {infoNote && <p className="text-xs font-medium text-emerald-700">{infoNote}</p>}

        {/* Liste des cases éditables avec emoji */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[380px] overflow-y-auto pr-1">
          {cells.map((cell, idx) => {
            const isCenter = centerIdx !== null && idx === centerIdx;
            const isClaimed = Boolean(claimedCellIndices?.has(idx));
            return (
              <div key={idx} className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <span className="w-5 text-right font-mono text-[11px] tabular-nums text-slate-400 shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEmojiPickerIndex((cur) => (cur === idx ? null : idx))
                    }
                    title="Choisir un emoji"
                    aria-label={`Emoji de la case ${idx + 1}`}
                    className="w-10 min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-base flex items-center justify-center shrink-0"
                  >
                    {cell.emoji || '＋'}
                  </button>
                  <input
                    type="text"
                    value={cell.text}
                    onChange={(e) => handleCellTextChange(idx, e.target.value)}
                    maxLength={CELL_TEXT_MAX_LENGTH}
                    placeholder={isCenter ? DEFAULT_FREE_CENTER_TEXT : `Case ${idx + 1}`}
                    aria-label={`Texte de la case ${idx + 1}`}
                    className={`w-full min-h-[40px] px-2.5 rounded-lg border text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] ${
                      isCenter
                        ? 'border-amber-300 bg-amber-50/40'
                        : isClaimed
                          ? 'border-blue-300 bg-blue-50/30'
                          : 'border-slate-200 bg-white'
                    }`}
                  />
                </div>

                {emojiPickerIndex === idx && (
                  <div className="ml-6 p-2 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={cell.emoji}
                        onChange={(e) => handleCellEmojiChange(idx, e.target.value)}
                        maxLength={CELL_EMOJI_MAX_LENGTH}
                        placeholder="Emoji libre"
                        className="w-24 min-h-[34px] px-2 rounded-md border border-slate-300 bg-white text-sm"
                      />
                      {cell.emoji && (
                        <button
                          type="button"
                          onClick={() => handleCellEmojiChange(idx, '')}
                          className="min-h-[34px] px-2 text-xs font-medium text-slate-600 hover:text-red-600"
                        >
                          Effacer
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEmojiPickerIndex(null)}
                        className="ml-auto min-h-[34px] px-2 text-xs font-semibold text-slate-700"
                      >
                        OK
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {QUICK_EMOJIS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => {
                            handleCellEmojiChange(idx, em);
                            setEmojiPickerIndex(null);
                          }}
                          className="w-8 h-8 rounded-md hover:bg-white border border-transparent hover:border-slate-200 text-base flex items-center justify-center"
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {(localError || error) && (
        <p className="text-sm font-medium text-red-600" role="alert">
          {localError || error}
        </p>
      )}

      <div className="pt-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t border-slate-100">
        <p className="text-xs text-slate-500">{footerHint ?? ''}</p>
        <button
          type="submit"
          disabled={busy || disabled}
          className="min-h-[46px] px-5 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors disabled:opacity-45 whitespace-nowrap"
        >
          {busy ? 'Enregistrement…' : submitLabel}
        </button>
      </div>
    </form>

    {canUseAiProposals && roomCode && adminKey && (
      <AiProposalModal
        open={aiModalOpen}
        roomCode={roomCode}
        adminKey={adminKey}
        defaultTheme={title}
        emptyCellCount={emptyNonCenterCount}
        existingTexts={[
          ...cells.filter((_, idx) => idx !== centerIdx).map((c) => c.text),
          ...pool.map((p) => p.text),
        ]}
        onClose={() => setAiModalOpen(false)}
        onAddProposals={handleApplyAiProposals}
      />
    )}
    </>
  );
}
