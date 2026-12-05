export type RoomStatus = 'waiting' | 'active' | 'paused' | 'finished';

export type GridSize = 3 | 4 | 5 | 6;

export type CellMode = 'exclusive' | 'shared';

export type CancelPolicy = 'author_and_admin' | 'admin_only' | 'everyone';

export type VictoryMode = 'collective' | 'individual';

export type TimeDisplayMode = 'clock' | 'relative' | 'since_start';

export type ClaimStatus = 'approved' | 'pending';

export interface WinningPatternsConfig {
  lines: boolean;
  columns: boolean;
  diagonals: boolean;
  fourCorners: boolean;
  fullCard: boolean;
}

export interface RoomSettings {
  /** Étape 3 : mode de case exclusif (1 joueur) ou partagé (plusieurs joueurs) */
  cellMode: CellMode;
  /** Compatibilité interne : true quand cellMode === 'shared' */
  allowMultipleClaims: boolean;
  /** Maximum claims allowed on a single cell (1 en exclusif, 0 = illimité en partagé) */
  maxClaimsPerCell: number;
  /** Étape 3 : qui peut annuler une validation */
  cancelPolicy: CancelPolicy;
  /** Étape 3 : demander confirmation avant de valider une case */
  confirmBeforeClaim: boolean;
  /** Étape 3 : soumettre les validations à l'accord de l'admin */
  requireAdminApproval: boolean;
  /** Étape 3 : délai minimal en secondes entre deux validations d'un joueur */
  claimCooldownSeconds: number;
  /** Étape 3 : motifs gagnants activés */
  patterns: WinningPatternsConfig;
  /** Étape 3 : victoire collective ou individuelle */
  victoryMode: VictoryMode;
  /** Étape 3 : points par case validée */
  pointsPerCell: number;
  /** Étape 3 : points bonus au joueur qui complète un motif */
  pointsPerPattern: number;
  /** Étape 3 : format d'affichage de l'heure sur les cases */
  timeDisplayMode: TimeDisplayMode;
  /** Étape 2 : case centrale libre pour les tailles impaires (3x3, 5x5) */
  freeCenter: boolean;
  /** Étape 2 : nombre maximal de joueurs actifs (null = illimité) */
  maxPlayers: number | null;
  /** Étape 4 : alerte "plus qu'une case" avant de compléter un motif */
  oneCellLeftAlert: boolean;
  /** Reserved for Step 4/5: sound effects enabled by default */
  soundEnabled: boolean;
  /** Reserved for Step 5: TV display mode flag */
  tvModeEnabled: boolean;
}

export interface RoomTimer {
  /** Chronomètre affiché / activé */
  enabled: boolean;
  /** Durée facultative en secondes (null = chrono croissant, >0 = compte à rebours) */
  durationSeconds: number | null;
  /** Début de la manche courante (UTC ISO 8601) */
  startedAt: string | null;
  /** Début du segment actif en cours (null si en attente/pause/terminée) */
  runningSince: string | null;
  /** Temps déjà écoulé accumulé avant runningSince (en ms) */
  elapsedMs: number;
}

export interface CellClaim {
  playerId: string;
  /** Server UTC ISO 8601 timestamp */
  at: string;
  /** Étape 3 : 'approved' (défaut) ou 'pending' (en attente d'accord admin) */
  status?: ClaimStatus;
}

export interface GridProposal {
  text: string;
  emoji: string;
}

export interface RoomCell {
  text: string;
  emoji: string;
  /** True si case centrale libre (tailles impaires uniquement) */
  isFreeCenter?: boolean;
  claims: CellClaim[];
}

export interface RoomRound {
  round: number;
  cells: RoomCell[];
  startedAt?: string;
  endedAt?: string | null;
}

export type RoomEventType =
  | 'room_created'
  | 'player_joined'
  | 'player_updated'
  | 'player_renamed'
  | 'player_kicked'
  | 'cell_claimed'
  | 'cell_claim_pending'
  | 'cell_claim_approved'
  | 'cell_claim_rejected'
  | 'cell_unclaimed'
  | 'cell_edited'
  | 'round_started'
  | 'room_status_changed'
  | 'rules_updated'
  | 'room_updated';

