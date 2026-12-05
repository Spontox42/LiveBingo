import { useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  CheckCircle2,
  Clock,
  CopyPlus,
  Flag,
  Lock,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  Sliders,
  Timer,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import {
  MAX_COOLDOWN_SECONDS,
  MAX_MAX_PLAYERS,
  MAX_POINTS_VALUE,
  MIN_MAX_PLAYERS,
  PSEUDO_MAX_LENGTH,
  PSEUDO_MIN_LENGTH,
  ROOM_PASSWORD_MAX_LENGTH,
  type AdminUpdateRulesPayload,
  type AdminUpdateStatusPayload,
} from '../../shared/protocol.ts';
import type {
  CancelPolicy,
  CellMode,
  PublicPlayer,
  PublicRoomState,
  RoomStatus,
  TimeDisplayMode,
  VictoryMode,
  WinningPatternsConfig,
} from '../../shared/types.ts';
import { formatLocalTimeHHmm } from '../lib/colorContrast.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { GridEditorForm, type GridEditorSubmitValues } from './GridEditorForm.tsx';

export type AdminRulesUpdateInput = Omit<AdminUpdateRulesPayload, 'code' | 'adminKey'>;
export type AdminStatusUpdateInput = Omit<AdminUpdateStatusPayload, 'code' | 'adminKey'>;

export interface AdminDrawerProps {
  open: boolean;
  room: PublicRoomState;
  adminKey: string;
  selfPlayerId: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSaveGrid: (values: GridEditorSubmitValues, confirmClearClaims: boolean) => void;
  onShuffleNewRound: () => void;
  onStartNewRound: (shuffle: boolean) => void;
  onDuplicateRoom: () => void;
  onUpdateAccess: (opts: { maxPlayers: number | null; password?: string | null }) => void;
  onUpdateRules: (rules: AdminRulesUpdateInput) => void;
  onUpdateStatus: (statusUpdate: AdminStatusUpdateInput) => void;
  onRenamePlayer: (targetPlayerId: string, newPseudo: string) => void;
  onKickPlayer: (targetPlayerId: string, removeClaims: boolean) => void;
}

const STATUS_OPTIONS: Array<{
  value: RoomStatus;
  label: string;
  hint: string;
}> = [
  { value: 'waiting', label: 'En attente', hint: 'Grille verrouillée avant le départ' },
  { value: 'active', label: 'En cours', hint: 'Les joueurs peuvent cocher les cases' },
  { value: 'paused', label: 'En pause', hint: 'Grille verrouillée, chrono figé' },
  { value: 'finished', label: 'Terminée', hint: 'Partie clôturée, scores finaux figés' },
];

export function AdminDrawer({
  open,
  room,
  adminKey,
  selfPlayerId,
  busy,
  error,
  onClose,
  onSaveGrid,
  onShuffleNewRound,
  onStartNewRound,
  onDuplicateRoom,
  onUpdateAccess,
  onUpdateRules,
  onUpdateStatus,
  onRenamePlayer,
  onKickPlayer,
}: AdminDrawerProps) {
  const [tab, setTab] = useState<'grid' | 'rules' | 'game' | 'players'>('rules');

  // Confirmation pour modification de cases validées / nouvelle manche
  const [pendingGridSubmit, setPendingGridSubmit] = useState<GridEditorSubmitValues | null>(null);
  const [confirmShuffleOpen, setConfirmShuffleOpen] = useState(false);
  const [confirmNewRoundKeepOpen, setConfirmNewRoundKeepOpen] = useState(false);

  // Règles (Étape 3)
  const [cellMode, setCellMode] = useState<CellMode>(room.settings.cellMode);
  const [cancelPolicy, setCancelPolicy] = useState<CancelPolicy>(room.settings.cancelPolicy);
  const [confirmBeforeClaim, setConfirmBeforeClaim] = useState(room.settings.confirmBeforeClaim);
  const [requireAdminApproval, setRequireAdminApproval] = useState(
    room.settings.requireAdminApproval
  );
  const [claimCooldownStr, setClaimCooldownStr] = useState(
    String(room.settings.claimCooldownSeconds)
  );
  const [patterns, setPatterns] = useState<WinningPatternsConfig>({ ...room.settings.patterns });
  const [victoryMode, setVictoryMode] = useState<VictoryMode>(room.settings.victoryMode);
  const [pointsPerCellStr, setPointsPerCellStr] = useState(String(room.settings.pointsPerCell));
  const [pointsPerPatternStr, setPointsPerPatternStr] = useState(
    String(room.settings.pointsPerPattern)
  );
  const [timeDisplayMode, setTimeDisplayMode] = useState<TimeDisplayMode>(
    room.settings.timeDisplayMode
  );
  const [oneCellLeftAlert, setOneCellLeftAlert] = useState(
    room.settings.oneCellLeftAlert !== false
  );
  const [rulesLocalError, setRulesLocalError] = useState<string | null>(null);

  // Chrono (Étape 3)
  const [timerEnabled, setTimerEnabled] = useState(room.timer.enabled);
  const [timerDurationMinStr, setTimerDurationMinStr] = useState(
    room.timer.durationSeconds !== null ? String(Math.round(room.timer.durationSeconds / 60)) : ''
  );

  // Gestion joueurs
  const [renamingPlayerId, setRenamingPlayerId] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [kickTarget, setKickTarget] = useState<PublicPlayer | null>(null);

  // Paramètres d'accès salle
  const [maxPlayersStr, setMaxPlayersStr] = useState(
    room.settings.maxPlayers !== null ? String(room.settings.maxPlayers) : ''
  );
  const [newPassword, setNewPassword] = useState('');
  const [accessLocalError, setAccessLocalError] = useState<string | null>(null);

  // Resynchronise les formulaires à l'ouverture ou lors d'un changement serveur
  useEffect(() => {
    if (!open) return;
    setCellMode(room.settings.cellMode);
    setCancelPolicy(room.settings.cancelPolicy);
    setConfirmBeforeClaim(room.settings.confirmBeforeClaim);
    setRequireAdminApproval(room.settings.requireAdminApproval);
    setClaimCooldownStr(String(room.settings.claimCooldownSeconds));
    setPatterns({ ...room.settings.patterns });
    setVictoryMode(room.settings.victoryMode);
    setPointsPerCellStr(String(room.settings.pointsPerCell));
    setPointsPerPatternStr(String(room.settings.pointsPerPattern));
    setTimeDisplayMode(room.settings.timeDisplayMode);
    setOneCellLeftAlert(room.settings.oneCellLeftAlert !== false);
    setTimerEnabled(room.timer.enabled);
    setTimerDurationMinStr(
      room.timer.durationSeconds !== null ? String(Math.round(room.timer.durationSeconds / 60)) : ''
    );
    setMaxPlayersStr(room.settings.maxPlayers !== null ? String(room.settings.maxPlayers) : '');
    setRulesLocalError(null);
    setAccessLocalError(null);
  }, [open, room.settings, room.timer]);

  if (!open) return null;

  const currentRound =
    room.rounds.find((r) => r.round === room.currentRound) ?? room.rounds[0];
  const claimedIndices = new Set<number>();
  if (currentRound) {
    currentRound.cells.forEach((cell, idx) => {
      if (cell.claims.length > 0) claimedIndices.add(idx);
    });
  }

  const handleGridSubmit = (values: GridEditorSubmitValues) => {
    const sizeChanged = values.size !== room.size;
    if (!sizeChanged && currentRound) {
      const touchesClaimedText = currentRound.cells.some((oldCell, idx) => {
        if (oldCell.claims.length === 0) return false;
        const nextCell = values.cells[idx];
        return !nextCell || nextCell.text !== oldCell.text;
      });
      if (touchesClaimedText) {
        setPendingGridSubmit(values);
        return;
      }
    }
    onSaveGrid(values, false);
  };

  const handleRulesSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cooldown = Number(claimCooldownStr.trim() === '' ? '0' : claimCooldownStr.trim());
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > MAX_COOLDOWN_SECONDS) {
      setRulesLocalError(
        `Le délai minimal doit être un entier entre 0 et ${MAX_COOLDOWN_SECONDS} secondes.`
      );
      return;
    }
    const ptsCell = Number(pointsPerCellStr.trim() === '' ? '0' : pointsPerCellStr.trim());
    if (!Number.isInteger(ptsCell) || ptsCell < 0 || ptsCell > MAX_POINTS_VALUE) {
      setRulesLocalError(`Les points par case doivent être compris entre 0 et ${MAX_POINTS_VALUE}.`);
      return;
    }
    const ptsPattern = Number(
      pointsPerPatternStr.trim() === '' ? '0' : pointsPerPatternStr.trim()
    );
    if (!Number.isInteger(ptsPattern) || ptsPattern < 0 || ptsPattern > MAX_POINTS_VALUE) {
      setRulesLocalError(`Le bonus par motif doit être compris entre 0 et ${MAX_POINTS_VALUE}.`);
      return;
    }

    setRulesLocalError(null);
    onUpdateRules({
      cellMode,
      cancelPolicy,
      confirmBeforeClaim,
      requireAdminApproval,
      claimCooldownSeconds: cooldown,
      patterns,
      victoryMode,
      pointsPerCell: ptsCell,
      pointsPerPattern: ptsPattern,
      timeDisplayMode,
      oneCellLeftAlert,
    });
  };

  const handleTimerSave = (e: FormEvent) => {
    e.preventDefault();
    let durationSeconds: number | null = null;
    if (timerDurationMinStr.trim() !== '') {
      const mins = Number(timerDurationMinStr.trim());
      if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
        return;
      }
      durationSeconds = Math.round(mins * 60);
    }
    onUpdateStatus({
      timerEnabled,
      timerDurationSeconds: durationSeconds,
    });
  };

  const handleAccessSubmit = (e: FormEvent) => {
    e.preventDefault();
    let maxPlayers: number | null = null;
    if (maxPlayersStr.trim() !== '') {
      const n = Number(maxPlayersStr.trim());
      if (!Number.isInteger(n) || n < MIN_MAX_PLAYERS || n > MAX_MAX_PLAYERS) {
        setAccessLocalError(
          `Entrez un nombre entre ${MIN_MAX_PLAYERS} et ${MAX_MAX_PLAYERS} (ou laissez vide pour illimité).`
        );
        return;
      }
      maxPlayers = n;
    }
    setAccessLocalError(null);
    onUpdateAccess({
      maxPlayers,
      password: newPassword.trim().length > 0 ? newPassword.trim() : undefined,
    });
    setNewPassword('');
  };

  const activePlayers = room.players.filter((p) => !p.excluded);
  const excludedPlayers = room.players.filter((p) => p.excluded);
  const archivedRounds = room.rounds.filter((r) => r.round !== room.currentRound).reverse();

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-drawer-title"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="w-full max-w-3xl rounded-2xl bg-white border border-slate-200 shadow-xl flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 id="admin-drawer-title" className="text-lg font-bold text-slate-900">
              Administration de la salle
            </h2>
            <p className="text-xs text-slate-500">
              Salle <span className="font-mono text-slate-700">{room.code}</span> · Manche{' '}
              <span className="font-mono tabular-nums text-slate-700">{room.currentRound}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Fermer l'administration"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Onglets fonctionnels */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setTab('rules')}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                tab === 'rules'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              Règles
            </button>
            <button
              type="button"
              onClick={() => setTab('game')}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                tab === 'game'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Timer className="w-3.5 h-3.5" />
              Partie & chrono
            </button>
            <button
              type="button"
              onClick={() => setTab('grid')}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                tab === 'grid'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Grille
            </button>
            <button
              type="button"
              onClick={() => setTab('players')}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                tab === 'players'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Joueurs ({activePlayers.length})
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onDuplicateRoom}
              className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <CopyPlus className="w-3.5 h-3.5" />
              Dupliquer
            </button>
          </div>
        </div>

        {/* Contenu scrollable */}
        <div className="p-5 overflow-y-auto flex-1 space-y-5">
          {error && (
            <p
              className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm font-medium text-red-700"
              role="alert"
            >
              {error}
            </p>
          )}

          {/* ONGLET 1 : RÈGLES DE PARTIE (Étape 3) */}
          {tab === 'rules' && (
            <form onSubmit={handleRulesSubmit} className="space-y-5">
              {/* Mode de case & Victoire */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <fieldset className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                  <legend className="text-xs font-bold text-slate-900 px-1">Mode de case</legend>
                  <label className="flex items-start gap-2.5 cursor-pointer text-sm">
                    <input
                      type="radio"
                      name="cellMode"
                      value="exclusive"
                      checked={cellMode === 'exclusive'}
                      onChange={() => setCellMode('exclusive')}
                      className="mt-1 accent-[#1D4ED8]"
                    />
                    <span>
                      <strong className="block text-slate-900 font-semibold">
                        Exclusif (défaut)
                      </strong>
                      <span className="text-xs text-slate-600">
                        Une case = un seul joueur. Le plus rapide remporte la case.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 cursor-pointer text-sm">
                    <input
                      type="radio"
                      name="cellMode"
                      value="shared"
                      checked={cellMode === 'shared'}
                      onChange={() => setCellMode('shared')}
                      className="mt-1 accent-[#1D4ED8]"
                    />
                    <span>
                      <strong className="block text-slate-900 font-semibold">Partagé</strong>
                      <span className="text-xs text-slate-600">
                        Plusieurs joueurs par case, découpée en bandes de couleur avec une heure
                        chacun.
                      </span>
                    </span>
                  </label>
                </fieldset>

                <fieldset className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                  <legend className="text-xs font-bold text-slate-900 px-1">Victoire</legend>
                  <label className="flex items-start gap-2.5 cursor-pointer text-sm">
                    <input
                      type="radio"
                      name="victoryMode"
                      value="collective"
                      checked={victoryMode === 'collective'}
                      onChange={() => setVictoryMode('collective')}
                      className="mt-1 accent-[#1D4ED8]"
                    />
                    <span>
                      <strong className="block text-slate-900 font-semibold">
                        Collective (défaut)
                      </strong>
                      <span className="text-xs text-slate-600">
                        Motif complet toutes couleurs confondues (+bonus à qui complète).
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 cursor-pointer text-sm">
                    <input
                      type="radio"
                      name="victoryMode"
                      value="individual"
                      checked={victoryMode === 'individual'}
                      onChange={() => setVictoryMode('individual')}
                      className="mt-1 accent-[#1D4ED8]"
                    />
                    <span>
                      <strong className="block text-slate-900 font-semibold">Individuelle</strong>
                      <span className="text-xs text-slate-600">
                        Motif rempli par un seul joueur. Progression suivie par joueur.
                      </span>
                    </span>
                  </label>
                </fieldset>
              </div>

              {/* Motifs gagnants */}
              <fieldset className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                <legend className="text-xs font-bold text-slate-900 px-1">Motifs gagnants</legend>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-sm">
                  {(
                    [
                      ['lines', 'Lignes (défaut oui)'],
                      ['columns', 'Colonnes (défaut oui)'],
                      ['diagonals', 'Diagonales (défaut oui)'],
                      ['fourCorners', 'Quatre coins (défaut non)'],
                      ['fullCard', 'Carton plein (défaut oui)'],
                    ] as Array<[keyof WinningPatternsConfig, string]>
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={patterns[key]}
                        onChange={(e) =>
                          setPatterns((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                        className="w-4 h-4 rounded accent-[#1D4ED8]"
                      />
                      <span className="text-slate-800 text-xs sm:text-sm font-medium">{label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {/* Annulation, validation, accord admin, délai */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-4">
                <h3 className="text-xs font-bold text-slate-900">Validations & modération</h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="rule-cancel-policy"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Qui peut annuler une validation
                    </label>
                    <select
                      id="rule-cancel-policy"
                      value={cancelPolicy}
                      onChange={(e) => setCancelPolicy(e.target.value as CancelPolicy)}
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900"
                    >
                      <option value="author_and_admin">Auteur et admin (défaut)</option>
                      <option value="admin_only">Admin seul</option>
                      <option value="everyone">Tout le monde</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="rule-cooldown"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Délai minimal entre 2 validations d’un joueur (s)
                    </label>
                    <input
                      id="rule-cooldown"
                      type="number"
                      min={0}
                      max={MAX_COOLDOWN_SECONDS}
                      value={claimCooldownStr}
                      onChange={(e) => setClaimCooldownStr(e.target.value)}
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums text-slate-900"
                    />
                  </div>
                </div>

                <div className="space-y-2.5">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmBeforeClaim}
                      onChange={(e) => setConfirmBeforeClaim(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded accent-[#1D4ED8]"
                    />
                    <span className="text-xs sm:text-sm text-slate-800">
                      <strong className="font-semibold">Confirmation avant validation</strong>{' '}
                      <span className="text-slate-500">
                        — demande au joueur de confirmer avant de cocher une case (défaut non).
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireAdminApproval}
                      onChange={(e) => setRequireAdminApproval(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded accent-[#1D4ED8]"
                    />
                    <span className="text-xs sm:text-sm text-slate-800">
                      <strong className="font-semibold inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
                        Accord de l’admin requis
                      </strong>{' '}
                      <span className="text-slate-500">
                        — la case apparaît hachurée « en attente » jusqu’à acceptation ou refus
                        (défaut non).
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={oneCellLeftAlert}
                      onChange={(e) => setOneCellLeftAlert(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded accent-[#1D4ED8]"
                    />
                    <span className="text-xs sm:text-sm text-slate-800">
                      <strong className="font-semibold inline-flex items-center gap-1">
                        <Bell className="w-3.5 h-3.5 text-amber-600" />
                        Alerte « plus qu’une case »
                      </strong>{' '}
                      <span className="text-slate-500">
                        — prévient les joueurs et met en évidence la dernière case manquante d’un
                        motif (défaut oui).
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              {/* Points & Affichage de l'heure */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3.5">
                <h3 className="text-xs font-bold text-slate-900">Points & horodatage</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="rule-points-cell"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Points par case
                    </label>
                    <input
                      id="rule-points-cell"
                      type="number"
                      min={0}
                      max={MAX_POINTS_VALUE}
                      value={pointsPerCellStr}
                      onChange={(e) => setPointsPerCellStr(e.target.value)}
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="rule-points-pattern"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Bonus par motif complété
                    </label>
                    <input
                      id="rule-points-pattern"
                      type="number"
                      min={0}
                      max={MAX_POINTS_VALUE}
                      value={pointsPerPatternStr}
                      onChange={(e) => setPointsPerPatternStr(e.target.value)}
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="rule-time-display"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Affichage de l’heure
                    </label>
                    <select
                      id="rule-time-display"
                      value={timeDisplayMode}
                      onChange={(e) => setTimeDisplayMode(e.target.value as TimeDisplayMode)}
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900"
                    >
                      <option value="clock">Heure réelle (14:32)</option>
                      <option value="relative">Relatif (il y a 3 min)</option>
                      <option value="since_start">Depuis le début (+04:12)</option>
                    </select>
                  </div>
                </div>
                <p className="text-xs text-slate-500">
                  Les points et motifs gagnants sont recalculés automatiquement après chaque
                  validation, approbation ou annulation.
                </p>
              </div>

              {rulesLocalError && (
                <p className="text-xs font-medium text-red-600">{rulesLocalError}</p>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[44px] px-5 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors disabled:opacity-50"
                >
                  Enregistrer les règles
                </button>
              </div>
            </form>
          )}

          {/* ONGLET 2 : ÉTAT DE PARTIE, CHRONOMÈTRE & MANCHES */}
          {tab === 'game' && (
            <div className="space-y-5">
              {/* État de la partie */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">État de la partie</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {STATUS_OPTIONS.map((opt) => {
                    const active = room.status === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={busy || active}
                        onClick={() => onUpdateStatus({ status: opt.value })}
                        className={`min-h-[54px] px-3 py-2 rounded-xl border text-left transition-colors disabled:cursor-default ${
                          active
                            ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                            : 'bg-white text-slate-800 border-slate-200 hover:border-slate-400'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 text-xs font-bold">
                          {opt.value === 'waiting' && <Clock className="w-3.5 h-3.5" />}
                          {opt.value === 'active' && <Play className="w-3.5 h-3.5" />}
                          {opt.value === 'paused' && <Pause className="w-3.5 h-3.5" />}
                          {opt.value === 'finished' && <Flag className="w-3.5 h-3.5" />}
                          {opt.label}
                        </span>
                        <span
                          className={`block mt-0.5 text-[11px] leading-tight ${
                            active ? 'text-slate-300' : 'text-slate-500'
                          }`}
                        >
                          {opt.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Chronomètre facultatif */}
              <form
                onSubmit={handleTimerSave}
                className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Chronomètre facultatif</h3>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={timerEnabled}
                      onChange={(e) => setTimerEnabled(e.target.checked)}
                      className="w-4 h-4 rounded accent-[#1D4ED8]"
                    />
                    Afficher le chronomètre
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <label
                      htmlFor="admin-timer-minutes"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Durée limite en minutes (optionnel)
                    </label>
                    <input
                      id="admin-timer-minutes"
                      type="number"
                      min={1}
                      max={1440}
                      value={timerDurationMinStr}
                      onChange={(e) => setTimerDurationMinStr(e.target.value)}
                      placeholder="Vide = chrono croissant"
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="min-h-[42px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
                    >
                      Appliquer le chrono
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onUpdateStatus({ resetTimer: true })}
                      className="min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Remettre à zéro
                    </button>
                  </div>
                </div>
              </form>

              {/* Nouvelle manche */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Nouvelle manche</h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Archive la manche {room.currentRound} dans l’historique de la salle, remet les
                    cases à zéro et conserve tous les joueurs connectés.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmNewRoundKeepOpen(true)}
                    className="min-h-[42px] px-4 rounded-xl bg-[#1D4ED8] text-white text-xs font-semibold hover:bg-[#1E40AF] inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Nouvelle manche (mêmes cases)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmShuffleOpen(true)}
                    className="min-h-[42px] px-4 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Shuffle className="w-4 h-4" />
                    Mélanger / tirer depuis la réserve
                  </button>
                </div>
              </div>

              {/* Manches archivées */}
              {archivedRounds.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold text-slate-700">
                    Manches archivées ({archivedRounds.length})
                  </h3>
                  <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                    {archivedRounds.map((r) => {
                      const claimedCount = r.cells.filter(
                        (c) => !c.isFreeCenter && c.claims.some((cl) => cl.status !== 'pending')
                      ).length;
                      return (
                        <li
                          key={r.round}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                        >
                          <span className="font-semibold text-slate-900">
                            Manche {r.round}
                            <span className="font-normal text-slate-500 ml-2">
                              {claimedCount} {claimedCount > 1 ? 'cases validées' : 'case validée'}
                            </span>
                          </span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {r.endedAt ? `terminée à ${formatLocalTimeHHmm(r.endedAt)}` : 'archivée'}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* ONGLET 3 : ÉDITEUR DE GRILLE */}
          {tab === 'grid' && currentRound && (
            <GridEditorForm
              key={`${room.code}-r${room.currentRound}-${room.size}`}
              mode="edit"
              initialTitle={room.title}
              initialDescription={room.description}
              initialSize={room.size}
              initialFreeCenter={room.settings.freeCenter}
              initialCells={currentRound.cells.map((c) => ({ text: c.text, emoji: c.emoji }))}
              initialPool={room.pool}
              claimedCellIndices={claimedIndices}
              currentServerSize={room.size}
              roomCode={room.code}
              adminKey={adminKey}
              busy={busy}
              submitLabel="Enregistrer la grille"
              footerHint="Les cases en bleu clair sont déjà cochées : modifier leur texte demandera confirmation."
              onSubmit={handleGridSubmit}
            />
          )}

          {/* ONGLET 4 : JOUEURS & ACCÈS */}
          {tab === 'players' && (
            <div className="space-y-6">
              {/* Accès salle : limite joueurs & mot de passe */}
              <form
                onSubmit={handleAccessSubmit}
                className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3.5"
              >
                <h3 className="text-sm font-bold text-slate-900">Accès à la salle</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="admin-max-players"
                      className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
                    >
                      <Users className="w-3.5 h-3.5 text-slate-400" />
                      Nombre max de joueurs
                    </label>
                    <input
                      id="admin-max-players"
                      type="number"
                      min={MIN_MAX_PLAYERS}
                      max={MAX_MAX_PLAYERS}
                      value={maxPlayersStr}
                      onChange={(e) => setMaxPlayersStr(e.target.value)}
                      placeholder="Illimité"
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-room-password"
                      className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
                    >
                      <Lock className="w-3.5 h-3.5 text-slate-400" />
                      Mot de passe {room.hasPassword ? '(actif)' : '(aucun)'}
                    </label>
                    <input
                      id="admin-room-password"
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      maxLength={ROOM_PASSWORD_MAX_LENGTH}
                      autoComplete="new-password"
                      placeholder={
                        room.hasPassword
                          ? 'Nouveau mot de passe (laisser vide = inchangé)'
                          : 'Définir un mot de passe facultatif'
                      }
                      className="mt-1 w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                {accessLocalError && (
                  <p className="text-xs font-medium text-red-600">{accessLocalError}</p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {room.hasPassword ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        onUpdateAccess({
                          maxPlayers:
                            maxPlayersStr.trim() === '' ? null : Number(maxPlayersStr.trim()),
                          password: null,
                        })
                      }
                      className="min-h-[40px] px-3 rounded-lg text-xs font-semibold text-red-700 hover:bg-red-50 transition-colors"
                    >
                      Supprimer le mot de passe
                    </button>
                  ) : (
                    <span className="text-xs text-slate-500">
                      Les joueurs déjà inscrits restent connectés.
                    </span>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-[42px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
                  >
                    Enregistrer les réglages
                  </button>
                </div>
              </form>

              {/* Liste des joueurs actifs */}
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Joueurs inscrits ({activePlayers.length}
                  {room.settings.maxPlayers !== null ? `/${room.settings.maxPlayers}` : ''})
                </h3>

                {activePlayers.length === 0 ? (
                  <p className="text-xs text-slate-500">Aucun joueur inscrit pour le moment.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                    {activePlayers.map((player) => {
                      const isRenaming = renamingPlayerId === player.id;
                      const isSelf = player.id === selfPlayerId;
                      return (
                        <li
                          key={player.id}
                          className="p-3 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span
                              className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/15"
                              style={{ backgroundColor: player.color }}
                            />
                            {isRenaming ? (
                              <form
                                className="flex items-center gap-1.5 flex-1 max-w-xs"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const clean = renameInput.trim();
                                  if (
                                    clean.length >= PSEUDO_MIN_LENGTH &&
                                    clean.length <= PSEUDO_MAX_LENGTH
                                  ) {
                                    onRenamePlayer(player.id, clean);
                                    setRenamingPlayerId(null);
                                  }
                                }}
                              >
                                <input
                                  type="text"
                                  value={renameInput}
                                  onChange={(e) => setRenameInput(e.target.value)}
                                  minLength={PSEUDO_MIN_LENGTH}
                                  maxLength={PSEUDO_MAX_LENGTH}
                                  required
                                  className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm"
                                />
                                <button
                                  type="submit"
                                  disabled={busy}
                                  className="min-h-[38px] px-2.5 rounded-lg bg-[#1D4ED8] text-white text-xs font-semibold"
                                >
                                  OK
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRenamingPlayerId(null)}
                                  className="min-h-[38px] px-2 text-xs text-slate-500"
                                >
                                  Annuler
                                </button>
                              </form>
                            ) : (
                              <div className="min-w-0">
                                <span className="text-sm font-semibold text-slate-900 truncate block">
                                  {player.pseudo}
                                  {isSelf ? ' (vous)' : ''}
                                </span>
                                <span className="text-xs text-slate-500">
                                  {player.online ? 'En ligne' : 'Absent'}
                                </span>
                              </div>
                            )}
                          </div>

                          {!isRenaming && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setRenamingPlayerId(player.id);
                                  setRenameInput(player.pseudo);
                                }}
                                className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                Renommer
                              </button>
                              {!isSelf && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setKickTarget(player)}
                                  className="min-h-[38px] px-2.5 rounded-lg border border-red-200 bg-red-50/50 text-xs font-semibold text-red-700 hover:bg-red-50 inline-flex items-center gap-1"
                                >
                                  <UserMinus className="w-3.5 h-3.5" />
                                  Exclure
                                </button>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {excludedPlayers.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-slate-500">
                    Joueurs exclus ({excludedPlayers.length})
                  </h4>
                  <p className="text-xs text-slate-500">
                    {excludedPlayers.map((p) => p.pseudo).join(' · ')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Confirmation modification texte d'une case déjà validée */}
      <ConfirmModal
        open={pendingGridSubmit !== null}
        title="Effacer les validations des cases modifiées ?"
        description="Vous avez modifié le texte d’une ou plusieurs cases déjà cochées. En confirmant, leurs validations seront effacées pour tous les joueurs."
        confirmLabel="Modifier et effacer"
        destructive
        busy={busy}
        onCancel={() => setPendingGridSubmit(null)}
        onConfirm={() => {
          if (pendingGridSubmit) {
            const payload = pendingGridSubmit;
            setPendingGridSubmit(null);
            onSaveGrid(payload, true);
          }
        }}
      />

      {/* Confirmation nouvelle manche mêmes cases */}
      <ConfirmModal
        open={confirmNewRoundKeepOpen}
        title={`Démarrer la manche ${room.currentRound + 1} ?`}
        description="La manche actuelle sera archivée avec ses validations. Une nouvelle manche vierge démarrera avec les mêmes cases et tous les joueurs actuels."
        confirmLabel="Nouvelle manche"
        busy={busy}
        onCancel={() => setConfirmNewRoundKeepOpen(false)}
        onConfirm={() => {
          setConfirmNewRoundKeepOpen(false);
          onStartNewRound(false);
        }}
      />

      {/* Confirmation mélange -> nouvelle manche */}
      <ConfirmModal
        open={confirmShuffleOpen}
        title="Mélanger la grille et démarrer une nouvelle manche ?"
        description={
          room.pool.length > room.size * room.size
            ? `Une nouvelle manche (Manche ${room.currentRound + 1}) sera lancée avec un tirage aléatoire depuis la réserve de ${room.pool.length} propositions.`
            : `Une nouvelle manche (Manche ${room.currentRound + 1}) sera lancée en mélangeant les cases actuelles. Les validations de la manche précédente resteront archivées.`
        }
        confirmLabel="Mélanger (nouvelle manche)"
        busy={busy}
        onCancel={() => setConfirmShuffleOpen(false)}
        onConfirm={() => {
          setConfirmShuffleOpen(false);
          onShuffleNewRound();
        }}
      />

      {/* Modale d'exclusion avec choix garder ou retirer les cases */}
      {kickTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-950/60 p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="kick-modal-title"
          onClick={() => setKickTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="kick-modal-title" className="text-lg font-bold text-slate-900">
              Exclure {kickTarget.pseudo} ?
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Ce joueur sera immédiatement déconnecté et ne pourra plus rejoindre la salle. Que
              souhaitez-vous faire des cases qu’il a déjà cochées ?
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const id = kickTarget.id;
                  setKickTarget(null);
                  onKickPlayer(id, true);
                }}
                className="w-full min-h-[46px] px-4 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 transition-colors"
              >
                Exclure et retirer ses cases
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const id = kickTarget.id;
                  setKickTarget(null);
                  onKickPlayer(id, false);
                }}
                className="w-full min-h-[46px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 hover:bg-slate-50 transition-colors"
              >
                Exclure en gardant ses cases
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setKickTarget(null)}
                className="w-full min-h-[42px] px-4 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 transition-colors"
              >
                Annuler
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
