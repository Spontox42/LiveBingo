import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Clock, Pencil, Trophy } from 'lucide-react';
import type {
  CellMode,
  GridSize,
  PublicPlayer,
  RoomCell,
  TimeDisplayMode,
} from '../../shared/types.ts';
import { formatClaimTime, getContrastTextColor } from '../lib/colorContrast.ts';
import { getPlayerInitials } from '../lib/preferences.ts';

export interface BingoCellProps {
  index: number;
  gridSize?: GridSize;
  cell: RoomCell;
  playersById: Map<string, PublicPlayer>;
  selfPlayerId: string;
  cellMode: CellMode;
  timeDisplayMode: TimeDisplayMode;
  roundStartedAt: string | null;
  nowMs: number;
  isWinningCell: boolean;
  isAlmostWinning?: boolean;
  isHighlighted?: boolean;
  colorblindMode?: boolean;
  showPseudo?: boolean;
  showTime?: boolean;
  textScale?: number;
  readOnly?: boolean;
  disabled: boolean;
  pending: boolean;
  editMode?: boolean;
  onPress: (index: number) => void;
  onLongPress?: (index: number) => void;
  onKeyboardNavigate?: (nextIndex: number) => void;
}

const LONG_PRESS_MS = 480;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

/**
 * Calcule une taille de police harmonieuse selon la largeur réelle de la case (3×3 à 6×6,
 * y compris à 360 px de large), la longueur du texte et la préférence de taille de texte.
 */
function computeFontSizePx(
  boxWidth: number,
  textLength: number,
  hasMetaRow: boolean,
  textScale: number
): number {
  const usable = Math.max(boxWidth, 44);
  const baseRatio = hasMetaRow ? 0.145 : 0.172;
  let size = usable * baseRatio;

  if (textLength > 65) {
    size *= 0.64;
  } else if (textLength > 45) {
    size *= 0.72;
  } else if (textLength > 28) {
    size *= 0.82;
  } else if (textLength > 16) {
    size *= 0.91;
  }

  const scaled = size * textScale;
  const minPx = boxWidth < 58 ? 7.5 : 8.5;
  const maxPx = Math.min(26, 19 * textScale);
  return Math.max(minPx, Math.min(maxPx, Number(scaled.toFixed(1))));
}

function getHatchBackground(isLightText: boolean): string {
  const stripe = isLightText ? 'rgba(255, 255, 255, 0.24)' : 'rgba(15, 23, 42, 0.18)';
  return `repeating-linear-gradient(-45deg, ${stripe} 0px, ${stripe} 5px, transparent 5px, transparent 11px)`;
}

