import {
  CELL_EMOJI_MAX_LENGTH,
  CELL_TEXT_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  getCenterCellIndex,
  isValidGridSize,
  MAX_POOL_ITEMS,
  TITLE_MAX_LENGTH,
} from './protocol.ts';
import type { ExportedGridJson, GridProposal, GridSize, RoomCell } from './types.ts';

export const DEFAULT_FREE_CENTER_TEXT = 'Case libre';
export const DEFAULT_FREE_CENTER_EMOJI = '⭐';

export const QUICK_EMOJIS = [
  '⭐',
  '🎯',
  '🔥',
  '🎉',
  '😂',
  '🎵',
  '☕',
  '🍕',
  '🍻',
  '📱',
  '💬',
  '🎬',
  '🏆',
  '💡',
  '⚡',
  '👀',
] as const;

/**
 * Extrait un éventuel emoji en début de ligne (ex: "🎵 Chanson chantée faux" -> { emoji: "🎵", text: "Chanson chantée faux" }).
 */
export function parseLineToProposal(rawLine: string): GridProposal | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  const emojiMatch = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s+(.+)$/u.exec(
    trimmed
  );
  if (emojiMatch) {
    return {
      emoji: emojiMatch[1].slice(0, CELL_EMOJI_MAX_LENGTH),
      text: emojiMatch[2].trim().slice(0, CELL_TEXT_MAX_LENGTH),
    };
  }

  return {
    emoji: '',
    text: trimmed.slice(0, CELL_TEXT_MAX_LENGTH),
  };
}

export function parseListTextToProposals(raw: string): GridProposal[] {
  const result: GridProposal[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const parsed = parseLineToProposal(line);
    if (parsed && parsed.text.length > 0) {
      result.push(parsed);
      if (result.length >= MAX_POOL_ITEMS) break;
    }
  }
  return result;
}

export function sanitizeProposal(raw: { text?: unknown; emoji?: unknown }): GridProposal {
  const text = typeof raw?.text === 'string' ? raw.text.trim().slice(0, CELL_TEXT_MAX_LENGTH) : '';
  const emoji =
    typeof raw?.emoji === 'string' ? raw.emoji.trim().slice(0, CELL_EMOJI_MAX_LENGTH) : '';
  return { text, emoji };
}

/**
 * Mélange Fisher-Yates non destructif.
 */
