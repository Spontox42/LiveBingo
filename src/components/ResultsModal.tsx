import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  FileSpreadsheet,
  Flame,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { computeRoundScoring, computeRoundStatistics } from '../../shared/scoring.ts';
import type {
  GridSize,
  PublicPlayer,
  PublicRoomState,
  RoomCell,
  RoomRound,
} from '../../shared/types.ts';
import { formatLocalTimeHHmm, getContrastTextColor } from '../lib/colorContrast.ts';
import { buildHistoryCsv, renderGridToPngBlob } from '../lib/exportUtils.ts';
import { platform } from '../platform/index.ts';

export interface ResultsModalProps {
  open: boolean;
  room: PublicRoomState;
  playersById: Map<string, PublicPlayer>;
  onClose: () => void;
  onFeedback: (message: string, tone?: 'info' | 'error') => void;
}

const REPLAY_GRID_COLS: Record<GridSize, string> = {
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
};

const REPLAY_SPEEDS = [
  { label: '1×', ms: 900 },
  { label: '2×', ms: 450 },
  { label: '4×', ms: 220 },
] as const;

function formatExactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function ResultsModal({
  open,
  room,
  playersById,
  onClose,
  onFeedback,
}: ResultsModalProps) {
  const [selectedRoundNum, setSelectedRoundNum] = useState(room.currentRound);
  const [replayStep, setReplayStep] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [speedIndex, setSpeedIndex] = useState<number>(0);
  const [exportingPng, setExportingPng] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Réinitialise sur la manche courante à l'ouverture
  useEffect(() => {
    if (!open) {
      setReplayPlaying(false);
      return;
    }
    setSelectedRoundNum(room.currentRound);
    setReplayStep(0);
    setReplayPlaying(false);
  }, [open, room.currentRound]);

  const selectedRound: RoomRound | null = useMemo(() => {
    return (
      room.rounds.find((r) => r.round === selectedRoundNum) ??
      room.rounds[room.rounds.length - 1] ??
      null
    );
  }, [room.rounds, selectedRoundNum]);

  const roundScoring = useMemo(() => {
    if (!selectedRound) return null;
    return computeRoundScoring(
      selectedRound,
      room.size,
      room.settings,
      room.players.map((p) => p.id)
    );
  }, [selectedRound, room.size, room.settings, room.players]);

  const roundStats = useMemo(() => {
    if (!selectedRound) return null;
    return computeRoundStatistics(selectedRound.round, room.events);
  }, [selectedRound, room.events]);

  const totalReplaySteps = roundStats?.replayEvents.length ?? 0;

  // Quand on change de manche, réinitialise la relecture à l'état final
  useEffect(() => {
    setReplayPlaying(false);
    setReplayStep(totalReplaySteps);
  }, [selectedRoundNum, totalReplaySteps]);

  // Lecture pas à pas de la relecture animée
  useEffect(() => {
    if (!open || !replayPlaying || totalReplaySteps === 0) return;
    if (replayStep >= totalReplaySteps) {
      setReplayPlaying(false);
      return;
    }
    const delay = REPLAY_SPEEDS[speedIndex]?.ms ?? 900;
    const timer = setTimeout(() => {
      setReplayStep((prev) => {
        const next = prev + 1;
        if (next >= totalReplaySteps) {
          setReplayPlaying(false);
        }
        return Math.min(next, totalReplaySteps);
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [open, replayPlaying, replayStep, totalReplaySteps, speedIndex]);

  // Reconstruit l'état de la grille à l'étape `replayStep`
  const replaySnapshot = useMemo(() => {
    if (!selectedRound || !roundStats) return null;
    const cells: RoomCell[] = selectedRound.cells.map((c) => ({
      ...c,
      claims: [],
    }));
    let lastCellIndex: number | null = null;
    const activeSlice = roundStats.replayEvents.slice(0, replayStep);

    for (const ev of activeSlice) {
      if (ev.cellIndex === null || ev.cellIndex < 0 || ev.cellIndex >= cells.length) continue;
      const cell = cells[ev.cellIndex];
      if (cell.isFreeCenter) continue;
      lastCellIndex = ev.cellIndex;

      if ((ev.type === 'cell_claimed' || ev.type === 'cell_claim_approved') && ev.playerId) {
        if (room.settings.cellMode === 'exclusive') {
          cell.claims = [{ playerId: ev.playerId, at: ev.at, status: 'approved' }];
        } else if (!cell.claims.some((cl) => cl.playerId === ev.playerId)) {
          cell.claims = [...cell.claims, { playerId: ev.playerId, at: ev.at, status: 'approved' }];
        }
      } else if (
        (ev.type === 'cell_unclaimed' || ev.type === 'cell_claim_rejected') &&
        ev.playerId
      ) {
        cell.claims = cell.claims.filter((cl) => cl.playerId !== ev.playerId);
      }
    }

    const replayRound: RoomRound = {
      ...selectedRound,
      cells,
    };
    const scoring = computeRoundScoring(
      replayRound,
      room.size,
      room.settings,
      room.players.map((p) => p.id)
    );
    const currentEvent = replayStep > 0 ? activeSlice[activeSlice.length - 1] ?? null : null;

    return {
      cells,
      scoring,
      lastCellIndex,
      currentEvent,
    };
  }, [selectedRound, roundStats, replayStep, room.size, room.settings, room.players]);

  const rankedPlayers = useMemo(() => {
    if (!roundScoring) return [];
    return room.players
      .filter((p) => !p.excluded || (roundScoring.scoresByPlayer.get(p.id)?.approvedCells ?? 0) > 0)
      .map((player) => ({
        player,
        score: roundScoring.scoresByPlayer.get(player.id) ?? {
          playerId: player.id,
          approvedCells: 0,
          pendingCells: 0,
          completedPatterns: 0,
          points: 0,
          bestPatternProgress: 0,
        },
      }))
      .sort((a, b) => {
        if (b.score.points !== a.score.points) return b.score.points - a.score.points;
        if (b.score.approvedCells !== a.score.approvedCells) {
          return b.score.approvedCells - a.score.approvedCells;
        }
        return a.player.pseudo.localeCompare(b.player.pseudo, 'fr');
      });
  }, [room.players, roundScoring]);

  if (!open || !selectedRound || !roundScoring || !roundStats || !replaySnapshot) {
    return null;
  }

  const firstPlayer = roundStats.firstValidation
    ? playersById.get(roundStats.firstValidation.playerId) ?? null
    : null;
  const firstCell = roundStats.firstValidation
    ? selectedRound.cells[roundStats.firstValidation.cellIndex] ?? null
    : null;
  const mostActive = roundStats.mostActivePlayer
    ? playersById.get(roundStats.mostActivePlayer.playerId) ?? null
    : null;

  const handleExportPng = async () => {
    setExportingPng(true);
    try {
      const blob = await renderGridToPngBlob(room, selectedRound);
      const result = await platform.exportFile({
        blob,
        filename: `bingo-${room.code.toLowerCase()}-manche-${selectedRound.round}.png`,
        mimeType: 'image/png',
        title: `${room.title} — Manche ${selectedRound.round}`,
      });
      if (result === 'shared') {
        onFeedback('Image PNG partagée');
      } else if (result === 'downloaded') {
        onFeedback('Image PNG téléchargée');
      }
    } catch {
      onFeedback('Impossible de générer l’image PNG.', 'error');
    } finally {
      setExportingPng(false);
    }
  };

  const handleExportCsv = async (allRounds: boolean) => {
    setExportingCsv(true);
    try {
      const csv = buildHistoryCsv(room, allRounds ? null : selectedRound.round);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const suffix = allRounds ? 'complet' : `manche-${selectedRound.round}`;
      const result = await platform.exportFile({
        blob,
        filename: `bingo-${room.code.toLowerCase()}-historique-${suffix}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        title: `Historique CSV — ${room.title}`,
      });
      if (result === 'shared') {
        onFeedback('Historique CSV partagé');
      } else if (result === 'downloaded') {
        onFeedback('Historique CSV téléchargé');
      }
    } catch {
      onFeedback('Impossible d’exporter l’historique CSV.', 'error');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleTogglePlay = () => {
    if (totalReplaySteps === 0) return;
    if (replayPlaying) {
      setReplayPlaying(false);
      return;
    }
    if (replayStep >= totalReplaySteps) {
      setReplayStep(0);
    }
    setReplayPlaying(true);
  };

  const currentReplayCaption = (() => {
    const ev = replaySnapshot.currentEvent;
    if (!ev) return 'Début de la manche — grille vierge.';
    const actor = ev.playerId ? playersById.get(ev.playerId)?.pseudo ?? 'Un joueur' : 'Admin';
    const text =
      ev.cellIndex !== null ? selectedRound.cells[ev.cellIndex]?.text ?? `#${ev.cellIndex + 1}` : '';
    const time = formatExactTime(ev.at);
    if (ev.type === 'cell_claimed' || ev.type === 'cell_claim_approved') {
      return `${time} · ${actor} a validé « ${text} »`;
    }
    if (ev.type === 'cell_unclaimed') {
      return `${time} · ${actor} a annulé « ${text} »`;
    }
    return `${time} · Validation refusée sur « ${text} »`;
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="results-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-2xl bg-white border border-slate-200 shadow-xl flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="results-modal-title"
              className="text-lg font-bold text-slate-900 flex items-center gap-2"
            >
              <Trophy className="w-5 h-5 text-amber-500 shrink-0" />
              <span className="truncate">Résultats & relecture</span>
            </h2>
            <p className="text-xs text-slate-500 truncate">
              {room.title} · Salle <span className="font-mono">{room.code}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer les résultats"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sélecteur de manche & Exports */}
        <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2">
            <label htmlFor="results-round-select" className="text-xs font-semibold text-slate-600">
              Manche :
            </label>
            <select
              id="results-round-select"
              value={selectedRound.round}
              onChange={(e) => setSelectedRoundNum(Number(e.target.value))}
              className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900"
            >
              {[...room.rounds].reverse().map((r) => (
                <option key={r.round} value={r.round}>
                  Manche {r.round}
                  {r.round === room.currentRound ? ' (en cours)' : ' (archivée)'}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingPng}
              onClick={handleExportPng}
              className="min-h-[38px] px-3 rounded-lg bg-[#1D4ED8] text-white text-xs font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              {exportingPng ? 'Génération…' : 'Image PNG'}
            </button>

            <button
              type="button"
              disabled={exportingCsv}
              onClick={() => handleExportCsv(false)}
              className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              CSV (Manche {selectedRound.round})
            </button>

            {room.rounds.length > 1 && (
              <button
                type="button"
                disabled={exportingCsv}
                onClick={() => handleExportCsv(true)}
                className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                CSV complet
              </button>
            )}
          </div>
        </div>

        {/* Corps scrollable */}
        <div className="p-5 overflow-y-auto space-y-6">
          {/* Faits marquants : Première validation & Joueur le plus actif */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1.5">
              <p className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" />
                Première validation
              </p>
              {roundStats.firstValidation ? (
                <>
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                      style={{ backgroundColor: firstPlayer?.color ?? '#64748B' }}
                    />
                    <span className="text-sm font-bold text-slate-900 truncate">
                      {firstPlayer?.pseudo ?? 'Joueur'}
                    </span>
                    <span className="ml-auto font-mono tabular-nums text-xs text-slate-500 shrink-0">
                      {formatExactTime(roundStats.firstValidation.at)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 truncate">
                    « {firstCell?.text ?? `Case #${roundStats.firstValidation.cellIndex + 1}`} »
                  </p>
                </>
              ) : (
                <p className="text-sm text-slate-500">Aucune validation sur cette manche.</p>
              )}
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1.5">
              <p className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-amber-600" />
                Joueur le plus actif
              </p>
              {roundStats.mostActivePlayer ? (
                <>
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                      style={{ backgroundColor: mostActive?.color ?? '#64748B' }}
                    />
                    <span className="text-sm font-bold text-slate-900 truncate">
                      {mostActive?.pseudo ?? 'Joueur'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 font-mono tabular-nums">
                    {roundStats.mostActivePlayer.actionCount}{' '}
                    {roundStats.mostActivePlayer.actionCount > 1 ? 'actions' : 'action'} sur la
                    grille
                  </p>
                </>
              ) : (
                <p className="text-sm text-slate-500">Aucune activité enregistrée.</p>
              )}
            </div>
          </div>

          {/* Classement complet & motifs complétés */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
            <section className="space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900">Classement de la manche</h3>
              {rankedPlayers.length === 0 ? (
                <p className="text-xs text-slate-500">Aucun joueur classé.</p>
              ) : (
                <ol className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                  {rankedPlayers.map(({ player, score }, idx) => (
                    <li
                      key={player.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-5 text-xs font-mono tabular-nums font-bold text-slate-400 shrink-0">
                          #{idx + 1}
                        </span>
                        <span
                          aria-hidden="true"
                          className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/15"
                          style={{ backgroundColor: player.color }}
                        />
                        <span className="font-semibold text-slate-900 truncate">
                          {player.pseudo}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-600 shrink-0 font-mono tabular-nums">
                        <strong className="text-slate-900">
                          {score.points} {score.points > 1 ? 'pts' : 'pt'}
                        </strong>
                        <span aria-hidden="true">·</span>
                        <span>{score.approvedCells} c.</span>
                        {score.completedPatterns > 0 && (
                          <span className="font-bold text-amber-700">
                            · {score.completedPatterns} 🏆
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              {roundScoring.completedPatterns.length > 0 && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-1">
                  <p className="text-xs font-bold text-amber-950">
                    Motifs gagnants ({roundScoring.completedPatterns.length})
                  </p>
                  <ul className="space-y-1 text-xs text-amber-900">
                    {roundScoring.completedPatterns.map((cp) => {
                      const winner = cp.completedByPlayerId
                        ? playersById.get(cp.completedByPlayerId)?.pseudo
                        : null;
                      return (
                        <li key={cp.id} className="flex items-center justify-between gap-2">
                          <span>
                            {cp.label}
                            {winner ? ` — ${winner}` : ''}
                          </span>
                          {cp.completedAt && (
                            <span className="font-mono tabular-nums text-amber-800 shrink-0">
                              {formatLocalTimeHHmm(cp.completedAt)}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </section>

            {/* Relecture animée de la manche */}
            <section className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">Relecture animée</h3>
                <span className="font-mono tabular-nums text-xs text-slate-500">
                  {replayStep}/{totalReplaySteps}
                </span>
              </div>

              {/* Mini grille de relecture */}
              <div
                className={`grid ${REPLAY_GRID_COLS[room.size]} gap-1 max-w-[270px] mx-auto`}
                aria-label="Aperçu de la grille pendant la relecture"
              >
                {replaySnapshot.cells.map((cell, idx) => {
                  const isWin = replaySnapshot.scoring.winningCellIndices.has(idx);
                  const isCurrent = replaySnapshot.lastCellIndex === idx;
                  const claims = cell.isFreeCenter ? [] : cell.claims;
                  const single = claims.length === 1 ? claims[0] : null;
                  const singleColor = single
                    ? playersById.get(single.playerId)?.color ?? '#334155'
                    : undefined;
                  const textColor = singleColor ? getContrastTextColor(singleColor) : undefined;

                  return (
                    <div
                      key={idx}
                      title={cell.text}
                      style={
                        singleColor ? { backgroundColor: singleColor, color: textColor } : undefined
                      }
                      className={`relative aspect-square rounded-md overflow-hidden flex items-center justify-center p-0.5 text-center border transition-transform duration-150 ${
                        cell.isFreeCenter
                          ? 'bg-amber-50 border-amber-300 text-amber-900'
                          : claims.length === 0
                            ? 'bg-white border-slate-200 text-slate-400'
                            : 'border-black/10'
                      } ${isWin ? 'ring-2 ring-amber-400' : ''} ${
                        isCurrent ? 'scale-105 ring-2 ring-[#1D4ED8] z-10' : ''
                      }`}
                    >
                      {claims.length > 1 && (
                        <span aria-hidden="true" className="absolute inset-0 flex">
                          {claims.map((cl) => (
                            <span
                              key={cl.playerId}
                              className="flex-1 h-full"
                              style={{
                                backgroundColor: playersById.get(cl.playerId)?.color ?? '#334155',
                              }}
                            />
                          ))}
                        </span>
                      )}
                      <span
                        className={`relative z-10 text-[9px] leading-tight font-semibold line-clamp-2 ${
                          claims.length > 1 ? 'bg-white/90 text-slate-900 px-0.5 rounded-xs' : ''
                        }`}
                      >
                        {cell.emoji || (cell.isFreeCenter ? '★' : `#${idx + 1}`)}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Légende de l'étape */}
              <p className="text-xs text-slate-700 font-medium text-center min-h-[32px] flex items-center justify-center">
                {currentReplayCaption}
              </p>

              {/* Curseur & contrôles */}
              {totalReplaySteps > 0 ? (
                <div className="space-y-2.5">
                  <input
                    type="range"
                    min={0}
                    max={totalReplaySteps}
                    value={replayStep}
                    onChange={(e) => {
                      setReplayPlaying(false);
                      setReplayStep(Number(e.target.value));
                    }}
                    aria-label="Position dans la relecture"
                    className="w-full accent-[#1D4ED8]"
                  />

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleTogglePlay}
                        className="min-h-[38px] px-3 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        {replayPlaying ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            {replayStep >= totalReplaySteps ? 'Relire' : 'Lire'}
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setReplayPlaying(false);
                          setReplayStep(0);
                        }}
                        aria-label="Revenir au début de la manche"
                        className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 flex items-center justify-center"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="inline-flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5">
                      {REPLAY_SPEEDS.map((sp, idx) => (
                        <button
                          key={sp.label}
                          type="button"
                          onClick={() => setSpeedIndex(idx)}
                          className={`min-h-[30px] px-2 rounded-md text-xs font-mono font-semibold transition-colors ${
                            speedIndex === idx
                              ? 'bg-[#1D4ED8] text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {sp.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500 text-center">
                  Validez au moins une case pour lancer la relecture animée.
                </p>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