export function BingoCell({
  index,
  gridSize = 5,
  cell,
  playersById,
  selfPlayerId,
  cellMode,
  timeDisplayMode,
  roundStartedAt,
  nowMs,
  isWinningCell,
  isAlmostWinning = false,
  isHighlighted = false,
  colorblindMode = false,
  showPseudo = true,
  showTime = true,
  textScale = 1,
  readOnly = false,
  disabled,
  pending,
  editMode = false,
  onPress,
  onLongPress,
  onKeyboardNavigate,
}: BingoCellProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(88);

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pointerStartRef.current = null;
  };

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const el = buttonRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      setBoxWidth(el.clientWidth || 88);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isCompact = boxWidth < 62;
  const isFreeCenter = Boolean(cell.isFreeCenter);
  const resolvedClaims = isFreeCenter
    ? []
    : cell.claims.map((claim) => {
        const player = playersById.get(claim.playerId) ?? null;
        return {
          claim,
          player,
          initials: getPlayerInitials(player?.pseudo ?? 'Joueur'),
          isPending: claim.status === 'pending',
          timeLabel: formatClaimTime(claim.at, timeDisplayMode, roundStartedAt, nowMs),
        };
      });

  const isClaimed = resolvedClaims.length > 0;
  const isSharedMulti = resolvedClaims.length > 1;
  const singleEntry = resolvedClaims.length === 1 ? resolvedClaims[0] : null;
  const singleColor = singleEntry?.player?.color ?? '#334155';
  const singleTextColor = singleEntry ? getContrastTextColor(singleColor) : undefined;
  const isOwnClaim = resolvedClaims.some((entry) => entry.claim.playerId === selfPlayerId);

  const showFooter = isFreeCenter || (isClaimed && (showPseudo || showTime));
  const fontSizePx = computeFontSizePx(boxWidth, cell.text.length, showFooter, textScale);
  const metaSizePx = Math.max(
    isCompact ? 6.8 : 7.5,
    Math.min(11.5 * textScale, Number((boxWidth * 0.1 * Math.min(textScale, 1.1)).toFixed(1)))
  );
  const emojiSizePx = Math.max(
    isCompact ? 10 : 12,
    Math.min(26, Number((boxWidth * 0.21).toFixed(1)))
  );

  const row = Math.floor(index / gridSize) + 1;
  const col = (index % gridSize) + 1;

  const ariaLabel = editMode
    ? `Modifier la case ligne ${row}, colonne ${col} : ${cell.text}`
    : isFreeCenter
      ? `Case centrale libre, ligne ${row}, colonne ${col} : ${cell.text}`
      : isClaimed
        ? `Case ligne ${row}, colonne ${col} : ${cell.text}. Validée par ${resolvedClaims
            .map(
              (r) =>
                `${r.player?.pseudo ?? 'Joueur'}${colorblindMode ? ` (${r.initials})` : ''} (${
                  r.isPending ? 'en attente' : r.timeLabel
                })`
            )
            .join(', ')}.${
            readOnly
              ? ''
              : isOwnClaim
                ? ' Appuyez pour gérer votre validation, ou touche i pour le détail.'
                : ' Appui long ou touche i pour le détail.'
          }`
        : `Case ligne ${row}, colonne ${col} : ${cell.text}. Libre.${
            readOnly ? '' : ' Appuyez pour cocher, appui long ou touche i pour le détail.'
          }`;

  const singleStyle =
    singleEntry && !isSharedMulti
      ? {
          backgroundColor: singleColor,
          color: singleTextColor,
          backgroundImage: singleEntry.isPending
            ? getHatchBackground(singleTextColor === '#FFFFFF')
            : undefined,
        }
      : undefined;

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const total = gridSize * gridSize;
    const r = Math.floor(index / gridSize);
    const c = index % gridSize;

    if (onKeyboardNavigate) {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onKeyboardNavigate(c + 1 < gridSize ? index + 1 : r * gridSize);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onKeyboardNavigate(c > 0 ? index - 1 : r * gridSize + gridSize - 1);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        onKeyboardNavigate(index + gridSize < total ? index + gridSize : c);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        onKeyboardNavigate(index - gridSize >= 0 ? index - gridSize : (gridSize - 1) * gridSize + c);
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        onKeyboardNavigate(r * gridSize);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        onKeyboardNavigate(r * gridSize + gridSize - 1);
        return;
      }
    }

    if (
      onLongPress &&
      !editMode &&
      !readOnly &&
      (e.key === 'i' || e.key === 'I' || e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))
    ) {
      e.preventDefault();
      onLongPress(index);
    }
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      role="gridcell"
      data-cell-index={index}
      aria-disabled={disabled || pending || readOnly}
      onKeyDown={handleKeyDown}
      onPointerDown={(e) => {
        if (!onLongPress || editMode || readOnly) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        longPressFiredRef.current = false;
        pointerStartRef.current = { x: e.clientX, y: e.clientY };
        longPressTimerRef.current = setTimeout(() => {
          longPressFiredRef.current = true;
          pointerStartRef.current = null;
          longPressTimerRef.current = null;
          onLongPress(index);
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        if (!pointerStartRef.current) return;
        const dx = Math.abs(e.clientX - pointerStartRef.current.x);
        const dy = Math.abs(e.clientY - pointerStartRef.current.y);
        if (dx > LONG_PRESS_MOVE_TOLERANCE_PX || dy > LONG_PRESS_MOVE_TOLERANCE_PX) {
          clearLongPressTimer();
        }
      }}
      onPointerUp={clearLongPressTimer}
      onPointerCancel={clearLongPressTimer}
      onPointerLeave={clearLongPressTimer}
      onContextMenu={(e) => {
        if (!onLongPress || editMode || readOnly) return;
        e.preventDefault();
        clearLongPressTimer();
        onLongPress(index);
      }}
      onClick={() => {
        if (longPressFiredRef.current) {
          longPressFiredRef.current = false;
          return;
        }
        if (disabled || pending || readOnly) return;
        onPress(index);
      }}
      aria-label={ariaLabel}
      aria-pressed={isClaimed || isFreeCenter}
      style={singleStyle}
      className={`group relative aspect-square w-full min-h-[44px] rounded-xl ${
        isCompact ? 'p-0.5' : 'p-1 sm:p-2'
      } flex flex-col justify-between text-left select-none overflow-hidden transition-[transform,box-shadow,border-color,opacity] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
        isFreeCenter
          ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-950 dark:text-amber-100 border border-amber-300 dark:border-amber-600/60 shadow-xs'
          : isClaimed
            ? `shadow-sm border border-black/15 ${
                readOnly
                  ? 'cursor-default'
                  : isOwnClaim || editMode || cellMode === 'shared'
                    ? 'cursor-pointer active:scale-[0.97]'
                    : 'cursor-pointer'
              }`
            : `bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 ${
                readOnly
                  ? 'cursor-default'
                  : 'hover:border-slate-400 dark:hover:border-slate-500 hover:shadow-xs active:scale-[0.97] cursor-pointer'
              }`
      } ${editMode ? 'ring-2 ring-dashed ring-[#1D4ED8]/75 cursor-pointer' : ''} ${
        isWinningCell && !editMode ? 'ring-2 ring-amber-400 ring-offset-1 shadow-sm' : ''
      } ${
        isAlmostWinning && !isWinningCell && !editMode
          ? 'ring-2 ring-dashed ring-amber-500/90 ring-offset-1'
          : ''
      } ${
        isHighlighted && !editMode
          ? 'ring-2 ring-[#1D4ED8] ring-offset-2 scale-[1.02] shadow-md z-10'
          : ''
      } ${disabled && !readOnly ? 'opacity-70 cursor-not-allowed' : ''}`}
    >
      {/* Bandes de couleur en mode partagé (2 joueurs ou plus sur la même case) */}
      {isSharedMulti && (
        <span aria-hidden="true" className="absolute inset-0 flex">
          {resolvedClaims.map((entry) => {
            const bandColor = entry.player?.color ?? '#334155';
            const bandContrast = getContrastTextColor(bandColor);
            return (
              <span
                key={entry.claim.playerId}
                className="flex-1 h-full border-r last:border-r-0 border-white/30"
                style={{
                  backgroundColor: bandColor,
                  backgroundImage: entry.isPending
                    ? getHatchBackground(bandContrast === '#FFFFFF')
                    : undefined,
                }}
              />
            );
          })}
        </span>
      )}

      {/* Indicateur motif gagnant */}
      {isWinningCell && !editMode && (
        <span
          aria-hidden="true"
          title="Case appartenant à un motif gagnant"
          className="absolute top-0.5 left-0.5 sm:top-1 sm:left-1 z-20 w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full bg-amber-400 text-amber-950 flex items-center justify-center shadow-xs"
        >
          <Trophy className="w-2 h-2 sm:w-2.5 sm:h-2.5" />
        </span>
      )}

      {/* Mode daltonien : pastille d'initiales à fort contraste sur les cases cochées */}
      {colorblindMode && singleEntry && !isSharedMulti && !editMode && (
        <span
          aria-hidden="true"
          style={{ fontSize: `${Math.max(7.5, metaSizePx)}px` }}
          className="absolute top-0.5 right-0.5 sm:top-1 sm:right-1 z-20 px-1 py-0.5 rounded-md bg-slate-950 text-white border border-white/75 font-mono font-extrabold leading-none tracking-tight shadow-xs"
        >
          {singleEntry.initials}
        </span>
      )}

      {/* Icône édition rapide admin */}
      {editMode && (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1 z-20 w-5 h-5 rounded-md bg-slate-900/85 text-white flex items-center justify-center"
        >
          <Pencil className="w-3 h-3" />
        </span>
      )}

      {/* Étiquette "En attente" pour une case unique hachurée */}
      {singleEntry?.isPending && !editMode && !colorblindMode && (
        <span
          style={{ fontSize: `${Math.max(7, metaSizePx - 0.5)}px` }}
          className="relative z-10 self-end inline-flex items-center gap-0.5 px-1 py-0.5 rounded-md bg-slate-950/75 text-white font-semibold leading-none"
        >
          <Clock className="w-2.5 h-2.5 shrink-0" />
          {!isCompact && 'En attente'}
        </span>
      )}

      {/* Corps principal : emoji + texte */}
      <div
        className={`relative z-10 flex-1 w-full flex flex-col items-center justify-center text-center overflow-hidden gap-0.5 ${
          isSharedMulti ? 'px-0.5 py-0.5' : ''
        }`}
      >
        <div
          className={`max-w-full flex flex-col items-center justify-center gap-0.5 ${
            isSharedMulti
              ? 'rounded-lg bg-white/92 dark:bg-slate-950/90 text-slate-950 dark:text-slate-100 px-1 py-0.5 shadow-xs backdrop-blur-[2px]'
              : ''
          }`}
        >
          {cell.emoji && (
            <span style={{ fontSize: `${emojiSizePx}px`, lineHeight: 1 }} aria-hidden="true">
              {cell.emoji}
            </span>
          )}
          <span
            style={{ fontSize: `${fontSizePx}px`, lineHeight: 1.12 }}
            className="font-semibold break-words [overflow-wrap:anywhere] line-clamp-4"
          >
            {cell.text}
          </span>
        </div>
      </div>

      {/* Pied de case : Libre / 1 joueur / plusieurs joueurs (selon préférences pseudo & heure) */}
      {isFreeCenter ? (
        <div
          style={{ fontSize: `${metaSizePx}px` }}
          className="relative z-10 w-full pt-0.5 text-center font-semibold text-amber-800 dark:text-amber-200 border-t border-amber-300/70 leading-none truncate"
        >
          Libre
        </div>
      ) : singleEntry && (showPseudo || showTime) ? (
        <div
          style={{ fontSize: `${metaSizePx}px` }}
          className="relative z-10 w-full pt-0.5 flex items-center justify-between gap-0.5 border-t border-current/20 leading-none"
        >
          {showPseudo && (
            <span className="font-bold truncate">
              {singleEntry.player?.pseudo ?? 'Joueur'}
            </span>
          )}
          {showTime && (
            <span className="font-mono tabular-nums shrink-0 opacity-90 ml-auto">
              {singleEntry.isPending
                ? isCompact
                  ? '…'
                  : 'attente'
                : singleEntry.timeLabel}
            </span>
          )}
        </div>
      ) : isSharedMulti && (showPseudo || showTime || colorblindMode) ? (
        <div
          style={{ fontSize: `${Math.max(6.8, metaSizePx - 0.5)}px` }}
          className="relative z-10 w-full rounded-md bg-slate-950/80 text-white px-1 py-0.5 flex flex-col gap-0.5 leading-tight"
        >
          {resolvedClaims.slice(0, isCompact ? 2 : 3).map((entry) => (
            <div key={entry.claim.playerId} className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-0.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full shrink-0 border border-white/60"
                  style={{ backgroundColor: entry.player?.color ?? '#64748B' }}
                />
                {colorblindMode && (
                  <span className="font-mono font-extrabold text-[0.95em] shrink-0">
                    {entry.initials}
                  </span>
                )}
                {showPseudo && (
                  <span className="font-semibold truncate">
                    {entry.player?.pseudo ?? 'Joueur'}
                  </span>
                )}
              </span>
              {showTime && (
                <span className="font-mono tabular-nums shrink-0 opacity-90 ml-auto">
                  {entry.isPending ? '…' : entry.timeLabel}
                </span>
              )}
            </div>
          ))}
          {resolvedClaims.length > (isCompact ? 2 : 3) && (
            <div className="text-center font-semibold opacity-85">
              +{resolvedClaims.length - (isCompact ? 2 : 3)}
            </div>
          )}
        </div>
      ) : (
        <div className="h-0.5 sm:h-1.5" aria-hidden="true" />
      )}

      {pending && (
        <span
          aria-hidden="true"
          className="absolute inset-0 z-30 bg-white/45 dark:bg-slate-950/45 flex items-center justify-center"
        >
          <span className="w-4 h-4 rounded-full border-2 border-slate-900 dark:border-white border-t-transparent animate-spin" />
        </span>
      )}
    </button>
  );
}
