import {
  buildGridFromProposals,
  DEFAULT_FREE_CENTER_EMOJI,
  DEFAULT_FREE_CENTER_TEXT,
  proposalsToRoomCells,
  sanitizeProposal,
} from '../shared/gridUtils.ts';
import {
  CELL_EMOJI_MAX_LENGTH,
  CELL_TEXT_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  getCenterCellIndex,
  isValidGridSize,
  isValidHexColor,
  MAX_COOLDOWN_SECONDS,
  MAX_MAX_PLAYERS,
  MAX_POINTS_VALUE,
  MAX_POOL_ITEMS,
  MAX_TIMER_DURATION_SECONDS,
  MIN_MAX_PLAYERS,
  normalizeRoomCode,
  PSEUDO_MAX_LENGTH,
  PSEUDO_MIN_LENGTH,
  REACTION_COOLDOWN_MS,
  REACTION_EMOJIS,
  ROOM_CODE_LENGTH,
  ROOM_PASSWORD_MAX_LENGTH,
  sanitizePseudo,
  TITLE_MAX_LENGTH,
  type AckError,
  type AdminDuplicateAck,
  type AdminDuplicatePayload,
  type AdminKickPlayerAck,
  type AdminKickPlayerPayload,
  type AdminNewRoundAck,
  type AdminNewRoundPayload,
  type AdminRenamePlayerAck,
  type AdminRenamePlayerPayload,
  type AdminReviewClaimAck,
  type AdminReviewClaimPayload,
  type AdminShuffleAck,
  type AdminShufflePayload,
  type AdminUpdateCellAck,
  type AdminUpdateCellPayload,
  type AdminUpdateGridAck,
  type AdminUpdateGridPayload,
  type AdminUpdateMetaAck,
  type AdminUpdateMetaPayload,
  type AdminUpdateRulesAck,
  type AdminUpdateRulesPayload,
  type AdminUpdateStatusAck,
  type AdminUpdateStatusPayload,
  type CellClaimAck,
  type CellClaimPayload,
  type CellUnclaimAck,
  type CellUnclaimPayload,
  type PlayerUpdateAck,
  type PlayerUpdatePayload,
  type ReactionReceivedEvent,
  type ReactionSendPayload,
  type RoomCreateAck,
  type RoomCreatePayload,
  type RoomInspectAck,
  type RoomInspectPayload,
  type RoomJoinAck,
  type RoomJoinPayload,
  type RoomResyncAck,
  type RoomResyncPayload,
} from '../shared/protocol.ts';
import {
  createDefaultTimer,
  DEFAULT_ROOM_SETTINGS,
  DEFAULT_WINNING_PATTERNS,
  type CancelPolicy,
  type CellClaim,
  type CellMode,
  type GridProposal,
  type GridSize,
  type PublicPlayer,
  type PublicRoomState,
  type PublicRoomSummary,
  type RoomCell,
  type RoomData,
  type RoomEvent,
  type RoomStatus,
  type RoomTimer,
  type StoredPlayer,
  type TimeDisplayMode,
  type VictoryMode,
} from '../shared/types.ts';
import {
  generateAdminKey,
  generateEventId,
  generateRoomCode,
  hashPassword,
  hashToken,
  mintCreatorAdminToken,
  verifyCreatorAdminToken,
  verifyToken,
} from './crypto.ts';
import {
  DriveRateLimitError,
  EtagConflictError,
  StorageNotConfiguredError,
  type CleanupInactiveResult,
  type RoomIndexEntry,
  type RoomStore,
  type StoredRoom,
} from './storage/types.ts';

interface CachedRoom {
  data: RoomData;
  etag: string;
  fileId: string;
  lastPersistedAtMs: number;
  presenceDirty: boolean;
}

const DEFAULT_PRESENCE_FLUSH_INTERVAL_MS = 3 * 60 * 1000; // 3 minutes
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 heure max entre deux nettoyages
const DEFAULT_INACTIVE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 jours d'inactivité
const RECENT_INDEX_CACHE_TTL_MS = 20_000; // 20 s pour limiter les appels Drive files.list
const MAX_STORED_EVENTS = 1000;
const MAX_CACHED_ROOMS = 250;
const MAX_ETAG_RETRIES = 3;
const VALID_PLAYER_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

function fail(
  code: AckError['code'],
  error: string,
  meta?: Record<string, string>
): AckError {
  return meta ? { ok: false, code, error, meta } : { ok: false, code, error };
}

function nowIso(): string {
  return new Date().toISOString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripControlChars(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function validatePlayerId(raw: unknown): { ok: true; value: string } | AckError {
  if (typeof raw !== 'string') {
    return fail('INVALID_PAYLOAD', 'Identifiant joueur invalide.');
  }
  const trimmed = raw.trim();
  if (!VALID_PLAYER_ID_RE.test(trimmed)) {
    return fail('INVALID_PAYLOAD', 'Identifiant joueur invalide.');
  }
  return { ok: true, value: trimmed };
}

function validatePlayerSecret(raw: unknown): { ok: true; value: string } | AckError {
  if (typeof raw !== 'string' || raw.length < 16 || raw.length > 160) {
    return fail('INVALID_PAYLOAD', 'Secret joueur invalide.');
  }
  return { ok: true, value: raw };
}

function validateDescription(raw: unknown): { ok: true; value: string } | AckError {
  if (raw === undefined || raw === null) {
    return { ok: true, value: '' };
  }
  if (typeof raw !== 'string') {
    return fail('INVALID_PAYLOAD', 'Format de description invalide.');
  }
  const cleaned = stripControlChars(raw).trim();
  if (cleaned.length > DESCRIPTION_MAX_LENGTH) {
    return fail(
      'INVALID_PAYLOAD',
      `La description ne peut pas dépasser ${DESCRIPTION_MAX_LENGTH} caractères.`
    );
  }
  return { ok: true, value: cleaned };
}

function appendRoomEvent(room: RoomData, event: RoomEvent): void {
  room.events.push(event);
  if (room.events.length > MAX_STORED_EVENTS) {
    room.events.splice(0, room.events.length - MAX_STORED_EVENTS);
  }
}

function validateMaxPlayers(raw: unknown): { ok: true; value: number | null } | AckError {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: null };
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_MAX_PLAYERS || n > MAX_MAX_PLAYERS) {
    return fail(
      'INVALID_PAYLOAD',
      `Le nombre maximal de joueurs doit être compris entre ${MIN_MAX_PLAYERS} et ${MAX_MAX_PLAYERS} (ou illimité).`
    );
  }
  return { ok: true, value: n };
}

function validatePasswordInput(raw: unknown): { ok: true; value: string | null } | AckError {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return fail('INVALID_PAYLOAD', 'Format de mot de passe invalide.');
  }
  const trimmed = stripControlChars(raw).trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > ROOM_PASSWORD_MAX_LENGTH) {
    return fail(
      'INVALID_PAYLOAD',
      `Le mot de passe ne peut pas dépasser ${ROOM_PASSWORD_MAX_LENGTH} caractères.`
    );
  }
  return { ok: true, value: trimmed };
}

function validateCellsList(
  size: GridSize,
  freeCenter: boolean,
  rawCells: unknown
): { ok: true; proposals: GridProposal[] } | AckError {
  const expected = size * size;
  if (!Array.isArray(rawCells) || rawCells.length !== expected) {
    return fail('INVALID_PAYLOAD', `La grille ${size}×${size} doit contenir exactement ${expected} cases.`);
  }
  const centerIdx = freeCenter && size % 2 === 1 ? getCenterCellIndex(size) : null;
  const proposals: GridProposal[] = [];

  for (let i = 0; i < expected; i += 1) {
    const item = rawCells[i] as { text?: unknown; emoji?: unknown } | undefined;
    const isCenter = centerIdx !== null && i === centerIdx;
    const rawText = typeof item?.text === 'string' ? stripControlChars(item.text).trim() : '';
    const rawEmoji =
      typeof item?.emoji === 'string'
        ? stripControlChars(item.emoji).trim().slice(0, CELL_EMOJI_MAX_LENGTH)
        : '';

    const text = rawText || (isCenter ? DEFAULT_FREE_CENTER_TEXT : '');
    const emoji = rawEmoji || (isCenter && !rawText ? DEFAULT_FREE_CENTER_EMOJI : '');

    if (text.length < 1 || text.length > CELL_TEXT_MAX_LENGTH) {
      return fail(
        'INVALID_PAYLOAD',
        `La case #${i + 1} doit contenir entre 1 et ${CELL_TEXT_MAX_LENGTH} caractères.`
      );
    }
    proposals.push({ text, emoji });
  }

  return { ok: true, proposals };
}

function validatePoolList(rawPool: unknown): { ok: true; pool: GridProposal[] } | AckError {
  if (rawPool === undefined || rawPool === null) {
    return { ok: true, pool: [] };
  }
  if (!Array.isArray(rawPool)) {
    return fail('INVALID_PAYLOAD', 'Format de réserve de propositions invalide.');
  }
  if (rawPool.length > MAX_POOL_ITEMS) {
    return fail(
      'INVALID_PAYLOAD',
      `La réserve ne peut pas dépasser ${MAX_POOL_ITEMS} propositions.`
    );
  }
  const out: GridProposal[] = [];
  for (const item of rawPool) {
    const obj = isPlainObject(item) ? item : {};
    const clean = sanitizeProposal({
      text: typeof obj.text === 'string' ? stripControlChars(obj.text) : '',
      emoji: typeof obj.emoji === 'string' ? stripControlChars(obj.emoji) : '',
    });
    if (clean.text.length > 0) {
      out.push(clean);
    }
  }
  return { ok: true, pool: out };
}

const VALID_ROOM_STATUSES: readonly RoomStatus[] = ['waiting', 'active', 'paused', 'finished'];
const VALID_CELL_MODES: readonly CellMode[] = ['exclusive', 'shared'];
const VALID_CANCEL_POLICIES: readonly CancelPolicy[] = ['author_and_admin', 'admin_only', 'everyone'];
const VALID_VICTORY_MODES: readonly VictoryMode[] = ['collective', 'individual'];
const VALID_TIME_DISPLAY_MODES: readonly TimeDisplayMode[] = ['clock', 'relative', 'since_start'];

function isRoomStatus(value: unknown): value is RoomStatus {
  return typeof value === 'string' && VALID_ROOM_STATUSES.includes(value as RoomStatus);
}

function isCellMode(value: unknown): value is CellMode {
  return typeof value === 'string' && VALID_CELL_MODES.includes(value as CellMode);
}

function isCancelPolicy(value: unknown): value is CancelPolicy {
  return typeof value === 'string' && VALID_CANCEL_POLICIES.includes(value as CancelPolicy);
}

function isVictoryMode(value: unknown): value is VictoryMode {
  return typeof value === 'string' && VALID_VICTORY_MODES.includes(value as VictoryMode);
}

function isTimeDisplayMode(value: unknown): value is TimeDisplayMode {
  return typeof value === 'string' && VALID_TIME_DISPLAY_MODES.includes(value as TimeDisplayMode);
}

function statusNotActiveMessage(status: RoomStatus): string {
  switch (status) {
    case 'waiting':
      return 'La partie est en attente de démarrage par l’administrateur.';
    case 'paused':
      return 'La partie est en pause : la grille est verrouillée.';
    case 'finished':
      return 'La partie est terminée.';
    default:
      return 'La partie n’est pas active actuellement.';
  }
}

function settleTimer(timer: RoomTimer, now: string): RoomTimer {
  if (!timer.runningSince) {
    return { ...timer };
  }
  const delta = Math.max(0, Date.parse(now) - Date.parse(timer.runningSince));
  return {
    ...timer,
    elapsedMs: Math.max(0, Math.round(timer.elapsedMs + (Number.isFinite(delta) ? delta : 0))),
    runningSince: null,
  };
}

/**
 * Normalise une salle chargée depuis Drive (compatibilité ascendante avec les fichiers Étapes 1 & 2).
 */
