import type {
  CancelPolicy,
  CellClaim,
  CellMode,
  GridProposal,
  GridSize,
  PublicPlayer,
  PublicRoomState,
  RoomCell,
  RoomEvent,
  RoomStatus,
  TimeDisplayMode,
  VictoryMode,
  WinningPatternsConfig,
} from './types.ts';

/**
 * Version du protocole Socket.IO.
 * Le client l'envoie dans socket.auth.protocolVersion à la connexion.
 * Le serveur refuse tout client dont la version est inférieure à MIN_PROTOCOL_VERSION.
 */
export const PROTOCOL_VERSION = 5;
export const MIN_PROTOCOL_VERSION = 5;
export const OUTDATED_CLIENT_MESSAGE = "Mettez l'application à jour";

export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PSEUDO_MIN_LENGTH = 2;
export const PSEUDO_MAX_LENGTH = 20;
export const TITLE_MAX_LENGTH = 80;
export const DESCRIPTION_MAX_LENGTH = 280;
export const CELL_TEXT_MAX_LENGTH = 120;
export const CELL_EMOJI_MAX_LENGTH = 8;
export const MAX_POOL_ITEMS = 250;
export const MIN_GRID_SIZE: GridSize = 3;
export const MAX_GRID_SIZE: GridSize = 6;
export const VALID_GRID_SIZES: readonly GridSize[] = [3, 4, 5, 6] as const;
export const MIN_MAX_PLAYERS = 2;
export const MAX_MAX_PLAYERS = 200;
export const ROOM_PASSWORD_MAX_LENGTH = 64;
export const MAX_COOLDOWN_SECONDS = 3600;
export const MAX_POINTS_VALUE = 100;
export const MAX_TIMER_DURATION_SECONDS = 86400;
export const PRESENCE_PING_INTERVAL_MS = 60_000;
export const PRESENCE_ACTIVE_WINDOW_MS = 120_000;
export const REACTION_COOLDOWN_MS = 1_000;
export const REACTION_EMOJIS = ['👏', '🔥', '😂', '😱', '🎉', '👀'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export interface CuratedColor {
  name: string;
  hex: string;
}

export const CURATED_PLAYER_COLORS: readonly CuratedColor[] = [
  { name: 'Rouge carmin', hex: '#DC2626' },
  { name: 'Orange vif', hex: '#EA580C' },
  { name: 'Ambre doré', hex: '#D97706' },
  { name: 'Jaune soleil', hex: '#EAB308' },
  { name: 'Vert pomme', hex: '#65A30D' },
  { name: 'Émeraude', hex: '#059669' },
  { name: 'Turquoise', hex: '#0D9488' },
  { name: 'Bleu azur', hex: '#0284C7' },
  { name: 'Bleu cobalt', hex: '#2563EB' },
  { name: 'Indigo', hex: '#4F46E5' },
  { name: 'Violet', hex: '#9333EA' },
  { name: 'Magenta', hex: '#DB2777' },
] as const;

export type ProtocolErrorCode =
  | 'OUTDATED_CLIENT'
  | 'STORAGE_NOT_CONFIGURED'
  | 'STORAGE_ERROR'
  | 'STORAGE_CONFLICT'
  | 'ROOM_NOT_FOUND'
  | 'INVALID_PAYLOAD'
  | 'PSEUDO_TAKEN'
  | 'PLAYER_NOT_FOUND'
  | 'UNAUTHORIZED_PLAYER'
  | 'UNAUTHORIZED_ADMIN'
  | 'PLAYER_EXCLUDED'
  | 'ROOM_FULL'
  | 'INVALID_PASSWORD'
  | 'CELL_FREE_CENTER'
  | 'CELL_ALREADY_CLAIMED'
  | 'CELL_PENDING_APPROVAL'
  | 'CELL_NOT_CLAIMED_BY_YOU'
  | 'CANCEL_NOT_ALLOWED'
  | 'COOLDOWN_ACTIVE'
  | 'CLAIM_NOT_FOUND'
  | 'CONFIRMATION_REQUIRED'
  | 'ROOM_NOT_ACTIVE'
  | 'RATE_LIMITED';

export interface AckError {
  ok: false;
  code: ProtocolErrorCode;
  error: string;
  meta?: Record<string, string>;
}

export type AckResponse<T extends Record<string, unknown>> = ({ ok: true } & T) | AckError;

// ---------------------------------------------------------------------------
// Payloads Client -> Serveur
// ---------------------------------------------------------------------------

export interface SocketAuthHandshake {
  protocolVersion: number;
}

export interface RoomCreatePayload {
  title: string;
  description?: string;
  size?: GridSize;
  freeCenter?: boolean;
  cells: Array<{ text: string; emoji?: string }>;
  pool?: Array<{ text: string; emoji?: string }>;
  maxPlayers?: number | null;
  password?: string | null;
  /** Optionnel : statut initial (défaut 'active') */
  initialStatus?: RoomStatus;
  /** Optionnel : identité de l'appareil créateur pour reconnexion admin automatique */
  creatorPlayerId?: string;
  creatorPlayerSecret?: string;
}

export type RoomCreateAck = AckResponse<{
  code: string;
  adminKey: string;
  room: PublicRoomState;
}>;

export interface RoomInspectPayload {
  code: string;
  playerId?: string;
  playerSecret?: string;
  adminKey?: string;
}

export type RoomInspectAck = AckResponse<{
  room: PublicRoomState;
  knownPlayer: PublicPlayer | null;
  isAdmin: boolean;
  /** Jeton de session admin signé côté serveur (uniquement émis au créateur vérifié, jamais stocké en localStorage) */
  adminSessionToken?: string;
}>;

export interface RoomJoinPayload {
  code: string;
  playerId: string;
  playerSecret: string;
  pseudo?: string;
  color?: string;
  adminKey?: string;
  password?: string;
}

export type RoomJoinAck = AckResponse<{
  room: PublicRoomState;
  self: PublicPlayer;
  isAdmin: boolean;
  /** Jeton de session admin signé côté serveur (uniquement émis au créateur vérifié, jamais stocké en localStorage) */
  adminSessionToken?: string;
}>;

export interface PlayerUpdatePayload {
  code: string;
  playerId: string;
  playerSecret: string;
  pseudo: string;
  color: string;
}

export type PlayerUpdateAck = AckResponse<{
  player: PublicPlayer;
}>;

export interface CellClaimPayload {
  code: string;
  playerId: string;
  playerSecret: string;
  round: number;
  cellIndex: number;
}

export type CellClaimAck = AckResponse<{
  cellIndex: number;
  claim: CellClaim;
  pendingApproval: boolean;
}>;

export interface CellUnclaimPayload {
  code: string;
  playerId: string;
  playerSecret: string;
  round: number;
  cellIndex: number;
  /** Optionnel : joueur dont on annule la case (utilisé en mode partagé ou par l'admin/tout le monde) */
  targetPlayerId?: string;
  /** Optionnel : requis lorsque cancelPolicy === 'admin_only' ou pour annuler la case d'un autre joueur en mode author_and_admin */
  adminKey?: string;
}

export type CellUnclaimAck = AckResponse<{
  cellIndex: number;
  removedPlayerId: string;
}>;

export interface PresencePingPayload {
  code: string;
  playerId: string;
}

export type PresencePingAck = AckResponse<{
  serverTime: string;
}>;

export interface RoomResyncPayload {
  code: string;
  playerId: string;
  playerSecret: string;
}

export type RoomResyncAck = AckResponse<{
  room: PublicRoomState;
  isAdmin?: boolean;
  adminSessionToken?: string;
}>;

// --- Actions Admin (Étapes 2 & 3 — toutes vérifiées côté serveur avec adminKey) ---

export interface AdminUpdateMetaPayload {
  code: string;
  adminKey: string;
  title?: string;
  description?: string;
  maxPlayers?: number | null;
  password?: string | null;
}

export type AdminUpdateMetaAck = AckResponse<{
  room: PublicRoomState;
}>;

export interface AdminUpdateCellPayload {
  code: string;
  adminKey: string;
  round: number;
  cellIndex: number;
  text: string;
  emoji?: string;
  confirmClearClaims?: boolean;
}

export type AdminUpdateCellAck = AckResponse<{
  cellIndex: number;
  cell: RoomCell;
  clearedClaims: boolean;
}>;

export interface AdminUpdateGridPayload {
  code: string;
  adminKey: string;
  title?: string;
  description?: string;
  size: GridSize;
  freeCenter: boolean;
  cells: Array<{ text: string; emoji?: string }>;
  pool?: Array<{ text: string; emoji?: string }>;
  startNewRound?: boolean;
  confirmClearClaims?: boolean;
}

export type AdminUpdateGridAck = AckResponse<{
  room: PublicRoomState;
  startedNewRound: boolean;
}>;

export interface AdminShufflePayload {
  code: string;
  adminKey: string;
  pool?: Array<{ text: string; emoji?: string }>;
  drawFromPool?: boolean;
}

export type AdminShuffleAck = AckResponse<{
  room: PublicRoomState;
}>;

export interface AdminDuplicatePayload {
  code: string;
  adminKey: string;
  title?: string;
  creatorPlayerId?: string;
  creatorPlayerSecret?: string;
}

export type AdminDuplicateAck = AckResponse<{
  code: string;
  adminKey: string;
  room: PublicRoomState;
}>;

export interface AdminRenamePlayerPayload {
  code: string;
  adminKey: string;
  targetPlayerId: string;
  pseudo: string;
}

export type AdminRenamePlayerAck = AckResponse<{
  player: PublicPlayer;
}>;

export interface AdminKickPlayerPayload {
  code: string;
  adminKey: string;
  targetPlayerId: string;
  removeClaims: boolean;
}

export type AdminKickPlayerAck = AckResponse<{
  room: PublicRoomState;
  kickedPlayerId: string;
}>;

// --- Actions Admin Étape 3 : règles, approbation, état/chrono, nouvelle manche ---

export interface AdminUpdateRulesPayload {
  code: string;
  adminKey: string;
  cellMode?: CellMode;
  cancelPolicy?: CancelPolicy;
  confirmBeforeClaim?: boolean;
  requireAdminApproval?: boolean;
  claimCooldownSeconds?: number;
  patterns?: Partial<WinningPatternsConfig>;
  victoryMode?: VictoryMode;
  pointsPerCell?: number;
  pointsPerPattern?: number;
  timeDisplayMode?: TimeDisplayMode;
  oneCellLeftAlert?: boolean;
}

export type AdminUpdateRulesAck = AckResponse<{
  room: PublicRoomState;
}>;

export interface AdminReviewClaimPayload {
  code: string;
  adminKey: string;
  round: number;
  cellIndex: number;
  targetPlayerId: string;
  decision: 'approve' | 'reject';
}

export type AdminReviewClaimAck = AckResponse<{
  cellIndex: number;
  cell: RoomCell;
  decision: 'approve' | 'reject';
}>;

export interface AdminUpdateStatusPayload {
  code: string;
  adminKey: string;
  status?: RoomStatus;
  timerEnabled?: boolean;
  timerDurationSeconds?: number | null;
  resetTimer?: boolean;
}

export type AdminUpdateStatusAck = AckResponse<{
  room: PublicRoomState;
}>;

export interface AdminNewRoundPayload {
  code: string;
  adminKey: string;
  /** Si true, mélange ou tire au sort depuis la réserve ; sinon garde les mêmes cases vierges */
  shuffle?: boolean;
}

export type AdminNewRoundAck = AckResponse<{
  room: PublicRoomState;
}>;

export interface ReactionSendPayload {
  code: string;
  playerId: string;
  playerSecret: string;
  emoji: string;
}

export type ReactionSendAck = AckResponse<{
  id: string;
  at: string;
}>;

export interface RoomWatchPayload {
  code: string;
}

export type RoomWatchAck = AckResponse<{
  room: PublicRoomState;
}>;

export interface RoomLeavePayload {
  code: string;
}

export type RoomLeaveAck = AckResponse<{
  left: boolean;
}>;

// ---------------------------------------------------------------------------
// Payloads Serveur -> Client
// ---------------------------------------------------------------------------

export interface RoomStateEvent {
  room: PublicRoomState;
}

export interface RoomPresenceEvent {
  code: string;
  onlinePlayerIds: string[];
  lastSeenByPlayerId?: Record<string, string>;
}

export interface CellUpdatedEvent {
  code: string;
  round: number;
  cellIndex: number;
  claims: CellClaim[];
  cell?: RoomCell;
  event: RoomEvent;
  lastActivityAt: string;
}

export interface PlayerUpdatedEvent {
  code: string;
  player: PublicPlayer;
  lastActivityAt: string;
}

export interface RoomKickedEvent {
  code: string;
  reason: string;
  removedClaims: boolean;
}

export interface ReactionReceivedEvent {
  id: string;
  code: string;
  playerId: string;
  pseudo: string;
  color: string;
  emoji: string;
  at: string;
}

export interface ClientToServerEvents {
  'room:create': (payload: RoomCreatePayload, ack: (res: RoomCreateAck) => void) => void;
  'room:inspect': (payload: RoomInspectPayload, ack: (res: RoomInspectAck) => void) => void;
  'room:join': (payload: RoomJoinPayload, ack: (res: RoomJoinAck) => void) => void;
  'player:update': (payload: PlayerUpdatePayload, ack: (res: PlayerUpdateAck) => void) => void;
  'cell:claim': (payload: CellClaimPayload, ack: (res: CellClaimAck) => void) => void;
  'cell:unclaim': (payload: CellUnclaimPayload, ack: (res: CellUnclaimAck) => void) => void;
  'presence:ping': (payload: PresencePingPayload, ack: (res: PresencePingAck) => void) => void;
  'room:resync': (payload: RoomResyncPayload, ack: (res: RoomResyncAck) => void) => void;
  // Étape 2
  'room:update_meta': (
    payload: AdminUpdateMetaPayload,
    ack: (res: AdminUpdateMetaAck) => void
  ) => void;
  'room:update_cell': (
    payload: AdminUpdateCellPayload,
    ack: (res: AdminUpdateCellAck) => void
  ) => void;
  'room:update_grid': (
    payload: AdminUpdateGridPayload,
    ack: (res: AdminUpdateGridAck) => void
  ) => void;
  'room:shuffle': (payload: AdminShufflePayload, ack: (res: AdminShuffleAck) => void) => void;
  'room:duplicate': (
    payload: AdminDuplicatePayload,
    ack: (res: AdminDuplicateAck) => void
  ) => void;
  'admin:rename_player': (
    payload: AdminRenamePlayerPayload,
    ack: (res: AdminRenamePlayerAck) => void
  ) => void;
  'admin:kick_player': (
    payload: AdminKickPlayerPayload,
    ack: (res: AdminKickPlayerAck) => void
  ) => void;
  // Étape 3
  'admin:update_rules': (
    payload: AdminUpdateRulesPayload,
    ack: (res: AdminUpdateRulesAck) => void
  ) => void;
  'admin:review_claim': (
    payload: AdminReviewClaimPayload,
    ack: (res: AdminReviewClaimAck) => void
  ) => void;
  'admin:update_status': (
    payload: AdminUpdateStatusPayload,
    ack: (res: AdminUpdateStatusAck) => void
  ) => void;
  'room:new_round': (
    payload: AdminNewRoundPayload,
    ack: (res: AdminNewRoundAck) => void
  ) => void;
  // Étape 4
  'reaction:send': (
    payload: ReactionSendPayload,
    ack: (res: ReactionSendAck) => void
  ) => void;
  // Étape 5
  'room:watch': (payload: RoomWatchPayload, ack: (res: RoomWatchAck) => void) => void;
  'room:leave': (payload: RoomLeavePayload, ack: (res: RoomLeaveAck) => void) => void;
}

export interface ServerToClientEvents {
  'room:state': (payload: RoomStateEvent) => void;
  'room:presence': (payload: RoomPresenceEvent) => void;
  'cell:updated': (payload: CellUpdatedEvent) => void;
  'player:updated': (payload: PlayerUpdatedEvent) => void;
  'room:kicked': (payload: RoomKickedEvent) => void;
  'reaction:received': (payload: ReactionReceivedEvent) => void;
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

export function isValidHexColor(color: string): boolean {
  return /^#[0-9A-Fa-f]{6}$/.test(color.trim());
}

export function sanitizePseudo(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function isValidGridSize(value: unknown): value is GridSize {
  return value === 3 || value === 4 || value === 5 || value === 6;
}

export function getCenterCellIndex(size: GridSize): number | null {
  if (size % 2 === 0) return null;
  return Math.floor((size * size) / 2);
}

export type ProposalInput = GridProposal;