export interface RoomEvent {
  id: string;
  round: number;
  type: RoomEventType;
  playerId: string | null;
  cellIndex: number | null;
  /** Server UTC ISO 8601 timestamp */
  at: string;
}

export interface StoredPlayer {
  id: string;
  pseudo: string;
  color: string;
  secretHash: string;
  /** Server UTC ISO 8601 timestamp */
  joinedAt: string;
  /** Server UTC ISO 8601 timestamp */
  lastSeenAt: string;
  /** True si exclu par l'administrateur */
  excluded?: boolean;
}

export interface PublicPlayer {
  id: string;
  pseudo: string;
  color: string;
  joinedAt: string;
  lastSeenAt: string;
  online: boolean;
  excluded?: boolean;
}

export interface RoomData {
  code: string;
  title: string;
  description?: string;
  size: GridSize;
  settings: RoomSettings;
  status: RoomStatus;
  timer?: RoomTimer;
  adminKeyHash: string;
  /** Identifiant appareil du créateur (permet la reconnexion automatique en tant qu'admin) */
  creatorPlayerId?: string | null;
  /** Hash du secret appareil du créateur (jamais exposé au client) */
  creatorSecretHash?: string | null;
  /** Hash du mot de passe facultatif de salle (null si aucun mot de passe) */
  passwordHash?: string | null;
  /** Réserve de propositions (>= nombre de cases pour tirage aléatoire / mélange) */
  pool?: GridProposal[];
  currentRound: number;
  createdAt: string;
  lastActivityAt: string;
  players: StoredPlayer[];
  rounds: RoomRound[];
  events: RoomEvent[];
}

export interface PublicRoomState {
  code: string;
  title: string;
  description: string;
  size: GridSize;
  settings: RoomSettings;
  status: RoomStatus;
  timer: RoomTimer;
  hasPassword: boolean;
  pool: GridProposal[];
  currentRound: number;
  createdAt: string;
  lastActivityAt: string;
  players: PublicPlayer[];
  rounds: RoomRound[];
  events: RoomEvent[];
}

export interface PublicRoomSummary {
  code: string;
  title: string;
  size: GridSize;
  status: RoomStatus;
  hasPassword: boolean;
  playerCount: number;
  maxPlayers: number | null;
  onlineCount: number;
  currentRound: number;
  lastActivityAt: string;
}

export interface DriveAppProperties {
  roomCode: string;
  status: RoomStatus;
  lastActivityAt: string;
  title?: string;
  size?: string;
  hasPassword?: '0' | '1';
  playerCount?: string;
  maxPlayers?: string;
  currentRound?: string;
  creatorPlayerId?: string;
}

export interface ExportedGridJson {
  format: 'bingo-live-grid';
  version: 1;
  title: string;
  description: string;
  size: GridSize;
  freeCenter: boolean;
  cells: GridProposal[];
  pool: GridProposal[];
}

export const DEFAULT_WINNING_PATTERNS: WinningPatternsConfig = {
  lines: true,
  columns: true,
  diagonals: true,
  fourCorners: false,
  fullCard: true,
};

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  cellMode: 'exclusive',
  allowMultipleClaims: false,
  maxClaimsPerCell: 1,
  cancelPolicy: 'author_and_admin',
  confirmBeforeClaim: false,
  requireAdminApproval: false,
  claimCooldownSeconds: 0,
  patterns: { ...DEFAULT_WINNING_PATTERNS },
  victoryMode: 'collective',
  pointsPerCell: 1,
  pointsPerPattern: 3,
  timeDisplayMode: 'clock',
  freeCenter: false,
  maxPlayers: null,
  oneCellLeftAlert: true,
  soundEnabled: true,
  tvModeEnabled: false,
};

export function createDefaultTimer(nowIso: string, active = true): RoomTimer {
  return {
    enabled: false,
    durationSeconds: null,
    startedAt: active ? nowIso : null,
    runningSince: active ? nowIso : null,
    elapsedMs: 0,
  };
}