function normalizeRoomData(room: RoomData): RoomData {
  const size: GridSize = isValidGridSize(room.size) ? room.size : 5;
  const rawSettings = room.settings ?? DEFAULT_ROOM_SETTINGS;
  const cellMode: CellMode = isCellMode(rawSettings.cellMode)
    ? rawSettings.cellMode
    : rawSettings.allowMultipleClaims
      ? 'shared'
      : 'exclusive';
  const allowMultipleClaims = cellMode === 'shared';
  const maxClaimsPerCell = allowMultipleClaims ? 0 : 1;

  const settings = {
    ...DEFAULT_ROOM_SETTINGS,
    ...rawSettings,
    cellMode,
    allowMultipleClaims,
    maxClaimsPerCell,
    cancelPolicy: isCancelPolicy(rawSettings.cancelPolicy)
      ? rawSettings.cancelPolicy
      : DEFAULT_ROOM_SETTINGS.cancelPolicy,
    confirmBeforeClaim: Boolean(rawSettings.confirmBeforeClaim),
    requireAdminApproval: Boolean(rawSettings.requireAdminApproval),
    claimCooldownSeconds:
      typeof rawSettings.claimCooldownSeconds === 'number' &&
      Number.isFinite(rawSettings.claimCooldownSeconds) &&
      rawSettings.claimCooldownSeconds >= 0
        ? Math.min(MAX_COOLDOWN_SECONDS, Math.floor(rawSettings.claimCooldownSeconds))
        : DEFAULT_ROOM_SETTINGS.claimCooldownSeconds,
    patterns: {
      ...DEFAULT_WINNING_PATTERNS,
      ...(rawSettings.patterns ?? {}),
    },
    victoryMode: isVictoryMode(rawSettings.victoryMode)
      ? rawSettings.victoryMode
      : DEFAULT_ROOM_SETTINGS.victoryMode,
    pointsPerCell:
      typeof rawSettings.pointsPerCell === 'number' &&
      Number.isFinite(rawSettings.pointsPerCell) &&
      rawSettings.pointsPerCell >= 0
        ? Math.min(MAX_POINTS_VALUE, Math.floor(rawSettings.pointsPerCell))
        : DEFAULT_ROOM_SETTINGS.pointsPerCell,
    pointsPerPattern:
      typeof rawSettings.pointsPerPattern === 'number' &&
      Number.isFinite(rawSettings.pointsPerPattern) &&
      rawSettings.pointsPerPattern >= 0
        ? Math.min(MAX_POINTS_VALUE, Math.floor(rawSettings.pointsPerPattern))
        : DEFAULT_ROOM_SETTINGS.pointsPerPattern,
    timeDisplayMode: isTimeDisplayMode(rawSettings.timeDisplayMode)
      ? rawSettings.timeDisplayMode
      : DEFAULT_ROOM_SETTINGS.timeDisplayMode,
    freeCenter: size % 2 === 1 ? Boolean(rawSettings.freeCenter) : false,
    maxPlayers: typeof rawSettings.maxPlayers === 'number' ? rawSettings.maxPlayers : null,
    oneCellLeftAlert:
      rawSettings.oneCellLeftAlert !== undefined
        ? Boolean(rawSettings.oneCellLeftAlert)
        : DEFAULT_ROOM_SETTINGS.oneCellLeftAlert,
  };

  const status: RoomStatus = isRoomStatus(room.status) ? room.status : 'active';
  const fallbackStart = room.createdAt || nowIso();
  const baseTimer = createDefaultTimer(fallbackStart, status === 'active');
  const timer: RoomTimer = room.timer
    ? {
        enabled: Boolean(room.timer.enabled),
        durationSeconds:
          typeof room.timer.durationSeconds === 'number' && room.timer.durationSeconds > 0
            ? Math.min(MAX_TIMER_DURATION_SECONDS, Math.floor(room.timer.durationSeconds))
            : null,
        startedAt: room.timer.startedAt ?? baseTimer.startedAt,
        runningSince:
          status === 'active'
            ? (room.timer.runningSince ?? room.timer.startedAt ?? fallbackStart)
            : null,
        elapsedMs:
          typeof room.timer.elapsedMs === 'number' && Number.isFinite(room.timer.elapsedMs)
            ? Math.max(0, Math.round(room.timer.elapsedMs))
            : 0,
      }
    : baseTimer;

  return {
    ...room,
    size,
    status,
    timer,
    description: typeof room.description === 'string' ? room.description : '',
    creatorPlayerId:
      typeof room.creatorPlayerId === 'string' && room.creatorPlayerId.trim().length > 0
        ? room.creatorPlayerId.trim()
        : null,
    creatorSecretHash:
      typeof room.creatorSecretHash === 'string' && room.creatorSecretHash.trim().length > 0
        ? room.creatorSecretHash.trim()
        : null,
    passwordHash: room.passwordHash ?? null,
    pool: Array.isArray(room.pool) ? room.pool : [],
    settings,
  };
}

export interface RoomManagerOptions {
  presenceFlushIntervalMs?: number;
  cleanupIntervalMs?: number;
  inactiveMaxAgeMs?: number;
  deletePermanently?: boolean;
}

export class RoomManager {
  private readonly store: RoomStore;
  private readonly cache = new Map<string, CachedRoom>();
  private readonly locks = new Map<string, Promise<unknown>>();
  /** roomCode -> playerId -> Set<socketId> */
  private readonly onlineSockets = new Map<string, Map<string, Set<string>>>();
  /** Éphémère : `${code}:${playerId}` -> timestamp ms de la dernière réaction emoji */
  private readonly lastReactionAtMs = new Map<string, number>();
  private readonly presenceFlushIntervalMs: number;
  private readonly cleanupIntervalMs: number;
  private readonly inactiveMaxAgeMs: number;
  private readonly deletePermanently: boolean;
  private lastCleanupAtMs = 0;
  private cleanupInFlight: Promise<CleanupInactiveResult | null> | null = null;
  private recentIndexCache: { fetchedAtMs: number; entries: RoomIndexEntry[] } | null = null;
  private recentIndexInFlight: Promise<RoomIndexEntry[]> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(store: RoomStore, options?: RoomManagerOptions) {
    this.store = store;
    this.presenceFlushIntervalMs =
      options?.presenceFlushIntervalMs ?? DEFAULT_PRESENCE_FLUSH_INTERVAL_MS;
    this.cleanupIntervalMs = Math.max(
      0,
      options?.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS
    );
    this.inactiveMaxAgeMs = Math.max(
      1_000,
      options?.inactiveMaxAgeMs ?? DEFAULT_INACTIVE_MAX_AGE_MS
    );
    this.deletePermanently = Boolean(options?.deletePermanently);

    this.flushTimer = setInterval(() => {
      void this.flushDirtyPresence();
    }, Math.min(this.presenceFlushIntervalMs, 60_000));
    if (typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref();
    }
  }

