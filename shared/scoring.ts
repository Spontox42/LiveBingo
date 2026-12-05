import type {
  CellClaim,
  GridSize,
  RoomCell,
  RoomEvent,
  RoomRound,
  RoomSettings,
  WinningPatternsConfig,
} from './types.ts';

export type PatternKind = 'line' | 'column' | 'diagonal' | 'four_corners' | 'full_card';

export interface PatternDefinition {
  id: string;
  kind: PatternKind;
  label: string;
  cellIndices: number[];
}

export interface CompletedPattern {
  id: string;
  kind: PatternKind;
  label: string;
  cellIndices: number[];
  /** Joueur qui a complété le motif et reçoit le bonus (+3 par défaut) */
  completedByPlayerId: string | null;
  /** Horodatage UTC ISO de complétion du motif */
  completedAt: string | null;
  /** En mode individuel, identifiant du joueur propriétaire du motif */
  ownerPlayerId: string | null;
}

export interface AlmostCompletedPattern {
  id: string;
  kind: PatternKind;
  label: string;
  missingCellIndex: number;
  ownerPlayerId: string | null;
}

export interface PlayerScoreSummary {
  playerId: string;
  approvedCells: number;
  pendingCells: number;
  completedPatterns: number;
  points: number;
  /** Meilleure progression (ratio 0..1) vers un motif actif */
  bestPatternProgress: number;
}

export interface RoundScoringSummary {
  patterns: PatternDefinition[];
  completedPatterns: CompletedPattern[];
  almostCompletedPatterns: AlmostCompletedPattern[];
  /** Indices de cases appartenant à au moins un motif complété */
  winningCellIndices: Set<number>;
  /** Indices de cases manquantes sur un motif à 1 case de la victoire */
  almostWinningCellIndices: Set<number>;
  scoresByPlayer: Map<string, PlayerScoreSummary>;
}

export function isApprovedClaim(claim: CellClaim): boolean {
  return claim.status !== 'pending';
}

export function isPendingClaim(claim: CellClaim): boolean {
  return claim.status === 'pending';
}

/**
 * Construit la liste exhaustive des motifs gagnants activés pour une grille size × size.
 */
export function buildEnabledPatterns(
  size: GridSize,
  config: WinningPatternsConfig
): PatternDefinition[] {
  const list: PatternDefinition[] = [];

  if (config.lines) {
    for (let r = 0; r < size; r += 1) {
      const indices: number[] = [];
      for (let c = 0; c < size; c += 1) {
        indices.push(r * size + c);
      }
      list.push({
        id: `line-${r}`,
        kind: 'line',
        label: `Ligne ${r + 1}`,
        cellIndices: indices,
      });
    }
  }

  if (config.columns) {
    for (let c = 0; c < size; c += 1) {
      const indices: number[] = [];
      for (let r = 0; r < size; r += 1) {
        indices.push(r * size + c);
      }
      list.push({
        id: `col-${c}`,
        kind: 'column',
        label: `Colonne ${c + 1}`,
        cellIndices: indices,
      });
    }
  }

  if (config.diagonals) {
    const mainDiag: number[] = [];
    const antiDiag: number[] = [];
    for (let i = 0; i < size; i += 1) {
      mainDiag.push(i * size + i);
      antiDiag.push(i * size + (size - 1 - i));
    }
    list.push({
      id: 'diag-main',
      kind: 'diagonal',
      label: 'Diagonale ↘',
      cellIndices: mainDiag,
    });
    list.push({
      id: 'diag-anti',
      kind: 'diagonal',
      label: 'Diagonale ↙',
      cellIndices: antiDiag,
    });
  }

  if (config.fourCorners) {
    list.push({
      id: 'four-corners',
      kind: 'four_corners',
      label: 'Quatre coins',
      cellIndices: [0, size - 1, (size - 1) * size, size * size - 1],
    });
  }

  if (config.fullCard) {
    list.push({
      id: 'full-card',
      kind: 'full_card',
      label: 'Carton plein',
      cellIndices: Array.from({ length: size * size }, (_, i) => i),
    });
  }

  return list;
}

function getEarliestApprovedClaim(cell: RoomCell): CellClaim | null {
  let earliest: CellClaim | null = null;
  for (const claim of cell.claims) {
    if (!isApprovedClaim(claim)) continue;
    if (!earliest || claim.at < earliest.at) {
      earliest = claim;
    }
  }
  return earliest;
}

/**
 * Calcule de façon pure et déterministe les motifs complétés et les scores
 * de la manche courante (recalcul complet après chaque validation, approbation ou annulation).
 */
