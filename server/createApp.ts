import http from 'node:http';
import express, { type Express, type Request, type Response } from 'express';
import { Server as SocketIOServer } from 'socket.io';
import {
  MIN_PROTOCOL_VERSION,
  normalizeRoomCode,
  OUTDATED_CLIENT_MESSAGE,
  PROTOCOL_VERSION,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '../shared/protocol.ts';
import {
  AI_MAX_EXISTING_TEXTS,
  AI_PROPOSAL_MAX_COUNT,
  AI_PROPOSAL_MIN_COUNT,
  AI_THEME_MAX_LENGTH,
  AI_THEME_MIN_LENGTH,
  AI_TONE_MAX_LENGTH,
  AI_TONE_MIN_LENGTH,
  GeminiServiceError,
  suggestBingoCellsWithGemini,
  type SuggestCellsFn,
} from './gemini.ts';
import { DriveHandoffStore } from './driveHandoff.ts';
import { isOriginAllowed, parseAllowedOrigins } from './originPolicy.ts';
import { SlidingWindowRateLimiter } from './rateLimiter.ts';
import { RoomManager } from './roomManager.ts';
import {
  createOwnerDriveFolder,
  DriveRoomStore,
  getOwnerDriveFolderMetadata,
  listOwnerDriveFolders,
  validateOwnerAccessToken,
  type DriveFolderItem,
} from './storage/drive.ts';
import type { RoomStore } from './storage/types.ts';

export interface OwnerDriveOperations {
  validateOwnerAccessToken: (
    accessToken: string
  ) => Promise<{ email: string | null; displayName: string | null }>;
  listOwnerDriveFolders: (accessToken: string) => Promise<DriveFolderItem[]>;
  createOwnerDriveFolder: (accessToken: string, folderName: string) => Promise<DriveFolderItem>;
  getOwnerDriveFolderMetadata: (accessToken: string, folderId: string) => Promise<DriveFolderItem>;
}

export interface CreateBingoServerOptions {
  store: RoomStore;
  allowedOrigins?: string;
  appUrl?: string;
  presenceFlushIntervalMs?: number;
  allowMissingOrigin?: boolean;
  /** Limite d'événements Socket.IO par connexion (défaut : 40 / 10 s) */
  connectionRateLimit?: { maxRequests: number; windowMs: number };
  /** Limite de créations de salles par IP/connexion (défaut : 6 / 10 min) */
  roomCreateRateLimit?: { maxRequests: number; windowMs: number };
  /** Quota d'appels IA par salle (défaut : 5 appels / 60 min) */
  aiRoomQuota?: { maxRequests: number; windowMs: number };
  /** Générateur IA injectable (tests automatisés) */
  suggestCells?: SuggestCellsFn;
  /** Opérations Drive propriétaire injectables (tests automatisés) */
  ownerDriveOps?: Partial<OwnerDriveOperations>;
  /** Intervalle minimal entre deux nettoyages Drive (défaut : 1 h) */
  cleanupIntervalMs?: number;
  /** Durée d'inactivité avant suppression (défaut : 30 jours) */
  inactiveMaxAgeMs?: number;
  /** Suppression définitive (true) ou mise à la corbeille (false, défaut) */
  deletePermanently?: boolean;
}

export interface BingoServerInstance {
  app: Express;
  httpServer: http.Server;
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
  roomManager: RoomManager;
  close: () => Promise<void>;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const match = /^Bearer\s+([^\s]{10,4096})$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

function getClientIp(req: http.IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function createBingoServer(options: CreateBingoServerOptions): BingoServerInstance {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '128kb' }));

  const allowedOrigins = parseAllowedOrigins(
    options.allowedOrigins ?? process.env.ALLOWED_ORIGINS
  );
  const appUrl = options.appUrl ?? process.env.APP_URL;
  const allowMissingOrigin = options.allowMissingOrigin ?? false;

  const restLimiter = new SlidingWindowRateLimiter({
    maxRequests: 30,
    windowMs: 60_000,
  });
  const connectionLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.connectionRateLimit?.maxRequests ?? 40,
    windowMs: options.connectionRateLimit?.windowMs ?? 10_000,
  });
  const roomCreateLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.roomCreateRateLimit?.maxRequests ?? 6,
    windowMs: options.roomCreateRateLimit?.windowMs ?? 10 * 60_000,
  });

  const envAiMaxCalls = Number(process.env.AI_ROOM_MAX_CALLS);
  const envAiWindowMinutes = Number(process.env.AI_ROOM_WINDOW_MINUTES);
  const aiRoomMaxRequests =
    options.aiRoomQuota?.maxRequests ??
    (Number.isInteger(envAiMaxCalls) && envAiMaxCalls >= 1 && envAiMaxCalls <= 100
      ? envAiMaxCalls
      : 5);
  const aiRoomWindowMs =
    options.aiRoomQuota?.windowMs ??
    (Number.isFinite(envAiWindowMinutes) && envAiWindowMinutes >= 1 && envAiWindowMinutes <= 1440
      ? Math.round(envAiWindowMinutes * 60_000)
      : 60 * 60_000);
  const aiRoomLimiter = new SlidingWindowRateLimiter({
    maxRequests: aiRoomMaxRequests,
    windowMs: aiRoomWindowMs,
  });
  const suggestCellsImpl: SuggestCellsFn = options.suggestCells ?? suggestBingoCellsWithGemini;

  // En-têtes de sécurité de base (compatibles iframe preview) + CORS strict
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const origin = req.headers.origin;
    if (origin) {
      const allowed = isOriginAllowed(req, allowedOrigins, {
        appUrl,
        allowMissingOrigin: false,
      });
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      } else if (req.path.startsWith('/api/') && req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(403).json({ ok: false, error: 'Origine non autorisée.' });
        return;
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const handoffClaimLimiter = new SlidingWindowRateLimiter({
    maxRequests: 45,
    windowMs: 60_000,
  });
  const driveHandoffStore = new DriveHandoffStore();
  const ownerDriveOps: OwnerDriveOperations = {
    validateOwnerAccessToken:
      options.ownerDriveOps?.validateOwnerAccessToken ?? validateOwnerAccessToken,
    listOwnerDriveFolders:
      options.ownerDriveOps?.listOwnerDriveFolders ?? listOwnerDriveFolders,
    createOwnerDriveFolder:
      options.ownerDriveOps?.createOwnerDriveFolder ?? createOwnerDriveFolder,
    getOwnerDriveFolderMetadata:
      options.ownerDriveOps?.getOwnerDriveFolderMetadata ?? getOwnerDriveFolderMetadata,
  };

  const resolveOwnerBearerToken = (
    req: Request
  ): { rawBearer: string; accessToken: string } | { error: string } | null => {
    const rawBearer = extractBearerToken(req);
    if (!rawBearer) return null;
    const resolved = driveHandoffStore.resolveSetupToken(rawBearer);
    if (resolved.isSetupToken) {
      if (!resolved.accessToken) {
        return { error: 'Session Google Drive expirée. Reconnectez-vous avec Google.' };
      }
      return { rawBearer, accessToken: resolved.accessToken };
    }
    return { rawBearer, accessToken: rawBearer };
  };

  // Limitation de débit sur les endpoints d'administration Drive
  app.use('/api/owner/drive', (req, res, next) => {
    const limiter = req.path === '/handoff/claim' ? handoffClaimLimiter : restLimiter;
    const key = req.path === '/handoff/claim' ? `handoff-claim:${getClientIp(req)}` : getClientIp(req);
    const decision = limiter.consume(key);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(decision.retryAfterMs / 1000)));
      res.status(429).json({
        ok: false,
        error: 'Trop de requêtes. Patientez quelques instants avant de réessayer.',
      });
      return;
    }
    next();
  });

  const deletePermanently =
    options.deletePermanently ??
    (process.env.DRIVE_DELETE_PERMANENTLY?.trim().toLowerCase() === 'true');

  const roomManager = new RoomManager(options.store, {
    presenceFlushIntervalMs: options.presenceFlushIntervalMs,
    cleanupIntervalMs: options.cleanupIntervalMs,
    inactiveMaxAgeMs: options.inactiveMaxAgeMs,
    deletePermanently,
  });

  // -------------------------------------------------------------------------
  // API REST : santé (sans aucun secret ni folderId) & configuration Drive propriétaire
  // -------------------------------------------------------------------------

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      storage: options.store.getPublicStatus(),
    });
  });

  app.get('/api/rooms/recent', async (req: Request, res: Response) => {
    const origin = req.headers.origin;
    if (
      origin &&
      !isOriginAllowed(req, allowedOrigins, {
        appUrl,
        allowMissingOrigin: false,
      })
    ) {
      res.status(403).json({ ok: false, error: 'Origine non autorisée.' });
      return;
    }

    const decision = restLimiter.consume(`recent-rooms:${getClientIp(req)}`);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(decision.retryAfterMs / 1000)));
      res.status(429).json({
        ok: false,
        error: 'Trop de requêtes. Patientez quelques instants avant d’actualiser.',
      });
      return;
    }

    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 12;
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(20, Math.floor(rawLimit)) : 12;

    if (!options.store.isConfigured()) {
      res.json({
        ok: true,
        configured: false,
        rooms: [],
      });
      return;
    }

    try {
      const rooms = await roomManager.listRecentRooms(limit);
      res.json({
        ok: true,
        configured: true,
        rooms,
      });
    } catch {
      res.status(502).json({
        ok: false,
        error: 'Impossible de charger la liste des parties récentes pour le moment.',
      });
    }
  });

  app.post('/api/rooms/admin', async (req: Request, res: Response) => {
    const origin = req.headers.origin;
    if (
      origin &&
      !isOriginAllowed(req, allowedOrigins, {
        appUrl,
        allowMissingOrigin: false,
      })
    ) {
      res.status(403).json({ ok: false, error: 'Origine non autorisée.' });
      return;
    }

    const decision = restLimiter.consume(`admin-rooms:${getClientIp(req)}`);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(decision.retryAfterMs / 1000)));
      res.status(429).json({
        ok: false,
        error: 'Trop de requêtes. Patientez quelques instants avant d’actualiser.',
      });
      return;
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ ok: false, error: 'Identifiants appareil invalides.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const playerId = typeof body.playerId === 'string' ? body.playerId.trim() : '';
    const playerSecret = typeof body.playerSecret === 'string' ? body.playerSecret : '';
    const rawLimit = typeof body.limit === 'number' ? body.limit : 12;
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(20, Math.floor(rawLimit)) : 12;

    if (playerId.length < 8 || playerId.length > 80 || playerSecret.length < 16 || playerSecret.length > 160) {
      res.status(400).json({ ok: false, error: 'Identité d’appareil invalide.' });
      return;
    }

    if (!options.store.isConfigured()) {
      res.json({
        ok: true,
        configured: false,
        rooms: [],
      });
      return;
    }

    try {
      const rooms = await roomManager.listAdminRooms(playerId, playerSecret, limit);
      res.json({
        ok: true,
        configured: true,
        rooms,
      });
    } catch {
      res.status(502).json({
        ok: false,
        error: 'Impossible de charger vos salles administrateur pour le moment.',
      });
    }
  });

  // Relais PKCE (S256) pour la connexion Google Drive depuis l'application Android
  app.post('/api/owner/drive/handoff/start', (req: Request, res: Response) => {
    const result = driveHandoffStore.start(req.body?.challenge);
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json(result);
  });

  app.post('/api/owner/drive/handoff/complete', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    try {
      const owner = await ownerDriveOps.validateOwnerAccessToken(token);
      const completed = driveHandoffStore.complete(req.body?.handoffId, token, owner.email);
      if (!completed.ok) {
        res.status(completed.statusCode).json({ ok: false, error: completed.error });
        return;
      }
      res.json({ ok: true, owner: { email: owner.email } });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Jeton Google Drive invalide ou refusé.';
      res.status(401).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/handoff/claim', (req: Request, res: Response) => {
    const result = driveHandoffStore.claim(req.body?.handoffId, req.body?.verifier);
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.json(result);
  });

  app.get('/api/owner/drive/folders', async (req: Request, res: Response) => {
    const auth = resolveOwnerBearerToken(req);
    if (!auth) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    if ('error' in auth) {
      res.status(401).json({ ok: false, error: auth.error });
      return;
    }
    try {
      const [owner, folders] = await Promise.all([
        ownerDriveOps.validateOwnerAccessToken(auth.accessToken),
        ownerDriveOps.listOwnerDriveFolders(auth.accessToken),
      ]);
      res.json({ ok: true, owner, folders });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Impossible de lister les dossiers Drive.';
      res.status(401).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/folders', async (req: Request, res: Response) => {
    const auth = resolveOwnerBearerToken(req);
    if (!auth) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    if ('error' in auth) {
      res.status(401).json({ ok: false, error: auth.error });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 80) {
      res.status(400).json({ ok: false, error: 'Nom de dossier invalide.' });
      return;
    }
    try {
      await ownerDriveOps.validateOwnerAccessToken(auth.accessToken);
      const folder = await ownerDriveOps.createOwnerDriveFolder(auth.accessToken, name);
      res.json({ ok: true, folder });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Impossible de créer le dossier Drive.';
      res.status(400).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/connect', async (req: Request, res: Response) => {
    if (!(options.store instanceof DriveRoomStore)) {
      res.status(400).json({ ok: false, error: 'Le serveur ne tourne pas avec DriveRoomStore.' });
      return;
    }
    const status = options.store.getStatus();
    if (status.mode === 'drive-env') {
      res.status(409).json({
        ok: false,
        error: 'Google Drive est déjà configuré par les variables d’environnement serveur.',
      });
      return;
    }

    const auth = resolveOwnerBearerToken(req);
    if (!auth) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    if ('error' in auth) {
      res.status(401).json({ ok: false, error: auth.error });
      return;
    }
    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId.trim() : '';
    if (!folderId || !/^[a-zA-Z0-9_-]{5,128}$/.test(folderId)) {
      res.status(400).json({ ok: false, error: 'Identifiant de dossier invalide.' });
      return;
    }

    try {
      const [owner, folder] = await Promise.all([
        ownerDriveOps.validateOwnerAccessToken(auth.accessToken),
        ownerDriveOps.getOwnerDriveFolderMetadata(auth.accessToken, folderId),
      ]);

      options.store.setOwnerSession({
        accessToken: auth.accessToken,
        folderId: folder.id,
        folderName: folder.name,
        ownerEmail: owner.email,
      });
      roomManager.clearCache();

      const verification = await options.store.testRoundTrip();
      if (!verification.ok) {
        options.store.clearOwnerSession();
        res.status(502).json({
          ok: false,
          error: verification.message,
          verification,
        });
        return;
      }

      res.json({
        ok: true,
        storage: options.store.getPublicStatus(),
        verification,
      });
    } catch (err) {
      options.store.clearOwnerSession();
      const message = err instanceof Error ? err.message : 'Échec de connexion à Google Drive.';
      res.status(400).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/test', async (req: Request, res: Response) => {
    if (!options.store.isConfigured()) {
      res.status(400).json({ ok: false, error: 'Google Drive non configuré.' });
      return;
    }

    const status = options.store.getStatus();
    // Empêche tout visiteur non authentifié de déclencher des écritures de diagnostic Drive
    if (status.mode === 'drive-owner-session') {
      const auth = resolveOwnerBearerToken(req);
      if (!auth) {
        res.status(401).json({ ok: false, error: 'Authentification propriétaire requise.' });
        return;
      }
      if ('error' in auth) {
        res.status(401).json({ ok: false, error: auth.error });
        return;
      }
      try {
        await ownerDriveOps.validateOwnerAccessToken(auth.accessToken);
      } catch {
        res.status(401).json({ ok: false, error: 'Jeton Google Drive invalide.' });
        return;
      }
    } else if (
      status.mode === 'drive-env' &&
      process.env.ENABLE_DRIVE_TEST_ENDPOINT !== 'true'
    ) {
      res.status(403).json({
        ok: false,
        error: 'Le test Drive à distance est désactivé en mode serveur autonome.',
      });
      return;
    }

    try {
      const verification = await options.store.testRoundTrip();
      res.status(verification.ok ? 200 : 502).json({
        ok: verification.ok,
        verification,
        storage: options.store.getPublicStatus(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Échec du test Drive.';
      res.status(502).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/disconnect', async (req: Request, res: Response) => {
    if (!(options.store instanceof DriveRoomStore)) {
      res.status(400).json({ ok: false, error: 'Opération non applicable.' });
      return;
    }
    const auth = resolveOwnerBearerToken(req);
    if (!auth) {
      res.status(401).json({ ok: false, error: 'Authentification requise.' });
      return;
    }
    if ('error' in auth) {
      res.status(401).json({ ok: false, error: auth.error });
      return;
    }
    try {
      await ownerDriveOps.validateOwnerAccessToken(auth.accessToken);
      driveHandoffStore.revokeSetupToken(auth.rawBearer);
      options.store.clearOwnerSession();
      roomManager.clearCache();
      res.json({ ok: true, storage: options.store.getPublicStatus() });
    } catch {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive invalide.' });
    }
  });

  // -------------------------------------------------------------------------
  // API REST : Propositions de cases IA via Gemini (admin uniquement, quota par salle)
  // -------------------------------------------------------------------------

  const stripControlChars = (raw: string): string =>
    raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  const formatWaitDuration = (seconds: number): string => {
    const safeSec = Math.max(1, Math.ceil(seconds));
    if (safeSec >= 60) {
      const mins = Math.ceil(safeSec / 60);
      return `${mins} min`;
    }
    return `${safeSec} s`;
  };

  app.get('/api/rooms/:code/suggest-cells/quota', async (req: Request, res: Response) => {
    const ipDecision = restLimiter.consume(`ai-quota:${getClientIp(req)}`);
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(ipDecision.retryAfterMs / 1000)));
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Trop de requêtes. Patientez quelques instants.',
      });
      return;
    }

    const adminKey = extractBearerToken(req);
    if (!adminKey) {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED_ADMIN',
        error: 'Authentification administrateur requise.',
      });
      return;
    }

    const rawCode = typeof req.params.code === 'string' ? req.params.code : '';
    const auth = await roomManager.verifyRoomAdmin(rawCode, adminKey);
    if (!auth.ok) {
      const statusCode =
        auth.code === 'ROOM_NOT_FOUND'
          ? 404
          : auth.code === 'UNAUTHORIZED_ADMIN'
            ? 403
            : auth.code === 'INVALID_PAYLOAD'
              ? 400
              : 503;
      res.status(statusCode).json(auth);
      return;
    }

    const snapshot = aiRoomLimiter.inspect(auth.code);
    res.json({
      ok: true,
      quota: {
        used: snapshot.used,
        limit: snapshot.limit,
        remaining: snapshot.remaining,
        resetInSeconds: Math.ceil(snapshot.retryAfterMs / 1000),
      },
    });
  });

  app.post('/api/rooms/:code/suggest-cells', async (req: Request, res: Response) => {
    const ipDecision = restLimiter.consume(`ai-suggest:${getClientIp(req)}`);
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(ipDecision.retryAfterMs / 1000)));
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Trop de requêtes. Patientez quelques instants avant de réessayer.',
      });
      return;
    }

    const adminKey = extractBearerToken(req);
    if (!adminKey) {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED_ADMIN',
        error: 'Action réservée à l’administrateur (clé admin manquante).',
      });
      return;
    }

    const rawCode = typeof req.params.code === 'string' ? req.params.code : '';
    const auth = await roomManager.verifyRoomAdmin(rawCode, adminKey);
    if (!auth.ok) {
      const statusCode =
        auth.code === 'ROOM_NOT_FOUND'
          ? 404
          : auth.code === 'UNAUTHORIZED_ADMIN'
            ? 403
            : auth.code === 'INVALID_PAYLOAD'
              ? 400
              : 503;
      res.status(statusCode).json(auth);
      return;
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ ok: false, code: 'INVALID_PAYLOAD', error: 'Corps de requête invalide.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const theme = typeof body.theme === 'string' ? stripControlChars(body.theme).trim() : '';
    const tone = typeof body.tone === 'string' ? stripControlChars(body.tone).trim() : '';
    const count = Number(body.count);

    if (theme.length < AI_THEME_MIN_LENGTH || theme.length > AI_THEME_MAX_LENGTH) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: `Le thème doit contenir entre ${AI_THEME_MIN_LENGTH} et ${AI_THEME_MAX_LENGTH} caractères.`,
      });
      return;
    }

    if (tone.length < AI_TONE_MIN_LENGTH || tone.length > AI_TONE_MAX_LENGTH) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: `Le ton doit contenir entre ${AI_TONE_MIN_LENGTH} et ${AI_TONE_MAX_LENGTH} caractères.`,
      });
      return;
    }

    if (
      !Number.isInteger(count) ||
      count < AI_PROPOSAL_MIN_COUNT ||
      count > AI_PROPOSAL_MAX_COUNT
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: `Le nombre de cases doit être un entier entre ${AI_PROPOSAL_MIN_COUNT} et ${AI_PROPOSAL_MAX_COUNT}.`,
      });
      return;
    }

    let existingTexts: string[] = [];
    if (body.existingTexts !== undefined) {
      if (!Array.isArray(body.existingTexts)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_PAYLOAD',
          error: 'Le champ existingTexts doit être une liste de textes.',
        });
        return;
      }
      existingTexts = body.existingTexts
        .filter((item): item is string => typeof item === 'string')
        .map((item) => stripControlChars(item).trim())
        .filter((item) => item.length > 0)
        .slice(0, AI_MAX_EXISTING_TEXTS);
    }

    // Ne pas consommer le quota salle si la clé Gemini serveur est absente (en mode Gemini par défaut)
    if (!options.suggestCells && !(process.env.GEMINI_API_KEY?.trim())) {
      const snapshot = aiRoomLimiter.inspect(auth.code);
      res.status(503).json({
        ok: false,
        code: 'AI_NOT_CONFIGURED',
        error: 'La génération de propositions IA n’est pas configurée sur le serveur.',
        quota: {
          used: snapshot.used,
          limit: snapshot.limit,
          remaining: snapshot.remaining,
          resetInSeconds: Math.ceil(snapshot.retryAfterMs / 1000),
        },
      });
      return;
    }

    const quotaDecision = aiRoomLimiter.consume(auth.code);
    if (!quotaDecision.allowed) {
      const resetInSeconds = Math.max(1, Math.ceil(quotaDecision.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(resetInSeconds));
      res.status(429).json({
        ok: false,
        code: 'AI_ROOM_QUOTA_EXCEEDED',
        error: `Quota de propositions IA atteint pour cette salle (${aiRoomMaxRequests}/${aiRoomMaxRequests} appels utilisés). Réessayez dans ${formatWaitDuration(resetInSeconds)}.`,
        quota: {
          used: aiRoomMaxRequests,
          limit: aiRoomMaxRequests,
          remaining: 0,
          resetInSeconds,
        },
      });
      return;
    }

    const afterConsume = aiRoomLimiter.inspect(auth.code);
    const quotaPayload = {
      used: afterConsume.used,
      limit: afterConsume.limit,
      remaining: afterConsume.remaining,
      resetInSeconds: Math.ceil(afterConsume.retryAfterMs / 1000),
    };

    try {
      const proposals = await suggestCellsImpl({
        theme,
        tone,
        count,
        existingTexts,
      });
      res.json({
        ok: true,
        proposals,
        quota: quotaPayload,
      });
    } catch (err) {
      if (err instanceof GeminiServiceError) {
        res.status(err.httpStatus).json({
          ok: false,
          code: err.code,
          error: err.message,
          quota: quotaPayload,
        });
        return;
      }
      res.status(502).json({
        ok: false,
        code: 'AI_UPSTREAM_ERROR',
        error: 'Impossible de générer les propositions pour le moment. Réessayez.',
        quota: quotaPayload,
      });
    }
  });

  // -------------------------------------------------------------------------
  // Serveur HTTP + Socket.IO (WebSocket uniquement)
  // -------------------------------------------------------------------------

  const httpServer = http.createServer(app);

  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    transports: ['websocket'],
    allowUpgrades: false,
    maxHttpBufferSize: 128 * 1024, // 128 Ko max par message WebSocket
    allowRequest: (req, callback) => {
      const allowed = isOriginAllowed(req, allowedOrigins, {
        appUrl,
        allowMissingOrigin,
      });
      if (!allowed) {
        callback('Origine non autorisée', false);
        return;
      }
      callback(null, true);
    },
  });

  // Vérification obligatoire de PROTOCOL_VERSION à la connexion
  io.use((socket, next) => {
    const clientVersion = Number(socket.handshake.auth?.protocolVersion);
    if (!Number.isFinite(clientVersion) || clientVersion < MIN_PROTOCOL_VERSION) {
      next(new Error(OUTDATED_CLIENT_MESSAGE));
      return;
    }
    next();
  });

  io.on('connection', (socket) => {
    const joinedRooms = new Map<string, string>(); // roomCode -> playerId
    const clientIp = getClientIp(socket.request);

    const checkConnectionRate = (ack?: (res: never) => void): boolean => {
      const decision = connectionLimiter.consume(socket.id);
      if (!decision.allowed) {
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({
            ok: false,
            code: 'RATE_LIMITED',
            error: 'Trop de requêtes sur cette connexion. Patientez quelques secondes.',
          });
        }
        return false;
      }
      return true;
    };

    const checkRoomCreateRate = (ack?: (res: never) => void): boolean => {
      const decision = roomCreateLimiter.consume(clientIp);
      if (!decision.allowed) {
        const retrySec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({
            ok: false,
            code: 'RATE_LIMITED',
            error: `Trop de salles créées récemment. Réessayez dans ${retrySec} s.`,
            meta: { retryAfterSeconds: String(retrySec) },
          });
        }
        return false;
      }
      return true;
    };

    socket.on('room:create', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      if (!checkRoomCreateRate(ack as (res: never) => void)) return;
      const result = await roomManager.createRoom(payload);
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:inspect', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.inspectRoom(payload);
      if (typeof ack === 'function') ack(result);
    });

    // Mode TV lecture seule : rejoint le canal temps réel sans jamais s'inscrire ni être compté comme joueur
    socket.on('room:watch', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.inspectRoom({
        code: typeof payload?.code === 'string' ? payload.code : '',
      });
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }
      const code = normalizeRoomCode(result.room.code);
      await socket.join(`room:${code}`);
      if (typeof ack === 'function') {
        ack({ ok: true, room: result.room });
      }
    });

    socket.on('room:leave', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const code = normalizeRoomCode(typeof payload?.code === 'string' ? payload.code : '');
      if (code) {
        await socket.leave(`room:${code}`);
        const playerId = joinedRooms.get(code);
        if (playerId) {
          joinedRooms.delete(code);
          roomManager.markSocketOffline(code, playerId, socket.id);
          const snapshot = roomManager.getPresenceSnapshot(code);
          io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
        }
      }
      if (typeof ack === 'function') {
        ack({ ok: true, left: true });
      }
    });

    socket.on('room:join', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.joinRoom(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }

      const code = normalizeRoomCode(result.room.code);
      await socket.join(`room:${code}`);
      joinedRooms.set(code, result.self.id);

      const onlinePlayerIds = roomManager.markSocketOnline(code, result.self.id, socket.id);
      const refreshedPlayers = result.room.players.map((p) => ({
        ...p,
        online: onlinePlayerIds.includes(p.id),
      }));
      const refreshedRoom = { ...result.room, players: refreshedPlayers };
      const refreshedSelf =
        refreshedPlayers.find((p) => p.id === result.self.id) ?? { ...result.self, online: true };

      socket.to(`room:${code}`).emit('player:updated', {
        code,
        player: refreshedSelf,
        lastActivityAt: refreshedRoom.lastActivityAt,
      });
      const presenceSnapshot = roomManager.getPresenceSnapshot(code);
      io.to(`room:${code}`).emit('room:presence', { code, ...presenceSnapshot });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          room: refreshedRoom,
          self: refreshedSelf,
          isAdmin: result.isAdmin,
          ...(result.adminSessionToken ? { adminSessionToken: result.adminSessionToken } : {}),
        });
      }
    });

    socket.on('player:update', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.updatePlayer(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }

      const code = normalizeRoomCode(payload.code);
      io.to(`room:${code}`).emit('player:updated', {
        code,
        player: result.player,
        lastActivityAt: result.lastActivityAt ?? new Date().toISOString(),
      });

      if (typeof ack === 'function') {
        ack({ ok: true, player: result.player });
      }
    });

    socket.on('cell:claim', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.claimCell(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }

      const code = normalizeRoomCode(payload.code);
      io.to(`room:${code}`).emit('cell:updated', {
        code,
        round: result.round,
        cellIndex: result.cellIndex,
        claims: result.claims,
        event: result.event,
        lastActivityAt: result.lastActivityAt,
      });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          cellIndex: result.cellIndex,
          claim: result.claim,
          pendingApproval: result.pendingApproval,
        });
      }
    });

    socket.on('cell:unclaim', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.unclaimCell(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }

      const code = normalizeRoomCode(payload.code);
      io.to(`room:${code}`).emit('cell:updated', {
        code,
        round: result.round,
        cellIndex: result.cellIndex,
        claims: result.claims,
        event: result.event,
        lastActivityAt: result.lastActivityAt,
      });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          cellIndex: result.cellIndex,
          removedPlayerId: result.removedPlayerId,
        });
      }
    });

    socket.on('presence:ping', (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const code = normalizeRoomCode(typeof payload?.code === 'string' ? payload.code : '');
      const joinedPlayerId = code ? joinedRooms.get(code) : undefined;
      if (!code || !joinedPlayerId || joinedPlayerId !== payload?.playerId) {
        if (typeof ack === 'function') {
          ack({ ok: true, serverTime: new Date().toISOString() });
        }
        return;
      }
      const serverTime = roomManager.recordPresencePing(code, joinedPlayerId);
      const snapshot = roomManager.getPresenceSnapshot(code);
      io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
      if (typeof ack === 'function') {
        ack({ ok: true, serverTime });
      }
    });

    socket.on('reaction:send', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.sendReaction(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }
      io.to(`room:${result.code}`).emit('reaction:received', {
        id: result.id,
        code: result.code,
        playerId: result.playerId,
        pseudo: result.pseudo,
        color: result.color,
        emoji: result.emoji,
        at: result.at,
      });
      if (typeof ack === 'function') {
        ack({ ok: true, id: result.id, at: result.at });
      }
    });

    socket.on('room:resync', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.resyncRoom(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        await socket.join(`room:${code}`);
        joinedRooms.set(code, payload.playerId);
        const onlinePlayerIds = roomManager.markSocketOnline(code, payload.playerId, socket.id);
        const snapshot = roomManager.getPresenceSnapshot(code);
        io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
        result.room.players = result.room.players.map((p) => ({
          ...p,
          online: !p.excluded && onlinePlayerIds.includes(p.id),
        }));
      }
      if (typeof ack === 'function') ack(result);
    });

    // -----------------------------------------------------------------------
    // Actions Admin — Étapes 2 & 3 (toutes vérifiées côté serveur via adminKey)
    // -----------------------------------------------------------------------

    socket.on('room:update_meta', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.updateRoomMeta(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:update_cell', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.updateCell(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }

      const code = normalizeRoomCode(payload.code);
      io.to(`room:${code}`).emit('cell:updated', {
        code,
        round: result.round,
        cellIndex: result.cellIndex,
        claims: result.cell.claims,
        cell: result.cell,
        event: result.event,
        lastActivityAt: result.lastActivityAt,
      });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          cellIndex: result.cellIndex,
          cell: result.cell,
          clearedClaims: result.clearedClaims,
        });
      }
    });

    socket.on('room:update_grid', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.updateGrid(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:shuffle', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.shuffleGrid(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:duplicate', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      if (!checkRoomCreateRate(ack as (res: never) => void)) return;
      const result = await roomManager.duplicateRoom(payload);
      if (typeof ack === 'function') ack(result);
    });

    socket.on('admin:rename_player', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.renamePlayer(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }
      const code = normalizeRoomCode(payload.code);
      io.to(`room:${code}`).emit('player:updated', {
        code,
        player: result.player,
        lastActivityAt: result.lastActivityAt ?? new Date().toISOString(),
      });
      if (typeof ack === 'function') {
        ack({ ok: true, player: result.player });
      }
    });

    socket.on('admin:kick_player', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.kickPlayer(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }
      const code = normalizeRoomCode(result.room.code);
      for (const targetSocketId of result.kickedSocketIds) {
        const targetSocket = io.sockets.sockets.get(targetSocketId);
        if (targetSocket) {
          targetSocket.emit('room:kicked', {
            code,
            reason: 'Vous avez été exclu de cette salle par l’administrateur.',
            removedClaims: Boolean(payload.removeClaims),
          });
          await targetSocket.leave(`room:${code}`);
        }
      }
      const snapshot = roomManager.getPresenceSnapshot(code);
      io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
      io.to(`room:${code}`).emit('room:state', { room: result.room });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          room: result.room,
          kickedPlayerId: result.kickedPlayerId,
        });
      }
    });

    socket.on('admin:update_rules', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.updateRules(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('admin:review_claim', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.reviewClaim(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }
      const code = normalizeRoomCode(payload.code);
      io.to(`room:${code}`).emit('cell:updated', {
        code,
        round: result.round,
        cellIndex: result.cellIndex,
        claims: result.cell.claims,
        cell: result.cell,
        event: result.event,
        lastActivityAt: result.lastActivityAt,
      });
      if (typeof ack === 'function') {
        ack({
          ok: true,
          cellIndex: result.cellIndex,
          cell: result.cell,
          decision: result.decision,
        });
      }
    });

    socket.on('admin:update_status', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.updateStatus(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:new_round', async (payload, ack) => {
      if (!checkConnectionRate(ack as (res: never) => void)) return;
      const result = await roomManager.startNewRound(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('disconnect', () => {
      connectionLimiter.deleteKey(socket.id);
      for (const [code, playerId] of joinedRooms.entries()) {
        roomManager.markSocketOffline(code, playerId, socket.id);
        const snapshot = roomManager.getPresenceSnapshot(code);
        io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
      }
      joinedRooms.clear();
    });
  });

  const close = async (): Promise<void> => {
    driveHandoffStore.clear();
    roomManager.dispose();
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      if (httpServer.listening) {
        httpServer.close(() => resolve());
      } else {
        resolve();
      }
    });
  };

  return { app, httpServer, io, roomManager, close };
}