  dispose(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  clearCache(): void {
    this.cache.clear();
    this.recentIndexCache = null;
  }

  private invalidateRecentIndexCache(): void {
    this.recentIndexCache = null;
  }

  /**
   * Déclenche le nettoyage des salles inactives depuis 30 jours dans GOOGLE_DRIVE_FOLDER_ID,
   * strictement limité à au plus une exécution par heure.
   */
  async maybeRunInactiveCleanup(nowMs = Date.now()): Promise<CleanupInactiveResult | null> {
    if (!this.store.isConfigured()) return null;
    if (this.cleanupInFlight) return this.cleanupInFlight;
    if (this.lastCleanupAtMs > 0 && nowMs - this.lastCleanupAtMs < this.cleanupIntervalMs) {
      return null;
    }

    this.lastCleanupAtMs = nowMs;
    const cutoffIso = new Date(nowMs - this.inactiveMaxAgeMs).toISOString();

    const task = (async (): Promise<CleanupInactiveResult | null> => {
      try {
        const result = await this.store.cleanupInactiveRooms(cutoffIso, {
          permanent: this.deletePermanently,
        });
        for (const removedCode of result.removedRoomCodes) {
          this.cache.delete(removedCode);
        }
        return result;
      } catch {
        // Ne bloque jamais la création d'une salle sur une erreur temporaire de nettoyage
        return null;
      } finally {
        this.cleanupInFlight = null;
      }
    })();

    this.cleanupInFlight = task;
    return task;
  }

  private pruneIdleCache(): void {
    if (this.cache.size <= MAX_CACHED_ROOMS) return;
    for (const code of this.cache.keys()) {
      if (this.cache.size <= MAX_CACHED_ROOMS) break;
      const hasOnline = (this.onlineSockets.get(code)?.size ?? 0) > 0;
      if (!hasOnline) {
        this.cache.delete(code);
      }
    }
  }

  /**
   * Verrou asynchrone par salle : sérialise strictement toutes les opérations critiques
   * sur une même salle dans l'ordre d'arrivée.
   */
  async withRoomLock<T>(rawCode: string, task: () => Promise<T>): Promise<T> {
    const code = normalizeRoomCode(rawCode);
    const previous = this.locks.get(code) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.locks.set(code, chained);

    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.locks.get(code) === chained) {
        this.locks.delete(code);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Présence éphémère (aucune écriture Drive immédiate)
  // -------------------------------------------------------------------------

  markSocketOnline(rawCode: string, playerId: string, socketId: string): string[] {
    const code = normalizeRoomCode(rawCode);
    let roomMap = this.onlineSockets.get(code);
    if (!roomMap) {
      roomMap = new Map();
      this.onlineSockets.set(code, roomMap);
    }
    let sockets = roomMap.get(playerId);
    if (!sockets) {
      sockets = new Set();
      roomMap.set(playerId, sockets);
    }
    sockets.add(socketId);

    this.touchPresenceInMemory(code, playerId);
    return this.getOnlinePlayerIds(code);
  }

  markSocketOffline(rawCode: string, playerId: string, socketId: string): string[] {
    const code = normalizeRoomCode(rawCode);
    const roomMap = this.onlineSockets.get(code);
    if (roomMap) {
      const sockets = roomMap.get(playerId);
      if (sockets) {
        sockets.delete(socketId);
        if (sockets.size === 0) {
          roomMap.delete(playerId);
        }
      }
      if (roomMap.size === 0) {
        this.onlineSockets.delete(code);
      }
    }
    this.touchPresenceInMemory(code, playerId);
    return this.getOnlinePlayerIds(code);
  }

  getSocketsForPlayer(rawCode: string, playerId: string): string[] {
    const code = normalizeRoomCode(rawCode);
    const sockets = this.onlineSockets.get(code)?.get(playerId);
    return sockets ? Array.from(sockets) : [];
  }

  removePlayerFromOnline(rawCode: string, playerId: string): string[] {
    const code = normalizeRoomCode(rawCode);
    const roomMap = this.onlineSockets.get(code);
    if (roomMap) {
      roomMap.delete(playerId);
      if (roomMap.size === 0) {
        this.onlineSockets.delete(code);
      }
    }
    return this.getOnlinePlayerIds(code);
  }

  getOnlinePlayerIds(rawCode: string): string[] {
    const code = normalizeRoomCode(rawCode);
    const roomMap = this.onlineSockets.get(code);
    if (!roomMap) return [];
    return Array.from(roomMap.keys());
  }

  getPresenceSnapshot(rawCode: string): {
    onlinePlayerIds: string[];
    lastSeenByPlayerId: Record<string, string>;
  } {
    const code = normalizeRoomCode(rawCode);
    const onlinePlayerIds = this.getOnlinePlayerIds(code);
    const lastSeenByPlayerId: Record<string, string> = {};
    const cached = this.cache.get(code);
    if (cached) {
      for (const player of cached.data.players) {
        if (!player.excluded) {
          lastSeenByPlayerId[player.id] = player.lastSeenAt;
        }
      }
    }
    return { onlinePlayerIds, lastSeenByPlayerId };
  }

  recordPresencePing(rawCode: string, playerId: string): string {
    const code = normalizeRoomCode(rawCode);
    const now = nowIso();
    this.touchPresenceInMemory(code, playerId, now);
    return now;
  }

  /**
   * Réaction emoji éphémère (étape 4) : aucune écriture Google Drive.
   * Limite stricte côté serveur à 1 réaction par seconde et par joueur.
   */
  async sendReaction(
    payload: ReactionSendPayload
  ): Promise<({ ok: true } & ReactionReceivedEvent) | AckError> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const playerIdCheck = validatePlayerId(payload.playerId);
    if (!playerIdCheck.ok) return playerIdCheck;
    const playerSecretCheck = validatePlayerSecret(payload.playerSecret);
    if (!playerSecretCheck.ok) return playerSecretCheck;

    const emoji = typeof payload.emoji === 'string' ? payload.emoji.trim() : '';
    if (!emoji || !(REACTION_EMOJIS as readonly string[]).includes(emoji)) {
      return fail('INVALID_PAYLOAD', 'Réaction emoji non reconnue.');
    }

    let cached: CachedRoom | null;
    try {
      cached = await this.ensureLoaded(code);
    } catch (err) {
      return this.mapStorageError(err);
    }
    if (!cached) {
      return fail('ROOM_NOT_FOUND', `La salle ${code} est introuvable.`);
    }

    const player = cached.data.players.find((p) => p.id === payload.playerId);
    if (!player) {
      return fail('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette salle.');
    }
    if (player.excluded) {
      return fail('PLAYER_EXCLUDED', 'Vous avez été exclu de cette salle.');
    }
    if (!verifyToken(payload.playerSecret, player.secretHash)) {
      return fail('UNAUTHORIZED_PLAYER', 'Secret joueur invalide.');
    }

    const rateKey = `${code}:${player.id}`;
    const nowMs = Date.now();
    const lastMs = this.lastReactionAtMs.get(rateKey) ?? 0;
    if (nowMs - lastMs < REACTION_COOLDOWN_MS) {
      return fail('RATE_LIMITED', 'Maximum une réaction par seconde.');
    }
    this.lastReactionAtMs.set(rateKey, nowMs);

    const at = new Date(nowMs).toISOString();
    player.lastSeenAt = at;
    cached.presenceDirty = true;

    return {
      ok: true,
      id: generateEventId(),
      code,
      playerId: player.id,
      pseudo: player.pseudo,
      color: player.color,
      emoji,
      at,
    };
  }

  private touchPresenceInMemory(code: string, playerId: string, timestamp?: string): void {
    const cached = this.cache.get(code);
    if (!cached) return;
    const player = cached.data.players.find((p) => p.id === playerId && !p.excluded);
    if (!player) return;
    player.lastSeenAt = timestamp ?? nowIso();
    cached.presenceDirty = true;
  }

  async flushDirtyPresence(): Promise<void> {
    if (!this.store.isConfigured()) return;
    const nowMs = Date.now();
    const codes = Array.from(this.cache.keys());

    for (const code of codes) {
      const entry = this.cache.get(code);
      if (!entry || !entry.presenceDirty) continue;
      if (nowMs - entry.lastPersistedAtMs < this.presenceFlushIntervalMs) continue;

      try {
        await this.withRoomLock(code, async () => {
          const fresh = this.cache.get(code);
          if (!fresh || !fresh.presenceDirty) return;
          if (Date.now() - fresh.lastPersistedAtMs < this.presenceFlushIntervalMs) return;

          try {
            const saved = await this.store.updateRoom(code, fresh.data, fresh.etag, fresh.fileId);
            fresh.data = normalizeRoomData(saved.data);
            fresh.etag = saved.etag;
            fresh.fileId = saved.fileId;
            fresh.lastPersistedAtMs = Date.now();
            fresh.presenceDirty = false;
          } catch (err) {
            if (err instanceof EtagConflictError) {
              await this.reloadFromStore(code);
            }
          }
        });
      } catch {
        // Ne bloque jamais le serveur sur un flush périodique de présence
      }
    }
  }

  // -------------------------------------------------------------------------
  // Chargement & projection publique
  // -------------------------------------------------------------------------

  private async ensureLoaded(code: string): Promise<CachedRoom | null> {
    const existing = this.cache.get(code);
    if (existing) return existing;
    return this.reloadFromStore(code);
  }

  private async reloadFromStore(code: string): Promise<CachedRoom | null> {
    const stored: StoredRoom | null = await this.store.getRoom(code);
    if (!stored) {
      this.cache.delete(code);
      return null;
    }
    const cached: CachedRoom = {
      data: normalizeRoomData(stored.data),
      etag: stored.etag,
      fileId: stored.fileId,
      lastPersistedAtMs: Date.now(),
      presenceDirty: false,
    };
    this.cache.set(code, cached);
    this.pruneIdleCache();
    return cached;
  }

  private toPublicPlayer(player: StoredPlayer, onlineIds: Set<string>): PublicPlayer {
    return {
      id: player.id,
      pseudo: player.pseudo,
      color: player.color,
      joinedAt: player.joinedAt,
      lastSeenAt: player.lastSeenAt,
      online: !player.excluded && onlineIds.has(player.id),
      excluded: Boolean(player.excluded),
    };
  }

  toPublicRoomState(room: RoomData): PublicRoomState {
    const normalized = normalizeRoomData(room);
    const onlineIds = new Set(this.getOnlinePlayerIds(normalized.code));
    return {
      code: normalized.code,
      title: normalized.title,
      description: normalized.description ?? '',
      size: normalized.size,
      settings: normalized.settings,
      status: normalized.status,
      timer: normalized.timer ?? createDefaultTimer(normalized.createdAt, normalized.status === 'active'),
      hasPassword: Boolean(normalized.passwordHash),
      pool: normalized.pool ?? [],
      currentRound: normalized.currentRound,
      createdAt: normalized.createdAt,
      lastActivityAt: normalized.lastActivityAt,
      players: normalized.players.map((p) => this.toPublicPlayer(p, onlineIds)),
      rounds: normalized.rounds,
      events: normalized.events,
    };
  }

  toPublicRoomSummary(room: RoomData): PublicRoomSummary {
    const normalized = normalizeRoomData(room);
    const activePlayers = normalized.players.filter((p) => !p.excluded);
    const activeIds = new Set(activePlayers.map((p) => p.id));
    const onlineCount = this.getOnlinePlayerIds(normalized.code).filter((id) =>
      activeIds.has(id)
    ).length;
    return {
      code: normalized.code,
      title: normalized.title,
      size: normalized.size,
      status: normalized.status,
      hasPassword: Boolean(normalized.passwordHash),
      playerCount: activePlayers.length,
      maxPlayers: normalized.settings.maxPlayers ?? null,
      onlineCount,
      currentRound: normalized.currentRound,
      lastActivityAt: normalized.lastActivityAt,
    };
  }

  /**
   * Retourne les parties en cours et récentes (métadonnées publiques strictes uniquement :
   * aucun adminKey, aucun passwordHash, aucun identifiant Drive ni liste de joueurs).
   */
  async listRecentRooms(limit = 12): Promise<PublicRoomSummary[]> {
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
    if (!this.store.isConfigured()) {
      return [];
    }

    const nowMs = Date.now();
    let indexEntries: RoomIndexEntry[];
    if (
      this.recentIndexCache &&
      nowMs - this.recentIndexCache.fetchedAtMs < RECENT_INDEX_CACHE_TTL_MS
    ) {
      indexEntries = this.recentIndexCache.entries;
    } else if (this.recentIndexInFlight) {
      indexEntries = await this.recentIndexInFlight;
    } else {
      const fetchLimit = Math.max(20, safeLimit);
      const task = this.store
        .listRecentRooms(fetchLimit)
        .then((entries) => {
          this.recentIndexCache = { fetchedAtMs: Date.now(), entries };
          return entries;
        })
        .finally(() => {
          this.recentIndexInFlight = null;
        });
      this.recentIndexInFlight = task;
      indexEntries = await task;
    }

    const summariesByCode = new Map<string, PublicRoomSummary>();

    // 1. Hydrate d'abord avec les entrées en cache mémoire (toujours les plus fraîches + présence live)
    for (const cached of this.cache.values()) {
      summariesByCode.set(cached.data.code, this.toPublicRoomSummary(cached.data));
    }

    // 2. Complète avec l'index Drive/Store (sans télécharger le JSON sauf pour quelques anciens fichiers sans titre)
    let legacyHydrationsRemaining = 6;
    for (const entry of indexEntries) {
      if (summariesByCode.has(entry.code)) continue;

      if (!entry.title && legacyHydrationsRemaining > 0) {
        legacyHydrationsRemaining -= 1;
        try {
          const loaded = await this.ensureLoaded(entry.code);
          if (loaded) {
            summariesByCode.set(entry.code, this.toPublicRoomSummary(loaded.data));
            continue;
          }
        } catch {
          // Repli gracieux sur les métadonnées disponibles sans bloquer la liste
        }
      }

      const onlineCount = this.getOnlinePlayerIds(entry.code).length;
      summariesByCode.set(entry.code, {
        code: entry.code,
        title: entry.title || `Salle ${entry.code}`,
        size: entry.size ?? 5,
        status: entry.status,
        hasPassword: Boolean(entry.hasPassword),
        playerCount: Math.max(entry.playerCount ?? 0, onlineCount),
        maxPlayers: entry.maxPlayers ?? null,
        onlineCount,
        currentRound: entry.currentRound ?? 1,
        lastActivityAt: entry.lastActivityAt,
      });
    }

    const statusWeight = (summary: PublicRoomSummary): number => {
      if (summary.onlineCount > 0 && summary.status !== 'finished') return 0;
      if (summary.status === 'active') return 1;
      if (summary.status === 'waiting') return 2;
      if (summary.status === 'paused') return 3;
      return 4;
    };

    return Array.from(summariesByCode.values())
      .sort((a, b) => {
        const wDiff = statusWeight(a) - statusWeight(b);
        if (wDiff !== 0) return wDiff;
        const tA = Date.parse(a.lastActivityAt) || 0;
        const tB = Date.parse(b.lastActivityAt) || 0;
        return tB - tA;
      })
      .slice(0, safeLimit);
  }

  /**
   * Liste les salles dont l'utilisateur est administrateur (créateur authentifié),
   * en vérifiant systématiquement `creatorSecretHash` côté serveur avant de renvoyer chaque salle.
   */
  async listAdminRooms(
    rawPlayerId: string,
    rawPlayerSecret: string,
    limit = 12
  ): Promise<PublicRoomSummary[]> {
    const idCheck = validatePlayerId(rawPlayerId);
    const secretCheck = validatePlayerSecret(rawPlayerSecret);
    if (!idCheck.ok || !secretCheck.ok) {
      return [];
    }
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
    if (!this.store.isConfigured()) {
      return [];
    }

    const playerId = idCheck.value;
    const playerSecret = secretCheck.value;
    const candidateCodes = new Set<string>();

    // 1. Salles déjà en cache mémoire appartenant à ce créateur
    for (const cached of this.cache.values()) {
      if (cached.data.creatorPlayerId === playerId) {
        candidateCodes.add(cached.data.code);
      }
    }

    // 2. Index récent du store (utilise le même cache TTL de 20 s pour éviter les appels Drive superflus)
    const nowMs = Date.now();
    let indexEntries: RoomIndexEntry[];
    if (
      this.recentIndexCache &&
      nowMs - this.recentIndexCache.fetchedAtMs < RECENT_INDEX_CACHE_TTL_MS
    ) {
      indexEntries = this.recentIndexCache.entries;
    } else if (this.recentIndexInFlight) {
      indexEntries = await this.recentIndexInFlight;
    } else {
      const task = this.store
        .listRecentRooms(30)
        .then((entries) => {
          this.recentIndexCache = { fetchedAtMs: Date.now(), entries };
          return entries;
        })
        .finally(() => {
          this.recentIndexInFlight = null;
        });
      this.recentIndexInFlight = task;
      indexEntries = await task;
    }

    for (const entry of indexEntries) {
      if (entry.creatorPlayerId === playerId) {
        candidateCodes.add(entry.code);
      }
    }

    const verifiedSummaries: PublicRoomSummary[] = [];
    for (const code of candidateCodes) {
      try {
        const loaded = await this.ensureLoaded(code);
        if (!loaded) continue;
        if (!this.isRoomCreator(loaded.data, playerId, playerSecret)) continue;
        verifiedSummaries.push(this.toPublicRoomSummary(loaded.data));
      } catch {
        // Ignore une salle illisible sans bloquer le reste de la liste
      }
    }

    const statusWeight = (summary: PublicRoomSummary): number => {
      if (summary.onlineCount > 0 && summary.status !== 'finished') return 0;
      if (summary.status === 'active') return 1;
      if (summary.status === 'waiting') return 2;
      if (summary.status === 'paused') return 3;
      return 4;
    };

    return verifiedSummaries
      .sort((a, b) => {
        const wDiff = statusWeight(a) - statusWeight(b);
        if (wDiff !== 0) return wDiff;
        const tA = Date.parse(a.lastActivityAt) || 0;
        const tB = Date.parse(b.lastActivityAt) || 0;
        return tB - tA;
      })
      .slice(0, safeLimit);
  }

  private isRoomCreator(
    room: RoomData,
    playerId: string | undefined,
    playerSecret: string | undefined
  ): boolean {
    if (!room.creatorPlayerId || !room.creatorSecretHash) return false;
    if (typeof playerId !== 'string' || typeof playerSecret !== 'string') return false;
    if (playerId.trim() !== room.creatorPlayerId) return false;
    return verifyToken(playerSecret, room.creatorSecretHash);
  }

  private hasValidAdminCredential(adminKey: string | undefined, room: RoomData): boolean {
    if (!adminKey || typeof adminKey !== 'string') return false;
    if (verifyToken(adminKey, room.adminKeyHash)) return true;
    return verifyCreatorAdminToken(adminKey, room.code, room.creatorPlayerId);
  }

  private verifyAdmin(adminKey: string | undefined, room: RoomData): AckError | null {
    if (!this.hasValidAdminCredential(adminKey, room)) {
      return fail(
        'UNAUTHORIZED_ADMIN',
        'Action réservée à l’administrateur (clé admin manquante ou invalide).'
      );
    }
    return null;
  }

  async verifyRoomAdmin(
    rawCode: string,
    rawAdminKey: string | undefined
  ): Promise<{ ok: true; code: string } | AckError> {
    const code = normalizeRoomCode(typeof rawCode === 'string' ? rawCode : '');
    if (!code || code.length !== 6) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    if (!this.store.isConfigured()) {
      return fail(
        'STORAGE_NOT_CONFIGURED',
        'Google Drive n’est pas encore connecté. Configurez le stockage Drive avant de jouer.'
      );
    }
    let cached: CachedRoom | null;
    try {
      cached = await this.ensureLoaded(code);
    } catch (err) {
      return this.mapStorageError(err);
    }
    if (!cached) {
      return fail('ROOM_NOT_FOUND', `Aucune salle trouvée pour le code ${code}.`);
    }
    const authErr = this.verifyAdmin(rawAdminKey, cached.data);
    if (authErr) {
      return authErr;
    }
    return { ok: true, code };
  }

  private async mutateRoomWithRetry<TResult>(
    code: string,
    mutate: (room: RoomData) => { ok: true; result: TResult; shouldPersist?: boolean } | AckError
  ): Promise<{ ok: true; result: TResult; room: RoomData } | AckError> {
    if (!this.store.isConfigured()) {
      return fail(
        'STORAGE_NOT_CONFIGURED',
        'Google Drive n’est pas encore connecté. Configurez le stockage Drive avant de jouer.'
      );
    }

    for (let attempt = 0; attempt < MAX_ETAG_RETRIES; attempt += 1) {
      let cached: CachedRoom | null;
      try {
        cached = attempt === 0 ? await this.ensureLoaded(code) : await this.reloadFromStore(code);
      } catch (err) {
        return this.mapStorageError(err);
      }

      if (!cached) {
        return fail('ROOM_NOT_FOUND', `Aucune salle trouvée pour le code ${code}.`);
      }

      const draft = normalizeRoomData(JSON.parse(JSON.stringify(cached.data)) as RoomData);
      const outcome = mutate(draft);
      if (!outcome.ok) {
        return outcome;
      }

      if (outcome.shouldPersist === false) {
        cached.data = draft;
        return { ok: true, result: outcome.result, room: cached.data };
      }

      try {
        const saved = await this.store.updateRoom(code, draft, cached.etag, cached.fileId);
        cached.data = normalizeRoomData(saved.data);
        cached.etag = saved.etag;
        cached.fileId = saved.fileId;
        cached.lastPersistedAtMs = Date.now();
        cached.presenceDirty = false;
        this.invalidateRecentIndexCache();
        return { ok: true, result: outcome.result, room: cached.data };
      } catch (err) {
        if (err instanceof EtagConflictError) {
          if (attempt < MAX_ETAG_RETRIES - 1) {
            continue;
          }
          return fail(
            'STORAGE_CONFLICT',
            'Conflit de synchronisation sur Google Drive, réessayez.'
          );
        }
        return this.mapStorageError(err);
      }
    }

    return fail('STORAGE_CONFLICT', 'Conflit de synchronisation, réessayez.');
  }

  private mapStorageError(err: unknown): AckError {
    if (err instanceof StorageNotConfiguredError) {
      return fail('STORAGE_NOT_CONFIGURED', err.message);
    }
    if (err instanceof DriveRateLimitError) {
      return fail('RATE_LIMITED', err.message);
    }
    const message =
      err instanceof Error ? err.message : 'Erreur de communication avec Google Drive.';
    return fail('STORAGE_ERROR', message);
  }

  // -------------------------------------------------------------------------
  // Création, inspection, connexion, profil, cases (Étapes 1 & 2)
  // -------------------------------------------------------------------------

  async createRoom(payload: RoomCreatePayload): Promise<RoomCreateAck> {
    if (!this.store.isConfigured()) {
      return fail(
        'STORAGE_NOT_CONFIGURED',
        'Google Drive n’est pas encore connecté. Connectez le Drive du propriétaire ou configurez les variables serveur.'
      );
    }
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile de création invalide.');
    }

    const title = typeof payload.title === 'string' ? stripControlChars(payload.title).trim() : '';
    if (title.length < 1 || title.length > TITLE_MAX_LENGTH) {
      return fail(
        'INVALID_PAYLOAD',
        `Le titre doit contenir entre 1 et ${TITLE_MAX_LENGTH} caractères.`
      );
    }

    const descCheck = validateDescription(payload.description);
    if (!descCheck.ok) return descCheck;
    const description = descCheck.value;

    const rawSize = payload.size ?? 5;
    if (!isValidGridSize(rawSize)) {
      return fail('INVALID_PAYLOAD', 'La taille de la grille doit être entre 3×3 et 6×6.');
    }
    const size: GridSize = rawSize;
    const freeCenter = size % 2 === 1 ? Boolean(payload.freeCenter) : false;

    const maxPlayersCheck = validateMaxPlayers(payload.maxPlayers);
    if (!maxPlayersCheck.ok) return maxPlayersCheck;

    const passwordCheck = validatePasswordInput(payload.password);
    if (!passwordCheck.ok) return passwordCheck;

    const cellsCheck = validateCellsList(size, freeCenter, payload.cells);
    if (!cellsCheck.ok) return cellsCheck;

    const poolCheck = validatePoolList(payload.pool);
    if (!poolCheck.ok) return poolCheck;
    const pool = poolCheck.pool;
    const roomCells = proposalsToRoomCells(size, freeCenter, cellsCheck.proposals);

    const adminKey = generateAdminKey();
    const adminKeyHash = hashToken(adminKey);
    const passwordHash = passwordCheck.value ? hashPassword(passwordCheck.value) : null;

    let creatorPlayerId: string | null = null;
    let creatorSecretHash: string | null = null;
    if (payload.creatorPlayerId !== undefined || payload.creatorPlayerSecret !== undefined) {
      const creatorIdCheck = validatePlayerId(payload.creatorPlayerId);
      const creatorSecretCheck = validatePlayerSecret(payload.creatorPlayerSecret);
      if (creatorIdCheck.ok && creatorSecretCheck.ok) {
        creatorPlayerId = creatorIdCheck.value;
        creatorSecretHash = hashToken(creatorSecretCheck.value);
      }
    }

    if (payload.initialStatus !== undefined && !isRoomStatus(payload.initialStatus)) {
      return fail('INVALID_PAYLOAD', 'État initial de partie invalide.');
    }
    const initialStatus: RoomStatus = isRoomStatus(payload.initialStatus)
      ? payload.initialStatus
      : 'active';

    // Nettoyage automatique des salles inactives > 30 jours (au plus 1 fois par heure, non bloquant)
    void this.maybeRunInactiveCleanup();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateRoomCode();
      const createdAt = nowIso();
      const room: RoomData = {
        code,
        title,
        description,
        size,
        settings: {
          ...DEFAULT_ROOM_SETTINGS,
          patterns: { ...DEFAULT_WINNING_PATTERNS },
          freeCenter,
          maxPlayers: maxPlayersCheck.value,
        },
        status: initialStatus,
        timer: createDefaultTimer(createdAt, initialStatus === 'active'),
        adminKeyHash,
        creatorPlayerId,
        creatorSecretHash,
        passwordHash,
        pool,
        currentRound: 1,
        createdAt,
        lastActivityAt: createdAt,
        players: [],
        rounds: [
          {
            round: 1,
            cells: roomCells,
            startedAt: createdAt,
            endedAt: null,
          },
        ],
        events: [
          {
            id: generateEventId(),
            round: 1,
            type: 'room_created',
            playerId: null,
            cellIndex: null,
            at: createdAt,
          },
        ],
      };

      try {
        const stored = await this.store.createRoom(room);
        const normalized = normalizeRoomData(stored.data);
        this.cache.set(code, {
          data: normalized,
          etag: stored.etag,
          fileId: stored.fileId,
          lastPersistedAtMs: Date.now(),
          presenceDirty: false,
        });
        this.pruneIdleCache();
        this.invalidateRecentIndexCache();
        return {
          ok: true,
          code,
          adminKey,
          room: this.toPublicRoomState(normalized),
        };
      } catch (err) {
        if (err instanceof EtagConflictError) {
          continue;
        }
        return this.mapStorageError(err);
      }
    }