export function computeRoundScoring(
  round: RoomRound | null | undefined,
  size: GridSize,
  settings: RoomSettings,
  playerIds: readonly string[]
): RoundScoringSummary {
  const patterns = buildEnabledPatterns(size, settings.patterns);
  const scoresByPlayer = new Map<string, PlayerScoreSummary>();

  const ensureScore = (playerId: string): PlayerScoreSummary => {
    let entry = scoresByPlayer.get(playerId);
    if (!entry) {
      entry = {
        playerId,
        approvedCells: 0,
        pendingCells: 0,
        completedPatterns: 0,
        points: 0,
        bestPatternProgress: 0,
      };
      scoresByPlayer.set(playerId, entry);
    }
    return entry;
  };

  for (const id of playerIds) {
    ensureScore(id);
  }

  const completedPatterns: CompletedPattern[] = [];
  const almostCompletedPatterns: AlmostCompletedPattern[] = [];
  const winningCellIndices = new Set<number>();
  const almostWinningCellIndices = new Set<number>();

  if (!round || round.cells.length < size * size) {
    return {
      patterns,
      completedPatterns,
      almostCompletedPatterns,
      winningCellIndices,
      almostWinningCellIndices,
      scoresByPlayer,
    };
  }

  // 1. Compte les cases approuvées et en attente par joueur
  const approvedCellsByPlayer = new Map<string, Map<number, CellClaim>>();

  for (let idx = 0; idx < round.cells.length; idx += 1) {
    const cell = round.cells[idx];
    if (cell.isFreeCenter) continue;
    for (const claim of cell.claims) {
      const summary = ensureScore(claim.playerId);
      if (isPendingClaim(claim)) {
        summary.pendingCells += 1;
      } else {
        summary.approvedCells += 1;
        let playerMap = approvedCellsByPlayer.get(claim.playerId);
        if (!playerMap) {
          playerMap = new Map();
          approvedCellsByPlayer.set(claim.playerId, playerMap);
        }
        playerMap.set(idx, claim);
      }
    }
  }

  // 2. Évaluation des motifs gagnants
  if (settings.victoryMode === 'collective') {
    // Chaque case est satisfaite si case centrale libre OU >= 1 validation approuvée
    const cellEarliestClaim = round.cells.map((cell) =>
      cell.isFreeCenter ? null : getEarliestApprovedClaim(cell)
    );

    for (const pattern of patterns) {
      let satisfiedCount = 0;
      let latestClaim: CellClaim | null = null;
      let missingIdx: number | null = null;

      for (const idx of pattern.cellIndices) {
        const cell = round.cells[idx];
        if (!cell) continue;
        if (cell.isFreeCenter) {
          satisfiedCount += 1;
          continue;
        }
        const claim = cellEarliestClaim[idx];
        if (claim) {
          satisfiedCount += 1;
          if (!latestClaim || claim.at >= latestClaim.at) {
            latestClaim = claim;
          }
        } else {
          missingIdx = idx;
        }
      }

      if (satisfiedCount === pattern.cellIndices.length) {
        const completerId = latestClaim?.playerId ?? null;
        completedPatterns.push({
          id: pattern.id,
          kind: pattern.kind,
          label: pattern.label,
          cellIndices: pattern.cellIndices,
          completedByPlayerId: completerId,
          completedAt: latestClaim?.at ?? null,
          ownerPlayerId: null,
        });
        for (const idx of pattern.cellIndices) {
          winningCellIndices.add(idx);
        }
        if (completerId) {
          ensureScore(completerId).completedPatterns += 1;
        }
      } else if (
        satisfiedCount === pattern.cellIndices.length - 1 &&
        missingIdx !== null
      ) {
        almostCompletedPatterns.push({
          id: pattern.id,
          kind: pattern.kind,
          label: pattern.label,
          missingCellIndex: missingIdx,
          ownerPlayerId: null,
        });
        almostWinningCellIndices.add(missingIdx);
      }
    }

    // Progression collective globale reflétée pour tous les joueurs
    let bestCollectiveRatio = 0;
    for (const pattern of patterns) {
      let count = 0;
      for (const idx of pattern.cellIndices) {
        const cell = round.cells[idx];
        if (cell?.isFreeCenter || cellEarliestClaim[idx]) count += 1;
      }
      bestCollectiveRatio = Math.max(bestCollectiveRatio, count / pattern.cellIndices.length);
    }
    for (const summary of scoresByPlayer.values()) {
      summary.bestPatternProgress = bestCollectiveRatio;
    }
  } else {
    // Mode individuel : chaque joueur doit remplir le motif lui-même (case centrale libre incluse)
    const allPlayerIds = Array.from(scoresByPlayer.keys());

    for (const playerId of allPlayerIds) {
      const owned = approvedCellsByPlayer.get(playerId) ?? new Map<number, CellClaim>();
      let bestRatio = 0;

      for (const pattern of patterns) {
        let count = 0;
        let latestClaim: CellClaim | null = null;
        let missingIdx: number | null = null;

        for (const idx of pattern.cellIndices) {
          const cell = round.cells[idx];
          if (!cell) continue;
          if (cell.isFreeCenter) {
            count += 1;
            continue;
          }
          const claim = owned.get(idx);
          if (claim) {
            count += 1;
            if (!latestClaim || claim.at >= latestClaim.at) {
              latestClaim = claim;
            }
          } else {
            missingIdx = idx;
          }
        }

        bestRatio = Math.max(bestRatio, count / pattern.cellIndices.length);

        if (count === pattern.cellIndices.length) {
          completedPatterns.push({
            id: `${pattern.id}:${playerId}`,
            kind: pattern.kind,
            label: pattern.label,
            cellIndices: pattern.cellIndices,
            completedByPlayerId: playerId,
            completedAt: latestClaim?.at ?? null,
            ownerPlayerId: playerId,
          });
          for (const idx of pattern.cellIndices) {
            winningCellIndices.add(idx);
          }
          ensureScore(playerId).completedPatterns += 1;
        } else if (count === pattern.cellIndices.length - 1 && missingIdx !== null) {
          almostCompletedPatterns.push({
            id: `${pattern.id}:${playerId}`,
            kind: pattern.kind,
            label: pattern.label,
            missingCellIndex: missingIdx,
            ownerPlayerId: playerId,
          });
          almostWinningCellIndices.add(missingIdx);
        }
      }

      ensureScore(playerId).bestPatternProgress = bestRatio;
    }
  }

  // 3. Calcul final des points (1 par case + 3 par motif complété par défaut)
  for (const summary of scoresByPlayer.values()) {
    summary.points =
      summary.approvedCells * settings.pointsPerCell +
      summary.completedPatterns * settings.pointsPerPattern;
  }

  return {
    patterns,
    completedPatterns,
    almostCompletedPatterns,
    winningCellIndices,
    almostWinningCellIndices,
    scoresByPlayer,
  };
}

