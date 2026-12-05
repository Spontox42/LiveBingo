import { Clock, History, Sparkles, Trash2, Trophy, X } from 'lucide-react';
import type {
  PublicPlayer,
  PublicRoomState,
  RoomEvent,
  RoomRound,
} from '../../shared/types.ts';

export interface CellDetailModalProps {
  open: boolean;
  room: PublicRoomState;
  round: RoomRound;
  cellIndex: number | null;
  playersById: Map<string, PublicPlayer>;
  isWinningCell: boolean;
  isAlmostWinning: boolean;
  canCancelTarget: (targetPlayerId: string) => boolean;
  onCancelClaim: (cellIndex: number, targetPlayerId: string, targetPseudo: string) => void;
  onClose: () => void;
}

function formatTimeHHmmss(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function describeCellEvent(ev: RoomEvent, actorName: string): string {
  switch (ev.type) {
    case 'cell_claimed':
      return `${actorName} a validé cette case`;
    case 'cell_claim_pending':
      return `${actorName} a demandé la validation (en attente d’accord)`;
    case 'cell_claim_approved':
      return `L’admin a accepté la validation de ${actorName}`;
    case 'cell_claim_rejected':
      return `L’admin a refusé la validation de ${actorName}`;
    case 'cell_unclaimed':
      return `${actorName} a annulé une validation`;
    case 'cell_edited':
      return `Case modifiée par l’administrateur`;
    default:
      return 'Action sur la case';
  }
}

export function CellDetailModal({
  open,
  room,
  round,
  cellIndex,
  playersById,
  isWinningCell,
  isAlmostWinning,
  canCancelTarget,
  onCancelClaim,
  onClose,
}: CellDetailModalProps) {
  if (!open || cellIndex === null) return null;
  const cell = round.cells[cellIndex];
  if (!cell) return null;

  const row = Math.floor(cellIndex / room.size) + 1;
  const col = (cellIndex % room.size) + 1;

  const cellHistory = room.events
    .filter((ev) => ev.round === round.round && ev.cellIndex === cellIndex)
    .slice()
    .reverse();

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cell-detail-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-xl flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* En-tête */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 font-mono tabular-nums">
              Case #{cellIndex + 1} · Ligne {row}, Colonne {col} · Manche {round.round}
            </p>
            <h2
              id="cell-detail-title"
              className="mt-1 text-lg font-bold text-slate-900 break-words flex items-center gap-2"
            >
              {cell.emoji && (
                <span aria-hidden="true" className="text-xl shrink-0">
                  {cell.emoji}
                </span>
              )}
              <span>{cell.text}</span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le détail de la case"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-1 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Contenu */}
        <div className="p-5 overflow-y-auto space-y-5">
          {/* Statuts spéciaux */}
          {(cell.isFreeCenter || isWinningCell || isAlmostWinning) && (
            <div className="space-y-2 text-xs font-medium">
              {cell.isFreeCenter && (
                <p className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-amber-900">
                  Case centrale libre — comptée automatiquement dans les motifs gagnants.
                </p>
              )}
              {isWinningCell && (
                <p className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-amber-950 flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-amber-600 shrink-0" />
                  Cette case fait partie d’un motif gagnant complété.
                </p>
              )}
              {isAlmostWinning && !isWinningCell && (
                <p className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-blue-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  Plus que cette case pour compléter un motif gagnant !
                </p>
              )}
            </div>
          )}

          {/* Validations actuelles */}
          {!cell.isFreeCenter && (
            <section className="space-y-2">
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                Validations actuelles ({cell.claims.length})
              </h3>
              {cell.claims.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Cette case n’a pas encore été cochée sur cette manche.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-slate-50/50">
                  {cell.claims.map((claim) => {
                    const player = playersById.get(claim.playerId);
                    const pseudo = player?.pseudo ?? 'Joueur';
                    const isPending = claim.status === 'pending';
                    const canCancel = room.status === 'active' && canCancelTarget(claim.playerId);
                    return (
                      <li
                        key={claim.playerId}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/15"
                            style={{ backgroundColor: player?.color ?? '#64748B' }}
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">
                              {pseudo}
                              {isPending && (
                                <span className="ml-1.5 text-xs font-medium text-amber-700">
                                  (en attente d’accord)
                                </span>
                              )}
                            </p>
                            <p className="text-xs text-slate-500 font-mono tabular-nums inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {formatTimeHHmmss(claim.at)}
                            </p>
                          </div>
                        </div>

                        {canCancel && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onCancelClaim(cellIndex, claim.playerId, pseudo);
                            }}
                            className="min-h-[38px] px-2.5 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Annuler
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {/* Historique chronologique de la case */}
          <section className="space-y-2">
            <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-slate-500" />
              Historique de la case ({cellHistory.length})
            </h3>
            {cellHistory.length === 0 ? (
              <p className="text-xs text-slate-500">
                Aucun événement enregistré sur cette case pour la manche {round.round}.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                {cellHistory.map((ev) => {
                  const actor = ev.playerId ? playersById.get(ev.playerId) : null;
                  return (
                    <li
                      key={ev.id}
                      className="px-3.5 py-2.5 flex items-baseline justify-between gap-3 text-xs"
                    >
                      <span className="text-slate-700 leading-snug">
                        {describeCellEvent(ev, actor?.pseudo ?? 'Un joueur')}
                      </span>
                      <span className="font-mono tabular-nums text-slate-400 shrink-0">
                        {formatTimeHHmmss(ev.at)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