    return fail('STORAGE_ERROR', 'Impossible de générer un code de salle unique.');
  }

  async inspectRoom(payload: RoomInspectPayload): Promise<RoomInspectAck> {
    if (!this.store.isConfigured()) {
      return fail(
        'STORAGE_NOT_CONFIGURED',
        'Google Drive n’est pas encore connecté. Connectez le Drive du propriétaire ou configurez les variables serveur.'
      );
    }
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }

    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Le code de salle doit comporter 6 caractères.');
    }

    return this.withRoomLock(code, async () => {
      try {
        const cached = await this.ensureLoaded(code);
        if (!cached) {
          return fail('ROOM_NOT_FOUND', `La salle ${code} est introuvable.`);
        }

        const hasAdminKey = this.hasValidAdminCredential(payload.adminKey, cached.data);
        const isCreator = this.isRoomCreator(cached.data, payload.playerId, payload.playerSecret);
        const isAdmin = hasAdminKey || isCreator;
        const adminSessionToken =
          isCreator && cached.data.creatorPlayerId && !hasAdminKey
            ? mintCreatorAdminToken(cached.data.code, cached.data.creatorPlayerId)
            : undefined;
        const publicRoom = this.toPublicRoomState(cached.data);
        let knownPlayer: PublicPlayer | null = null;
        if (typeof payload.playerId === 'string' && typeof payload.playerSecret === 'string') {
          const found = cached.data.players.find((p) => p.id === payload.playerId);
          if (found && !found.excluded && verifyToken(payload.playerSecret, found.secretHash)) {
            knownPlayer = publicRoom.players.find((p) => p.id === found.id) ?? null;
          }
        }

        return {
          ok: true,
          room: publicRoom,
          knownPlayer,
          isAdmin,
          ...(adminSessionToken ? { adminSessionToken } : {}),
        };
      } catch (err) {
        return this.mapStorageError(err);
      }
    });
  }

  async joinRoom(payload: RoomJoinPayload): Promise<RoomJoinAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const playerIdCheck = validatePlayerId(payload.playerId);
    if (!playerIdCheck.ok) return playerIdCheck;
    const playerSecretCheck = validatePlayerSecret(payload.playerSecret);
    if (!playerSecretCheck.ok) return playerSecretCheck;

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{
        playerId: string;
        isAdmin: boolean;
        adminSessionToken?: string;
      }>(code, (room) => {
        const now = nowIso();
        const hasPermanentAdminKey = Boolean(
          payload.adminKey && verifyToken(payload.adminKey, room.adminKeyHash)
        );
        const hasAdminCredential = this.hasValidAdminCredential(payload.adminKey, room);
        let isCreator = this.isRoomCreator(room, payload.playerId, payload.playerSecret);
        let claimedLegacyCreator = false;

        // Pour une salle héritée (créée avant l'ajout de creatorPlayerId), associe le créateur la première fois qu'il ouvre avec sa clé admin
        if (hasPermanentAdminKey && !room.creatorPlayerId && !room.creatorSecretHash) {
          room.creatorPlayerId = payload.playerId.trim();
          room.creatorSecretHash = hashToken(payload.playerSecret);
          isCreator = true;
          claimedLegacyCreator = true;
        }

        const isAdmin = hasAdminCredential || isCreator;
        const adminSessionToken =
          isCreator && room.creatorPlayerId && !hasAdminCredential
            ? mintCreatorAdminToken(room.code, room.creatorPlayerId)
            : undefined;
        const existing = room.players.find((p) => p.id === payload.playerId);

        if (existing) {
          if (existing.excluded) {
            return fail(
              'PLAYER_EXCLUDED',
              'Vous avez été exclu de cette salle par l’administrateur.'
            );
          }
          if (!verifyToken(payload.playerSecret, existing.secretHash)) {
            return fail('UNAUTHORIZED_PLAYER', 'Identité locale refusée pour ce joueur.');
          }
          existing.lastSeenAt = now;
          return {
            ok: true,
            result: { playerId: existing.id, isAdmin, adminSessionToken },
            shouldPersist: claimedLegacyCreator,
          };
        }

        // Vérification mot de passe facultatif (l'administrateur muni de sa clé entre directement)
        if (room.passwordHash && !isAdmin) {
          if (!verifyToken(payload.password?.trim(), room.passwordHash)) {
            return fail('INVALID_PASSWORD', 'Mot de passe de la salle incorrect.');
          }
        }

        // Vérification du nombre maximal de joueurs actifs
        if (room.settings.maxPlayers !== null) {
          const activeCount = room.players.filter((p) => !p.excluded).length;
          if (activeCount >= room.settings.maxPlayers) {
            return fail(
              'ROOM_FULL',
              `Cette salle est complète (${activeCount}/${room.settings.maxPlayers} joueurs).`
            );
          }
        }

        const pseudo = sanitizePseudo(payload.pseudo ?? '');
        if (pseudo.length < PSEUDO_MIN_LENGTH || pseudo.length > PSEUDO_MAX_LENGTH) {
          return fail(
            'INVALID_PAYLOAD',
            `Le pseudo doit contenir entre ${PSEUDO_MIN_LENGTH} et ${PSEUDO_MAX_LENGTH} caractères.`
          );
        }

        const color = (payload.color ?? '').trim();
        if (!isValidHexColor(color)) {
          return fail('INVALID_PAYLOAD', 'Couleur invalide (format #RRGGBB attendu).');
        }

        const lowerPseudo = pseudo.toLowerCase();
        const duplicate = room.players.find(
          (p) => !p.excluded && p.pseudo.toLowerCase() === lowerPseudo
        );
        if (duplicate) {
          return fail('PSEUDO_TAKEN', `Le pseudo « ${pseudo} » est déjà pris dans cette salle.`);
        }

        const newPlayer: StoredPlayer = {
          id: payload.playerId.trim(),
          pseudo,
          color: color.toUpperCase(),
          secretHash: hashToken(payload.playerSecret),
          joinedAt: now,
          lastSeenAt: now,
          excluded: false,
        };
        room.players.push(newPlayer);
        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'player_joined',
          playerId: newPlayer.id,
          cellIndex: null,
          at: now,
        });

        return {
          ok: true,
          result: { playerId: newPlayer.id, isAdmin, adminSessionToken },
          shouldPersist: true,
        };
      });

      if (!outcome.ok) return outcome;
      const publicRoom = this.toPublicRoomState(outcome.room);
      const self = publicRoom.players.find((p) => p.id === outcome.result.playerId);
      if (!self) {
        return fail('PLAYER_NOT_FOUND', 'Joueur introuvable après connexion.');
      }

      return {
        ok: true,
        room: publicRoom,
        self,
        isAdmin: outcome.result.isAdmin,
        ...(outcome.result.adminSessionToken
          ? { adminSessionToken: outcome.result.adminSessionToken }
          : {}),
      };
    });
  }

  async updatePlayer(
    payload: PlayerUpdatePayload
  ): Promise<PlayerUpdateAck & { lastActivityAt?: string }> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const playerIdCheck = validatePlayerId(payload.playerId);
    if (!playerIdCheck.ok) return playerIdCheck;
    const playerSecretCheck = validatePlayerSecret(payload.playerSecret);
    if (!playerSecretCheck.ok) return playerSecretCheck;

    const pseudo = sanitizePseudo(
      typeof payload.pseudo === 'string' ? stripControlChars(payload.pseudo) : ''
    );
    if (pseudo.length < PSEUDO_MIN_LENGTH || pseudo.length > PSEUDO_MAX_LENGTH) {
      return fail(
        'INVALID_PAYLOAD',
        `Le pseudo doit contenir entre ${PSEUDO_MIN_LENGTH} et ${PSEUDO_MAX_LENGTH} caractères.`
      );
    }

    const color = typeof payload.color === 'string' ? payload.color.trim() : '';
    if (!isValidHexColor(color)) {
      return fail('INVALID_PAYLOAD', 'Couleur invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{ playerId: string; lastActivityAt: string }>(
        code,
        (room) => {
          const player = room.players.find((p) => p.id === payload.playerId);
          if (!player) {
            return fail('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette salle.');
          }
          if (player.excluded) {
            return fail('PLAYER_EXCLUDED', 'Vous avez été exclu de cette salle.');
          }
          if (!verifyToken(payload.playerSecret, player.secretHash)) {
            return fail('UNAUTHORIZED_PLAYER', 'Secret joueur invalide.');
          }

          const lowerPseudo = pseudo.toLowerCase();
          const duplicate = room.players.find(
            (p) => p.id !== player.id && !p.excluded && p.pseudo.toLowerCase() === lowerPseudo
          );
          if (duplicate) {
            return fail('PSEUDO_TAKEN', `Le pseudo « ${pseudo} » est déjà utilisé dans cette salle.`);
          }

          const now = nowIso();
          player.pseudo = pseudo;
          player.color = color.toUpperCase();
          player.lastSeenAt = now;
          room.lastActivityAt = now;
          appendRoomEvent(room, {
            id: generateEventId(),
            round: room.currentRound,
            type: 'player_updated',
            playerId: player.id,
            cellIndex: null,
            at: now,
          });

          return {
            ok: true,
            result: { playerId: player.id, lastActivityAt: now },
            shouldPersist: true,
          };
        }
      );

      if (!outcome.ok) return outcome;
      const publicRoom = this.toPublicRoomState(outcome.room);
      const updated = publicRoom.players.find((p) => p.id === outcome.result.playerId);
      if (!updated) {
        return fail('PLAYER_NOT_FOUND', 'Joueur introuvable après mise à jour.');
      }

      return {
        ok: true,
        player: updated,
        lastActivityAt: outcome.result.lastActivityAt,
      };
    });
  }

  async claimCell(
    payload: CellClaimPayload
  ): Promise<
    | (CellClaimAck & {
        claims: CellClaim[];
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      })
    | AckError
  > {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const playerIdCheck = validatePlayerId(payload.playerId);
    if (!playerIdCheck.ok) return playerIdCheck;
    const playerSecretCheck = validatePlayerSecret(payload.playerSecret);
    if (!playerSecretCheck.ok) return playerSecretCheck;
    if (!Number.isInteger(payload.cellIndex) || payload.cellIndex < 0) {
      return fail('INVALID_PAYLOAD', 'Index de case invalide.');
    }
    if (!Number.isInteger(payload.round) || payload.round < 1) {
      return fail('INVALID_PAYLOAD', 'Numéro de manche invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{
        claim: CellClaim;
        claims: CellClaim[];
        pendingApproval: boolean;
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      }>(code, (room) => {
        if (room.status !== 'active') {
          return fail('ROOM_NOT_ACTIVE', statusNotActiveMessage(room.status));
        }

        const player = room.players.find((p) => p.id === payload.playerId);
        if (!player) {
          return fail('PLAYER_NOT_FOUND', 'Vous devez rejoindre la salle avant de cocher une case.');
        }
        if (player.excluded) {
          return fail('PLAYER_EXCLUDED', 'Vous avez été exclu de cette salle.');
        }
        if (!verifyToken(payload.playerSecret, player.secretHash)) {
          return fail('UNAUTHORIZED_PLAYER', 'Secret joueur invalide.');
        }

        const roundObj = room.rounds.find((r) => r.round === room.currentRound);
        if (!roundObj || payload.round !== room.currentRound) {
          return fail('INVALID_PAYLOAD', 'Manche invalide ou obsolète.');
        }
        if (payload.cellIndex >= roundObj.cells.length) {
          return fail('INVALID_PAYLOAD', 'Index de case hors limites.');
        }

        const cell = roundObj.cells[payload.cellIndex];
        if (cell.isFreeCenter) {
          return fail('CELL_FREE_CENTER', 'La case centrale est libre pour tous les joueurs.');
        }

        const existingOwn = cell.claims.find((c) => c.playerId === player.id);
        if (existingOwn) {
          const isPending = existingOwn.status === 'pending';
          return {
            ok: true,
            result: {
              claim: existingOwn,
              claims: [...cell.claims],
              pendingApproval: isPending,
              event: {
                id: generateEventId(),
                round: room.currentRound,
                type: isPending ? 'cell_claim_pending' : 'cell_claimed',
                playerId: player.id,
                cellIndex: payload.cellIndex,
                at: existingOwn.at,
              },
              lastActivityAt: room.lastActivityAt,
              round: room.currentRound,
            },
            shouldPersist: false,
          };
        }

        // Mode exclusif : une seule validation (approuvée ou en attente) par case
        if (room.settings.cellMode === 'exclusive' && cell.claims.length >= 1) {
          const firstClaim = cell.claims[0];
          const winner = room.players.find((p) => p.id === firstClaim.playerId);
          const winnerPseudo = winner?.pseudo ?? 'Un autre joueur';
          if (firstClaim.status === 'pending') {
            return fail(
              'CELL_PENDING_APPROVAL',
              `Case en attente d’accord administrateur (${winnerPseudo}).`,
              { winnerPseudo }
            );
          }
          return fail(
            'CELL_ALREADY_CLAIMED',
            `Trop tard, ${winnerPseudo} a été plus rapide`,
            { winnerPseudo }
          );
        }

        // Délai minimal entre deux validations d'un même joueur
        const cooldownSeconds = room.settings.claimCooldownSeconds;
        const nowDate = new Date();
        const nowMs = nowDate.getTime();
        if (cooldownSeconds > 0) {
          let lastClaimMs = 0;
          for (let i = room.events.length - 1; i >= 0; i -= 1) {
            const ev = room.events[i];
            if (ev.round !== room.currentRound) continue;
            if (
              ev.playerId === player.id &&
              (ev.type === 'cell_claimed' || ev.type === 'cell_claim_pending')
            ) {
              const parsed = Date.parse(ev.at);
              if (Number.isFinite(parsed) && parsed > lastClaimMs) {
                lastClaimMs = parsed;
              }
              break;
            }
          }
          const elapsedMs = nowMs - lastClaimMs;
          const cooldownMs = cooldownSeconds * 1000;
          if (lastClaimMs > 0 && elapsedMs < cooldownMs) {
            const remainingSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
            return fail(
              'COOLDOWN_ACTIVE',
              `Patientez encore ${remainingSeconds} s avant votre prochaine validation.`,
              { remainingSeconds: String(remainingSeconds) }
            );
          }
        }

        const now = nowDate.toISOString();
        const pendingApproval = room.settings.requireAdminApproval;
        const claim: CellClaim = {
          playerId: player.id,
          at: now,
          status: pendingApproval ? 'pending' : 'approved',
        };
        cell.claims.push(claim);

        const event: RoomEvent = {
          id: generateEventId(),
          round: room.currentRound,
          type: pendingApproval ? 'cell_claim_pending' : 'cell_claimed',
          playerId: player.id,
          cellIndex: payload.cellIndex,
          at: now,
        };
        appendRoomEvent(room, event);
        room.lastActivityAt = now;
        player.lastSeenAt = now;

        return {
          ok: true,
          result: {
            claim,
            claims: [...cell.claims],
            pendingApproval,
            event,
            lastActivityAt: now,
            round: room.currentRound,
          },
          shouldPersist: true,
        };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        cellIndex: payload.cellIndex,
        claim: outcome.result.claim,
        pendingApproval: outcome.result.pendingApproval,
        claims: outcome.result.claims,
        event: outcome.result.event,
        lastActivityAt: outcome.result.lastActivityAt,
        round: outcome.result.round,
      };
    });
  }

  async unclaimCell(
    payload: CellUnclaimPayload
  ): Promise<
    | (CellUnclaimAck & {
        claims: CellClaim[];
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      })
    | AckError
  > {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    if (!Number.isInteger(payload.cellIndex) || payload.cellIndex < 0) {
      return fail('INVALID_PAYLOAD', 'Index de case invalide.');
    }
    if (!Number.isInteger(payload.round) || payload.round < 1) {
      return fail('INVALID_PAYLOAD', 'Numéro de manche invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{
        removedPlayerId: string;
        claims: CellClaim[];
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      }>(code, (room) => {
        if (room.status !== 'active') {
          return fail('ROOM_NOT_ACTIVE', statusNotActiveMessage(room.status));
        }

        const isAdmin =
          this.hasValidAdminCredential(payload.adminKey, room) ||
          this.isRoomCreator(room, payload.playerId, payload.playerSecret);
        const caller = room.players.find((p) => p.id === payload.playerId);

        if (caller) {
          if (caller.excluded && !isAdmin) {
            return fail('PLAYER_EXCLUDED', 'Vous avez été exclu de cette salle.');
          }
          if (!verifyToken(payload.playerSecret, caller.secretHash) && !isAdmin) {
            return fail('UNAUTHORIZED_PLAYER', 'Secret joueur invalide.');
          }
        } else if (!isAdmin) {
          return fail('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette salle.');
        }

        const roundObj = room.rounds.find((r) => r.round === room.currentRound);
        if (!roundObj || payload.round !== room.currentRound) {
          return fail('INVALID_PAYLOAD', 'Manche invalide ou obsolète.');
        }
        if (payload.cellIndex >= roundObj.cells.length) {
          return fail('INVALID_PAYLOAD', 'Index de case hors limites.');
        }

        const cell = roundObj.cells[payload.cellIndex];
        if (cell.isFreeCenter) {
          return fail('CELL_FREE_CENTER', 'La case centrale libre ne peut pas être annulée.');
        }
        if (cell.claims.length === 0) {
          return fail('CLAIM_NOT_FOUND', 'Aucune validation à annuler sur cette case.');
        }

        const requestedTargetId =
          typeof payload.targetPlayerId === 'string' && payload.targetPlayerId.trim().length > 0
            ? payload.targetPlayerId.trim()
            : null;

        let targetIdx = -1;
        if (requestedTargetId) {
          targetIdx = cell.claims.findIndex((c) => c.playerId === requestedTargetId);
        } else {
          targetIdx = cell.claims.findIndex((c) => c.playerId === payload.playerId);
          if (targetIdx === -1 && cell.claims.length === 1) {
            targetIdx = 0;
          }
        }

        if (targetIdx === -1) {
          return fail('CELL_NOT_CLAIMED_BY_YOU', 'Cette validation est introuvable sur cette case.');
        }

        const targetClaim = cell.claims[targetIdx];
        const isAuthor = Boolean(caller && !caller.excluded && targetClaim.playerId === caller.id);
        const policy = room.settings.cancelPolicy;

        if (policy === 'admin_only' && !isAdmin) {
          return fail(
            'CANCEL_NOT_ALLOWED',
            'Seul l’administrateur peut annuler une validation dans cette salle.'
          );
        }
        if (policy === 'author_and_admin' && !isAuthor && !isAdmin) {
          return fail(
            'CANCEL_NOT_ALLOWED',
            'Seul l’auteur de la validation ou l’administrateur peut l’annuler.'
          );
        }

        cell.claims.splice(targetIdx, 1);
        const now = nowIso();
        const event: RoomEvent = {
          id: generateEventId(),
          round: room.currentRound,
          type: 'cell_unclaimed',
          playerId: caller ? caller.id : targetClaim.playerId,
          cellIndex: payload.cellIndex,
          at: now,
        };
        appendRoomEvent(room, event);
        room.lastActivityAt = now;
        if (caller) {
          caller.lastSeenAt = now;
        }

        return {
          ok: true,
          result: {
            removedPlayerId: targetClaim.playerId,
            claims: [...cell.claims],
            event,
            lastActivityAt: now,
            round: room.currentRound,
          },
          shouldPersist: true,
        };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        cellIndex: payload.cellIndex,
        removedPlayerId: outcome.result.removedPlayerId,
        claims: outcome.result.claims,
        event: outcome.result.event,
        lastActivityAt: outcome.result.lastActivityAt,
        round: outcome.result.round,
      };
    });
  }

  async resyncRoom(payload: RoomResyncPayload): Promise<RoomResyncAck> {
    if (!this.store.isConfigured()) {
      return fail('STORAGE_NOT_CONFIGURED', 'Stockage Google Drive non configuré.');
    }
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const playerIdCheck = validatePlayerId(payload.playerId);
    if (!playerIdCheck.ok) return playerIdCheck;
    const playerSecretCheck = validatePlayerSecret(payload.playerSecret);
    if (!playerSecretCheck.ok) return playerSecretCheck;

    return this.withRoomLock(code, async () => {
      try {
        const cached = await this.ensureLoaded(code);
        if (!cached) {
          return fail('ROOM_NOT_FOUND', `La salle ${code} est introuvable.`);
        }
        const player = cached.data.players.find((p) => p.id === payload.playerId);
        if (!player || !verifyToken(payload.playerSecret, player.secretHash)) {
          return fail('UNAUTHORIZED_PLAYER', 'Impossible de resynchroniser ce joueur.');
        }
        if (player.excluded) {
          return fail('PLAYER_EXCLUDED', 'Vous avez été exclu de cette salle.');
        }
        player.lastSeenAt = nowIso();
        cached.presenceDirty = true;
        const isCreator = this.isRoomCreator(cached.data, payload.playerId, payload.playerSecret);
        const adminSessionToken =
          isCreator && cached.data.creatorPlayerId
            ? mintCreatorAdminToken(cached.data.code, cached.data.creatorPlayerId)
            : undefined;
        return {
          ok: true,
          room: this.toPublicRoomState(cached.data),
          ...(isCreator ? { isAdmin: true } : {}),
          ...(adminSessionToken ? { adminSessionToken } : {}),
        };
      } catch (err) {
        return this.mapStorageError(err);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Actions Admin — Étape 2 (toutes vérifiées côté serveur avec adminKey)
  // -------------------------------------------------------------------------

  async updateRoomMeta(payload: AdminUpdateMetaPayload): Promise<AdminUpdateMetaAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<Record<string, never>>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        if (payload.title !== undefined) {
          const cleanTitle =
            typeof payload.title === 'string' ? stripControlChars(payload.title).trim() : '';
          if (cleanTitle.length < 1 || cleanTitle.length > TITLE_MAX_LENGTH) {
            return fail(
              'INVALID_PAYLOAD',
              `Le titre doit contenir entre 1 et ${TITLE_MAX_LENGTH} caractères.`
            );
          }
          room.title = cleanTitle;
        }

        if (payload.description !== undefined) {
          const descCheck = validateDescription(payload.description);
          if (!descCheck.ok) return descCheck;
          room.description = descCheck.value;
        }

        if (payload.maxPlayers !== undefined) {
          const check = validateMaxPlayers(payload.maxPlayers);
          if (!check.ok) return check;
          room.settings.maxPlayers = check.value;
        }

        if (payload.password !== undefined) {
          const check = validatePasswordInput(payload.password);
          if (!check.ok) return check;
          room.passwordHash = check.value ? hashPassword(check.value) : null;
        }

        const now = nowIso();
        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'room_updated',
          playerId: null,
          cellIndex: null,
          at: now,
        });

        return { ok: true, result: {}, shouldPersist: true };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
      };
    });
  }

  async updateCell(
    payload: AdminUpdateCellPayload
  ): Promise<
    | (AdminUpdateCellAck & {
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      })
    | AckError
  > {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    const nextText = typeof payload.text === 'string' ? stripControlChars(payload.text).trim() : '';
    if (nextText.length < 1 || nextText.length > CELL_TEXT_MAX_LENGTH) {
      return fail(
        'INVALID_PAYLOAD',
        `Le texte de la case doit contenir entre 1 et ${CELL_TEXT_MAX_LENGTH} caractères.`
      );
    }
    const nextEmoji =
      typeof payload.emoji === 'string'
        ? stripControlChars(payload.emoji).trim().slice(0, CELL_EMOJI_MAX_LENGTH)
        : '';

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{
        cell: RoomCell;
        clearedClaims: boolean;
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      }>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        const roundObj = room.rounds.find((r) => r.round === room.currentRound);
        if (!roundObj || payload.round !== room.currentRound) {
          return fail('INVALID_PAYLOAD', 'Manche invalide ou obsolète.');
        }
        if (
          !Number.isInteger(payload.cellIndex) ||
          payload.cellIndex < 0 ||
          payload.cellIndex >= roundObj.cells.length
        ) {
          return fail('INVALID_PAYLOAD', 'Index de case invalide.');
        }

        const cell = roundObj.cells[payload.cellIndex];
        const textChanged = nextText !== cell.text;
        let clearedClaims = false;

        if (textChanged && cell.claims.length > 0) {
          if (payload.confirmClearClaims !== true) {
            return fail(
              'CONFIRMATION_REQUIRED',
              'Cette case est déjà validée. Confirmez pour modifier son texte et effacer ses validations.'
            );
          }
          cell.claims = [];
          clearedClaims = true;
        }

        cell.text = nextText;
        if (payload.emoji !== undefined) {
          cell.emoji = nextEmoji;
        }

        const now = nowIso();
        const event: RoomEvent = {
          id: generateEventId(),
          round: room.currentRound,
          type: 'cell_edited',
          playerId: null,
          cellIndex: payload.cellIndex,
          at: now,
        };
        appendRoomEvent(room, event);
        room.lastActivityAt = now;

        return {
          ok: true,
          result: {
            cell: { ...cell, claims: [...cell.claims] },
            clearedClaims,
            event,
            lastActivityAt: now,
            round: room.currentRound,
          },
          shouldPersist: true,
        };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        cellIndex: payload.cellIndex,
        cell: outcome.result.cell,
        clearedClaims: outcome.result.clearedClaims,
        event: outcome.result.event,
        lastActivityAt: outcome.result.lastActivityAt,
        round: outcome.result.round,
      };
    });
  }

  async updateGrid(payload: AdminUpdateGridPayload): Promise<AdminUpdateGridAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    if (!isValidGridSize(payload.size)) {
      return fail('INVALID_PAYLOAD', 'La taille de la grille doit être comprise entre 3×3 et 6×6.');
    }

    const nextSize: GridSize = payload.size;
    const nextFreeCenter = nextSize % 2 === 1 ? Boolean(payload.freeCenter) : false;
    const cellsCheck = validateCellsList(nextSize, nextFreeCenter, payload.cells);
    if (!cellsCheck.ok) return cellsCheck;

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{ startedNewRound: boolean }>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        if (payload.title !== undefined) {
          const cleanTitle =
            typeof payload.title === 'string' ? stripControlChars(payload.title).trim() : '';
          if (cleanTitle.length < 1 || cleanTitle.length > TITLE_MAX_LENGTH) {
            return fail(
              'INVALID_PAYLOAD',
              `Le titre doit contenir entre 1 et ${TITLE_MAX_LENGTH} caractères.`
            );
          }
          room.title = cleanTitle;
        }
        if (payload.description !== undefined) {
          const descCheck = validateDescription(payload.description);
          if (!descCheck.ok) return descCheck;
          room.description = descCheck.value;
        }
        if (payload.pool !== undefined) {
          const poolCheck = validatePoolList(payload.pool);
          if (!poolCheck.ok) return poolCheck;
          room.pool = poolCheck.pool;
        }

        const sizeChanged = nextSize !== room.size;
        const startNewRound = sizeChanged || Boolean(payload.startNewRound);
        const now = nowIso();

        if (startNewRound) {
          // Changer la taille ou demander une nouvelle manche archive la manche courante
          const prevRoundObj = room.rounds.find((r) => r.round === room.currentRound);
          if (prevRoundObj && !prevRoundObj.endedAt) {
            prevRoundObj.endedAt = now;
          }
          room.size = nextSize;
          room.settings.freeCenter = nextFreeCenter;
          room.currentRound += 1;
          room.rounds.push({
            round: room.currentRound,
            cells: proposalsToRoomCells(nextSize, nextFreeCenter, cellsCheck.proposals),
            startedAt: now,
            endedAt: null,
          });
          if (room.timer) {
            room.timer = {
              ...room.timer,
              startedAt: now,
              runningSince: room.status === 'active' ? now : null,
              elapsedMs: 0,
            };
          }
          appendRoomEvent(room, {
            id: generateEventId(),
            round: room.currentRound,
            type: 'round_started',
            playerId: null,
            cellIndex: null,
            at: now,
          });
        } else {
          const roundObj = room.rounds.find((r) => r.round === room.currentRound);
          if (!roundObj) {
            return fail('INVALID_PAYLOAD', 'Manche courante introuvable.');
          }
          const centerIdx = nextFreeCenter ? getCenterCellIndex(nextSize) : null;

          // Vérifie si des cases validées voient leur texte modifié (ou deviennent case libre)
          let wouldClearClaimed = false;
          for (let i = 0; i < roundObj.cells.length; i += 1) {
            const oldCell = roundObj.cells[i];
            const nextProp = cellsCheck.proposals[i];
            const becomesFreeCenter = centerIdx !== null && i === centerIdx;
            if (oldCell.claims.length > 0 && (nextProp.text !== oldCell.text || becomesFreeCenter)) {
              wouldClearClaimed = true;
              break;
            }
          }

          if (wouldClearClaimed && payload.confirmClearClaims !== true) {
            return fail(
              'CONFIRMATION_REQUIRED',
              'Certaines cases modifiées sont déjà validées. Confirmez pour effacer leurs validations.'
            );
          }

          room.settings.freeCenter = nextFreeCenter;
          roundObj.cells = cellsCheck.proposals.map((prop, i) => {
            const oldCell = roundObj.cells[i];
            const isFreeCenter = centerIdx !== null && i === centerIdx;
            const keepClaims = !isFreeCenter && oldCell && oldCell.text === prop.text;
            return {
              text: prop.text,
              emoji: prop.emoji,
              isFreeCenter,
              claims: keepClaims ? oldCell.claims : [],
            };
          });
          appendRoomEvent(room, {
            id: generateEventId(),
            round: room.currentRound,
            type: 'room_updated',
            playerId: null,
            cellIndex: null,
            at: now,
          });
        }

        room.lastActivityAt = now;
        return { ok: true, result: { startedNewRound: startNewRound }, shouldPersist: true };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
        startedNewRound: outcome.result.startedNewRound,
      };
    });
  }

  async shuffleGrid(payload: AdminShufflePayload): Promise<AdminShuffleAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<Record<string, never>>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        if (payload.pool !== undefined) {
          const poolCheck = validatePoolList(payload.pool);
          if (!poolCheck.ok) return poolCheck;
          room.pool = poolCheck.pool;
        }

        const currentRoundObj = room.rounds.find((r) => r.round === room.currentRound);
        if (!currentRoundObj) {
          return fail('INVALID_PAYLOAD', 'Manche courante introuvable.');
        }

        const freeCenter = room.size % 2 === 1 && room.settings.freeCenter;
        const centerIdx = freeCenter ? getCenterCellIndex(room.size) : null;
        const neededNonCenter = room.size * room.size - (centerIdx !== null ? 1 : 0);

        const existingCenterCell =
          centerIdx !== null && currentRoundObj.cells[centerIdx]
            ? {
                text: currentRoundObj.cells[centerIdx].text,
                emoji: currentRoundObj.cells[centerIdx].emoji,
              }
            : { text: DEFAULT_FREE_CENTER_TEXT, emoji: DEFAULT_FREE_CENTER_EMOJI };

        const poolItems = room.pool ?? [];
        const usePool = payload.drawFromPool !== false && poolItems.length >= neededNonCenter;

        const candidates: GridProposal[] = usePool
          ? poolItems
          : currentRoundObj.cells
              .filter((_, idx) => idx !== centerIdx)
              .map((c) => ({ text: c.text, emoji: c.emoji }));

        const shuffledProposals = buildGridFromProposals(room.size, freeCenter, candidates, {
          freeCenterCell: existingCenterCell,
          shuffle: true,
        });

        const now = nowIso();
        // Mélanger en cours de partie archive la manche précédente et démarre une nouvelle manche
        if (!currentRoundObj.endedAt) {
          currentRoundObj.endedAt = now;
        }
        room.currentRound += 1;
        room.rounds.push({
          round: room.currentRound,
          cells: proposalsToRoomCells(room.size, freeCenter, shuffledProposals),
          startedAt: now,
          endedAt: null,
        });
        if (room.timer) {
          room.timer = {
            ...room.timer,
            startedAt: now,
            runningSince: room.status === 'active' ? now : null,
            elapsedMs: 0,
          };
        }
        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'round_started',
          playerId: null,
          cellIndex: null,
          at: now,
        });

        return { ok: true, result: {}, shouldPersist: true };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
      };
    });
  }

  async duplicateRoom(payload: AdminDuplicatePayload): Promise<AdminDuplicateAck> {
    if (!this.store.isConfigured()) {
      return fail('STORAGE_NOT_CONFIGURED', 'Stockage Google Drive non configuré.');
    }
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const sourceCode = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (sourceCode.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    const snapshot = await this.withRoomLock(sourceCode, async () => {
      try {
        const cached = await this.ensureLoaded(sourceCode);
        if (!cached) {
          return fail('ROOM_NOT_FOUND', `La salle ${sourceCode} est introuvable.`);
        }
        const authErr = this.verifyAdmin(payload.adminKey, cached.data);
        if (authErr) return authErr;

        const roundObj =
          cached.data.rounds.find((r) => r.round === cached.data.currentRound) ??
          cached.data.rounds[0];
        if (!roundObj) {
          return fail('INVALID_PAYLOAD', 'Grille source introuvable.');
        }

        const customTitle =
          typeof payload.title === 'string' && stripControlChars(payload.title).trim().length > 0
            ? stripControlChars(payload.title).trim().slice(0, TITLE_MAX_LENGTH)
            : `${cached.data.title} (copie)`.slice(0, TITLE_MAX_LENGTH);

        return {
          ok: true as const,
          createPayload: {
            title: customTitle,
            description: cached.data.description ?? '',
            size: cached.data.size,
            freeCenter: cached.data.settings.freeCenter,
            maxPlayers: cached.data.settings.maxPlayers,
            cells: roundObj.cells.map((c) => ({ text: c.text, emoji: c.emoji })),
            pool: cached.data.pool ?? [],
            creatorPlayerId: payload.creatorPlayerId,
            creatorPlayerSecret: payload.creatorPlayerSecret,
          },
        };
      } catch (err) {
        return this.mapStorageError(err);
      }
    });

    if (!snapshot.ok) return snapshot;
    return this.createRoom(snapshot.createPayload);
  }

  async renamePlayer(
    payload: AdminRenamePlayerPayload
  ): Promise<(AdminRenamePlayerAck & { lastActivityAt?: string }) | AckError> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const targetIdCheck = validatePlayerId(payload.targetPlayerId);
    if (!targetIdCheck.ok) return targetIdCheck;

    const pseudo = sanitizePseudo(
      typeof payload.pseudo === 'string' ? stripControlChars(payload.pseudo) : ''
    );
    if (pseudo.length < PSEUDO_MIN_LENGTH || pseudo.length > PSEUDO_MAX_LENGTH) {
      return fail(
        'INVALID_PAYLOAD',
        `Le pseudo doit contenir entre ${PSEUDO_MIN_LENGTH} et ${PSEUDO_MAX_LENGTH} caractères.`
      );
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{ playerId: string; lastActivityAt: string }>(
        code,
        (room) => {
          const authErr = this.verifyAdmin(payload.adminKey, room);
          if (authErr) return authErr;

          const target = room.players.find((p) => p.id === payload.targetPlayerId);
          if (!target) {
            return fail('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette salle.');
          }

          const lowerPseudo = pseudo.toLowerCase();
          const duplicate = room.players.find(
            (p) => p.id !== target.id && !p.excluded && p.pseudo.toLowerCase() === lowerPseudo
          );
          if (duplicate) {
            return fail('PSEUDO_TAKEN', `Le pseudo « ${pseudo} » est déjà utilisé dans cette salle.`);
          }

          const now = nowIso();
          target.pseudo = pseudo;
          room.lastActivityAt = now;
          appendRoomEvent(room, {
            id: generateEventId(),
            round: room.currentRound,
            type: 'player_renamed',
            playerId: target.id,
            cellIndex: null,
            at: now,
          });

          return {
            ok: true,
            result: { playerId: target.id, lastActivityAt: now },
            shouldPersist: true,
          };
        }
      );

      if (!outcome.ok) return outcome;
      const publicRoom = this.toPublicRoomState(outcome.room);
      const updated = publicRoom.players.find((p) => p.id === outcome.result.playerId);
      if (!updated) {
        return fail('PLAYER_NOT_FOUND', 'Joueur introuvable après renommage.');
      }

      return {
        ok: true,
        player: updated,
        lastActivityAt: outcome.result.lastActivityAt,
      };
    });
  }

  async kickPlayer(
    payload: AdminKickPlayerPayload
  ): Promise<(AdminKickPlayerAck & { kickedSocketIds: string[] }) | AckError> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const targetIdCheck = validatePlayerId(payload.targetPlayerId);
    if (!targetIdCheck.ok) return targetIdCheck;

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{ kickedPlayerId: string }>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        const target = room.players.find((p) => p.id === payload.targetPlayerId);
        if (!target) {
          return fail('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette salle.');
        }

        target.excluded = true;
        if (payload.removeClaims) {
          const roundObj = room.rounds.find((r) => r.round === room.currentRound);
          if (roundObj) {
            for (const cell of roundObj.cells) {
              cell.claims = cell.claims.filter((c) => c.playerId !== target.id);
            }
          }
        }

        const now = nowIso();
        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'player_kicked',
          playerId: target.id,
          cellIndex: null,
          at: now,
        });

        return {
          ok: true,
          result: { kickedPlayerId: target.id },
          shouldPersist: true,
        };
      });

      if (!outcome.ok) return outcome;

      const kickedSocketIds = this.getSocketsForPlayer(code, outcome.result.kickedPlayerId);
      this.removePlayerFromOnline(code, outcome.result.kickedPlayerId);

      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
        kickedPlayerId: outcome.result.kickedPlayerId,
        kickedSocketIds,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Actions Admin — Étape 3 : règles, approbation, état/chrono, nouvelle manche
  // -------------------------------------------------------------------------

  async updateRules(payload: AdminUpdateRulesPayload): Promise<AdminUpdateRulesAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<Record<string, never>>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        if (payload.cellMode !== undefined) {
          if (!isCellMode(payload.cellMode)) {
            return fail('INVALID_PAYLOAD', 'Mode de case invalide (exclusif ou partagé).');
          }
          room.settings.cellMode = payload.cellMode;
          room.settings.allowMultipleClaims = payload.cellMode === 'shared';
          room.settings.maxClaimsPerCell = payload.cellMode === 'shared' ? 0 : 1;
        }

        if (payload.cancelPolicy !== undefined) {
          if (!isCancelPolicy(payload.cancelPolicy)) {
            return fail('INVALID_PAYLOAD', 'Règle d’annulation invalide.');
          }
          room.settings.cancelPolicy = payload.cancelPolicy;
        }

        if (payload.confirmBeforeClaim !== undefined) {
          room.settings.confirmBeforeClaim = Boolean(payload.confirmBeforeClaim);
        }

        if (payload.requireAdminApproval !== undefined) {
          room.settings.requireAdminApproval = Boolean(payload.requireAdminApproval);
        }

        if (payload.claimCooldownSeconds !== undefined) {
          const n = Number(payload.claimCooldownSeconds);
          if (!Number.isInteger(n) || n < 0 || n > MAX_COOLDOWN_SECONDS) {
            return fail(
              'INVALID_PAYLOAD',
              `Le délai entre deux validations doit être compris entre 0 et ${MAX_COOLDOWN_SECONDS} secondes.`
            );
          }
          room.settings.claimCooldownSeconds = n;
        }

        if (payload.patterns !== undefined && typeof payload.patterns === 'object' && payload.patterns) {
          room.settings.patterns = {
            lines:
              payload.patterns.lines !== undefined
                ? Boolean(payload.patterns.lines)
                : room.settings.patterns.lines,
            columns:
              payload.patterns.columns !== undefined
                ? Boolean(payload.patterns.columns)
                : room.settings.patterns.columns,
            diagonals:
              payload.patterns.diagonals !== undefined
                ? Boolean(payload.patterns.diagonals)
                : room.settings.patterns.diagonals,
            fourCorners:
              payload.patterns.fourCorners !== undefined
                ? Boolean(payload.patterns.fourCorners)
                : room.settings.patterns.fourCorners,
            fullCard:
              payload.patterns.fullCard !== undefined
                ? Boolean(payload.patterns.fullCard)
                : room.settings.patterns.fullCard,
          };
        }

        if (payload.victoryMode !== undefined) {
          if (!isVictoryMode(payload.victoryMode)) {
            return fail('INVALID_PAYLOAD', 'Mode de victoire invalide (collective ou individuelle).');
          }
          room.settings.victoryMode = payload.victoryMode;
        }

        if (payload.pointsPerCell !== undefined) {
          const n = Number(payload.pointsPerCell);
          if (!Number.isInteger(n) || n < 0 || n > MAX_POINTS_VALUE) {
            return fail(
              'INVALID_PAYLOAD',
              `Les points par case doivent être compris entre 0 et ${MAX_POINTS_VALUE}.`
            );
          }
          room.settings.pointsPerCell = n;
        }

        if (payload.pointsPerPattern !== undefined) {
          const n = Number(payload.pointsPerPattern);
          if (!Number.isInteger(n) || n < 0 || n > MAX_POINTS_VALUE) {
            return fail(
              'INVALID_PAYLOAD',
              `Le bonus par motif doit être compris entre 0 et ${MAX_POINTS_VALUE}.`
            );
          }
          room.settings.pointsPerPattern = n;
        }

        if (payload.timeDisplayMode !== undefined) {
          if (!isTimeDisplayMode(payload.timeDisplayMode)) {
            return fail('INVALID_PAYLOAD', 'Format d’affichage de l’heure invalide.');
          }
          room.settings.timeDisplayMode = payload.timeDisplayMode;
        }

        if (payload.oneCellLeftAlert !== undefined) {
          room.settings.oneCellLeftAlert = Boolean(payload.oneCellLeftAlert);
        }

        const now = nowIso();
        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'rules_updated',
          playerId: null,
          cellIndex: null,
          at: now,
        });

        return { ok: true, result: {}, shouldPersist: true };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
      };
    });
  }

  async reviewClaim(
    payload: AdminReviewClaimPayload
  ): Promise<
    | (AdminReviewClaimAck & {
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      })
    | AckError
  > {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }
    const targetIdCheck = validatePlayerId(payload.targetPlayerId);
    if (!targetIdCheck.ok) return targetIdCheck;
    if (payload.decision !== 'approve' && payload.decision !== 'reject') {
      return fail('INVALID_PAYLOAD', 'Décision invalide (approve ou reject attendu).');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<{
        cell: RoomCell;
        event: RoomEvent;
        lastActivityAt: string;
        round: number;
      }>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        const roundObj = room.rounds.find((r) => r.round === room.currentRound);
        if (!roundObj || payload.round !== room.currentRound) {
          return fail('INVALID_PAYLOAD', 'Manche invalide ou obsolète.');
        }
        if (
          !Number.isInteger(payload.cellIndex) ||
          payload.cellIndex < 0 ||
          payload.cellIndex >= roundObj.cells.length
        ) {
          return fail('INVALID_PAYLOAD', 'Index de case invalide.');
        }

        const cell = roundObj.cells[payload.cellIndex];
        const claimIdx = cell.claims.findIndex(
          (c) => c.playerId === payload.targetPlayerId && c.status === 'pending'
        );
        if (claimIdx === -1) {
          return fail('CLAIM_NOT_FOUND', 'Aucune demande en attente pour ce joueur sur cette case.');
        }

        const now = nowIso();
        if (payload.decision === 'approve') {
          cell.claims[claimIdx] = {
            ...cell.claims[claimIdx],
            status: 'approved',
            at: now,
          };
        } else {
          cell.claims.splice(claimIdx, 1);
        }

        const event: RoomEvent = {
          id: generateEventId(),
          round: room.currentRound,
          type: payload.decision === 'approve' ? 'cell_claim_approved' : 'cell_claim_rejected',
          playerId: payload.targetPlayerId,
          cellIndex: payload.cellIndex,
          at: now,
        };
        appendRoomEvent(room, event);
        room.lastActivityAt = now;

        return {
          ok: true,
          result: {
            cell: { ...cell, claims: [...cell.claims] },
            event,
            lastActivityAt: now,
            round: room.currentRound,
          },
          shouldPersist: true,
        };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        cellIndex: payload.cellIndex,
        cell: outcome.result.cell,
        decision: payload.decision,
        event: outcome.result.event,
        lastActivityAt: outcome.result.lastActivityAt,
        round: outcome.result.round,
      };
    });
  }

  async updateStatus(payload: AdminUpdateStatusPayload): Promise<AdminUpdateStatusAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<Record<string, never>>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        const now = nowIso();
        let timer = room.timer ?? createDefaultTimer(room.createdAt, room.status === 'active');

        if (payload.timerDurationSeconds !== undefined) {
          if (payload.timerDurationSeconds === null) {
            timer = { ...timer, durationSeconds: null };
          } else {
            const d = Number(payload.timerDurationSeconds);
            if (!Number.isInteger(d) || d < 1 || d > MAX_TIMER_DURATION_SECONDS) {
              return fail(
                'INVALID_PAYLOAD',
                `La durée du chronomètre doit être comprise entre 1 et ${MAX_TIMER_DURATION_SECONDS} secondes.`
              );
            }
            timer = { ...timer, durationSeconds: d };
          }
        }

        if (payload.timerEnabled !== undefined) {
          timer = { ...timer, enabled: Boolean(payload.timerEnabled) };
        }

        if (payload.resetTimer) {
          timer = {
            ...timer,
            startedAt: room.status === 'active' ? now : null,
            runningSince: room.status === 'active' ? now : null,
            elapsedMs: 0,
          };
        }

        if (payload.status !== undefined) {
          if (!isRoomStatus(payload.status)) {
            return fail('INVALID_PAYLOAD', 'État de partie invalide.');
          }

          if (payload.status !== room.status) {
            if (room.status === 'active') {
              timer = settleTimer(timer, now);
            }
            room.status = payload.status;

            if (payload.status === 'active') {
              timer = {
                ...timer,
                startedAt: timer.startedAt ?? now,
                runningSince: now,
              };
            } else if (payload.status === 'waiting') {
              timer = {
                ...timer,
                startedAt: null,
                runningSince: null,
                elapsedMs: 0,
              };
            } else {
              // paused ou finished
              timer = {
                ...timer,
                runningSince: null,
              };
            }
          }
        }

        room.timer = timer;
        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'room_status_changed',
          playerId: null,
          cellIndex: null,
          at: now,
        });

        return { ok: true, result: {}, shouldPersist: true };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
      };
    });
  }

  async startNewRound(payload: AdminNewRoundPayload): Promise<AdminNewRoundAck> {
    if (!isPlainObject(payload)) {
      return fail('INVALID_PAYLOAD', 'Charge utile invalide.');
    }
    const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      return fail('INVALID_PAYLOAD', 'Code de salle invalide.');
    }

    return this.withRoomLock(code, async () => {
      const outcome = await this.mutateRoomWithRetry<Record<string, never>>(code, (room) => {
        const authErr = this.verifyAdmin(payload.adminKey, room);
        if (authErr) return authErr;

        const currentRoundObj = room.rounds.find((r) => r.round === room.currentRound);
        if (!currentRoundObj) {
          return fail('INVALID_PAYLOAD', 'Manche courante introuvable.');
        }

        const freeCenter = room.size % 2 === 1 && room.settings.freeCenter;
        const centerIdx = freeCenter ? getCenterCellIndex(room.size) : null;
        const neededNonCenter = room.size * room.size - (centerIdx !== null ? 1 : 0);

        let nextCells: RoomCell[];
        if (payload.shuffle) {
          const existingCenterCell =
            centerIdx !== null && currentRoundObj.cells[centerIdx]
              ? {
                  text: currentRoundObj.cells[centerIdx].text,
                  emoji: currentRoundObj.cells[centerIdx].emoji,
                }
              : { text: DEFAULT_FREE_CENTER_TEXT, emoji: DEFAULT_FREE_CENTER_EMOJI };

          const poolItems = room.pool ?? [];
          const usePool = poolItems.length >= neededNonCenter;
          const candidates: GridProposal[] = usePool
            ? poolItems
            : currentRoundObj.cells
                .filter((_, idx) => idx !== centerIdx)
                .map((c) => ({ text: c.text, emoji: c.emoji }));

          const shuffledProposals = buildGridFromProposals(room.size, freeCenter, candidates, {
            freeCenterCell: existingCenterCell,
            shuffle: true,
          });
          nextCells = proposalsToRoomCells(room.size, freeCenter, shuffledProposals);
        } else {
          nextCells = currentRoundObj.cells.map((c) => ({
            text: c.text,
            emoji: c.emoji,
            isFreeCenter: Boolean(c.isFreeCenter),
            claims: [],
          }));
        }

        const now = nowIso();
        // Archive la manche précédente et garde tous les joueurs
        if (!currentRoundObj.endedAt) {
          currentRoundObj.endedAt = now;
        }

        room.currentRound += 1;
        room.status = 'active';
        room.rounds.push({
          round: room.currentRound,
          cells: nextCells,
          startedAt: now,
          endedAt: null,
        });

        const prevTimer = room.timer ?? createDefaultTimer(now, true);
        room.timer = {
          ...prevTimer,
          startedAt: now,
          runningSince: now,
          elapsedMs: 0,
        };

        room.lastActivityAt = now;
        appendRoomEvent(room, {
          id: generateEventId(),
          round: room.currentRound,
          type: 'round_started',
          playerId: null,
          cellIndex: null,
          at: now,
        });

        return { ok: true, result: {}, shouldPersist: true };
      });

      if (!outcome.ok) return outcome;
      return {
        ok: true,
        room: this.toPublicRoomState(outcome.room),
      };
    });
  }
}