export function shuffleArray<T>(items: readonly T[], randomFn: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(randomFn() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Construit un tableau de `size * size` cases en respectant la case centrale libre (si taille impaire).
 */
export function buildGridFromProposals(
  size: GridSize,
  freeCenter: boolean,
  proposals: readonly GridProposal[],
  options?: {
    freeCenterCell?: GridProposal;
    shuffle?: boolean;
    randomFn?: () => number;
  }
): GridProposal[] {
  const total = size * size;
  const centerIdx = freeCenter && size % 2 === 1 ? getCenterCellIndex(size) : null;
  const source = options?.shuffle ? shuffleArray(proposals, options.randomFn) : [...proposals];

  const cells: GridProposal[] = [];
  let cursor = 0;

  for (let i = 0; i < total; i += 1) {
    if (centerIdx !== null && i === centerIdx) {
      cells.push(
        options?.freeCenterCell ?? {
          text: DEFAULT_FREE_CENTER_TEXT,
          emoji: DEFAULT_FREE_CENTER_EMOJI,
        }
      );
      continue;
    }

    const item = source[cursor];
    cursor += 1;
    cells.push(item ? { text: item.text, emoji: item.emoji } : { text: '', emoji: '' });
  }

  return cells;
}

/**
 * Redimensionne un tableau de cases existant vers une nouvelle taille en préservant le contenu
 * et en repositionnant correctement la case centrale libre si activée.
 */
export function resizeCellsPreservingContent(
  currentCells: readonly GridProposal[],
  currentSize: GridSize,
  currentFreeCenter: boolean,
  nextSize: GridSize,
  nextFreeCenter: boolean
): GridProposal[] {
  const prevCenterIdx =
    currentFreeCenter && currentSize % 2 === 1 ? getCenterCellIndex(currentSize) : null;
  const prevCenterCell =
    prevCenterIdx !== null && currentCells[prevCenterIdx]
      ? currentCells[prevCenterIdx]
      : { text: DEFAULT_FREE_CENTER_TEXT, emoji: DEFAULT_FREE_CENTER_EMOJI };

  const nonCenterItems = currentCells.filter((_, idx) => idx !== prevCenterIdx);
  return buildGridFromProposals(nextSize, nextFreeCenter, nonCenterItems, {
    freeCenterCell: prevCenterCell,
    shuffle: false,
  });
}

/**
 * Convertit des propositions en RoomCell prêtes pour une manche serveur.
 */
export function proposalsToRoomCells(
  size: GridSize,
  freeCenter: boolean,
  proposals: readonly GridProposal[]
): RoomCell[] {
  const effectiveFreeCenter = freeCenter && size % 2 === 1;
  const centerIdx = effectiveFreeCenter ? getCenterCellIndex(size) : null;

  return proposals.slice(0, size * size).map((item, idx) => {
    const isFree = centerIdx !== null && idx === centerIdx;
    return {
      text: item.text || (isFree ? DEFAULT_FREE_CENTER_TEXT : ''),
      emoji: item.emoji || (isFree ? DEFAULT_FREE_CENTER_EMOJI : ''),
      isFreeCenter: isFree,
      claims: [],
    };
  });
}

export function createExportedGridJson(input: {
  title: string;
  description: string;
  size: GridSize;
  freeCenter: boolean;
  cells: readonly GridProposal[];
  pool: readonly GridProposal[];
}): ExportedGridJson {
  return {
    format: 'bingo-live-grid',
    version: 1,
    title: input.title.trim().slice(0, TITLE_MAX_LENGTH),
    description: input.description.trim().slice(0, DESCRIPTION_MAX_LENGTH),
    size: input.size,
    freeCenter: input.size % 2 === 1 ? Boolean(input.freeCenter) : false,
    cells: input.cells.slice(0, input.size * input.size).map((c) => sanitizeProposal(c)),
    pool: input.pool.slice(0, MAX_POOL_ITEMS).map((p) => sanitizeProposal(p)),
  };
}

export type ParseExportedGridResult =
  | { ok: true; data: ExportedGridJson }
  | { ok: false; error: string };

/**
 * Valide et assainit un JSON importé (fichier ou texte collé).
 */
export function parseExportedGridJson(rawText: string): ParseExportedGridResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Le fichier JSON est invalide ou mal formé.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Le JSON doit contenir un objet de grille.' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.format !== undefined && obj.format !== 'bingo-live-grid') {
    return { ok: false, error: 'Format JSON non reconnu (attendu : bingo-live-grid).' };
  }

  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, TITLE_MAX_LENGTH) : '';
  if (title.length < 1) {
    return { ok: false, error: 'Le JSON doit contenir un titre valide.' };
  }

  const description =
    typeof obj.description === 'string'
      ? obj.description.trim().slice(0, DESCRIPTION_MAX_LENGTH)
      : '';

  const size = isValidGridSize(obj.size) ? obj.size : 5;
  const freeCenter = size % 2 === 1 ? Boolean(obj.freeCenter) : false;

  const rawCells = Array.isArray(obj.cells) ? obj.cells : [];
  const rawPool = Array.isArray(obj.pool) ? obj.pool : [];

  const sanitizedCells: GridProposal[] = rawCells
    .slice(0, size * size)
    .map((item) =>
      typeof item === 'string'
        ? sanitizeProposal({ text: item })
        : sanitizeProposal((item ?? {}) as { text?: unknown; emoji?: unknown })
    );

  const sanitizedPool: GridProposal[] = rawPool
    .slice(0, MAX_POOL_ITEMS)
    .map((item) =>
      typeof item === 'string'
        ? sanitizeProposal({ text: item })
        : sanitizeProposal((item ?? {}) as { text?: unknown; emoji?: unknown })
    )
    .filter((p) => p.text.length > 0);

  const needed = size * size;
  let finalCells = sanitizedCells;
  if (finalCells.length < needed && sanitizedPool.length > 0) {
    finalCells = buildGridFromProposals(size, freeCenter, sanitizedPool, { shuffle: false });
  } else {
    while (finalCells.length < needed) {
      finalCells.push({ text: '', emoji: '' });
    }
  }

  if (freeCenter) {
    const centerIdx = getCenterCellIndex(size);
    if (centerIdx !== null && !finalCells[centerIdx]?.text) {
      finalCells[centerIdx] = {
        text: DEFAULT_FREE_CENTER_TEXT,
        emoji: DEFAULT_FREE_CENTER_EMOJI,
      };
    }
  }

  return {
    ok: true,
    data: {
      format: 'bingo-live-grid',
      version: 1,
      title,
      description,
      size,
      freeCenter,
      cells: finalCells,
      pool: sanitizedPool,
    },
  };
}