export interface RoundStatistics {
  firstValidation: {
    playerId: string;
    cellIndex: number;
    at: string;
  } | null;
  mostActivePlayer: {
    playerId: string;
    actionCount: number;
  } | null;
  totalActions: number;
  replayEvents: RoomEvent[];
}

/**
 * Calcule les statistiques de résultats (première validation, joueur le plus actif)
 * et extrait la chronologie des événements de grille pour la relecture animée d'une manche.
 */
export function computeRoundStatistics(
  roundNumber: number,
  events: readonly RoomEvent[]
): RoundStatistics {
  const roundEvents = events
    .filter((ev) => ev.round === roundNumber)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  let firstValidation: RoundStatistics['firstValidation'] = null;
  const actionsByPlayer = new Map<string, number>();
  const replayEvents: RoomEvent[] = [];

  for (const ev of roundEvents) {
    const isValidation = ev.type === 'cell_claimed' || ev.type === 'cell_claim_approved';
    const isGridAction =
      isValidation || ev.type === 'cell_unclaimed' || ev.type === 'cell_claim_rejected';

    if (isValidation && ev.playerId && ev.cellIndex !== null && !firstValidation) {
      firstValidation = {
        playerId: ev.playerId,
        cellIndex: ev.cellIndex,
        at: ev.at,
      };
    }

    if (isGridAction && ev.cellIndex !== null) {
      replayEvents.push(ev);
      if (ev.playerId && (isValidation || ev.type === 'cell_unclaimed')) {
        actionsByPlayer.set(ev.playerId, (actionsByPlayer.get(ev.playerId) ?? 0) + 1);
      }
    }
  }

  let mostActivePlayer: RoundStatistics['mostActivePlayer'] = null;
  for (const [playerId, actionCount] of actionsByPlayer.entries()) {
    if (!mostActivePlayer || actionCount > mostActivePlayer.actionCount) {
      mostActivePlayer = { playerId, actionCount };
    }
  }

  return {
    firstValidation,
    mostActivePlayer,
    totalActions: replayEvents.length,
    replayEvents,
  };
}
