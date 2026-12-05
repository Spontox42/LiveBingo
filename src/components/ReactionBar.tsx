import { REACTION_EMOJIS, type ReactionEmoji } from '../../shared/protocol.ts';

export interface FloatingReactionItem {
  id: string;
  emoji: string;
  pseudo: string;
  color: string;
  offsetPercent: number;
}

export interface ReactionBarProps {
  disabled: boolean;
  coolingDown: boolean;
  onSend: (emoji: ReactionEmoji) => void;
}

export function ReactionBar({ disabled, coolingDown, onSend }: ReactionBarProps) {
  return (
    <div
      className="flex items-center justify-between gap-2 rounded-xl bg-white border border-slate-200 px-3 py-1.5"
      aria-label="Réactions rapides"
    >
      <span className="text-xs font-medium text-slate-500 hidden sm:inline whitespace-nowrap">
        Réagir :
      </span>
      <div className="flex items-center justify-between sm:justify-start gap-1 flex-1 sm:flex-initial">
        {REACTION_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            disabled={disabled || coolingDown}
            onClick={() => onSend(emoji)}
            aria-label={`Envoyer la réaction ${emoji}`}
            className={`min-h-[40px] min-w-[40px] rounded-lg text-lg flex items-center justify-center transition-transform duration-150 hover:bg-slate-100 active:scale-90 focus-visible:outline-2 focus-visible:outline-[#1D4ED8] ${
              disabled || coolingDown ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            <span aria-hidden="true">{emoji}</span>
          </button>
        ))}
      </div>
      {coolingDown && (
        <span className="text-[11px] font-mono text-slate-400 shrink-0 hidden sm:inline">
          1/s
        </span>
      )}
    </div>
  );
}

export function FloatingReactionsOverlay({
  reactions,
}: {
  reactions: readonly FloatingReactionItem[];
}) {
  if (reactions.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-label="Réactions des joueurs"
      className="pointer-events-none absolute inset-x-0 bottom-2 z-30 h-36 overflow-hidden"
    >
      {reactions.map((item) => (
        <div
          key={item.id}
          style={{ left: `${item.offsetPercent}%` }}
          className="animate-bingo-reaction absolute bottom-0 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-white/95 border border-slate-200 shadow-md px-2.5 py-1"
        >
          <span className="text-lg leading-none" aria-hidden="true">
            {item.emoji}
          </span>
          <span
            aria-hidden="true"
            className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/15"
            style={{ backgroundColor: item.color }}
          />
          <span className="text-xs font-semibold text-slate-800 max-w-[90px] truncate">
            {item.pseudo}
          </span>
        </div>
      ))}
    </div>
  );
}
