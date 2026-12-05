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
import { isOriginAllowed, parseAllowedOrigins } from './originPolicy.ts';
import { RoomManager } from './roomManager.ts';
import {
  createOwnerDriveFolder,
  DriveRoomStore,
  getOwnerDriveFolderMetadata,
  listOwnerDriveFolders,
  validateOwnerAccessToken,
} from './storage/drive.ts';
import type { RoomStore } from './storage/types.ts';

export interface CreateBingoServerOptions {
  store: RoomStore;
  allowedOrigins?: string;
  appUrl?: string;
  presenceFlushIntervalMs?: number;
  allowMissingOrigin?: boolean;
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
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

export function createBingoServer(options: CreateBingoServerOptions): BingoServerInstance {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  const allowedOrigins = parseAllowedOrigins(
    options.allowedOrigins ?? process.env.ALLOWED_ORIGINS
  );
  const appUrl = options.appUrl ?? process.env.APP_URL;
  const allowMissingOrigin = options.allowMissingOrigin ?? false;

  // CORS strict pour les appels REST cross-origin (ex: client sur GitHub Pages / Android)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(req, allowedOrigins, { appUrl, allowMissingOrigin: true })) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const roomManager = new RoomManager(options.store, {
    presenceFlushIntervalMs: options.presenceFlushIntervalMs,
  });

  // -------------------------------------------------------------------------
  // API REST : santé et configuration Drive du propriétaire
  // -------------------------------------------------------------------------

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      storage: options.store.getStatus(),
    });
  });

  app.get('/api/owner/drive/folders', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    try {
      const [owner, folders] = await Promise.all([
        validateOwnerAccessToken(token),
        listOwnerDriveFolders(token),
      ]);
      res.json({ ok: true, owner, folders });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Impossible de lister les dossiers Drive.';
      res.status(401).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/folders', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 80) {
      res.status(400).json({ ok: false, error: 'Nom de dossier invalide.' });
      return;
    }
    try {
      await validateOwnerAccessToken(token);
      const folder = await createOwnerDriveFolder(token, name);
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

    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive manquant.' });
      return;
    }
    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId.trim() : '';
    if (!folderId) {
      res.status(400).json({ ok: false, error: 'Identifiant de dossier requis.' });
      return;
    }

    try {
      const [owner, folder] = await Promise.all([
        validateOwnerAccessToken(token),
        getOwnerDriveFolderMetadata(token, folderId),
      ]);

      options.store.setOwnerSession({
        accessToken: token,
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
        storage: options.store.getStatus(),
        verification,
      });
    } catch (err) {
      options.store.clearOwnerSession();
      const message = err instanceof Error ? err.message : 'Échec de connexion à Google Drive.';
      res.status(400).json({ ok: false, error: message });
    }
  });

  app.post('/api/owner/drive/test', async (_req: Request, res: Response) => {
    if (!options.store.isConfigured()) {
      res.status(400).json({ ok: false, error: 'Google Drive non configuré.' });
      return;
    }
    try {
      const verification = await options.store.testRoundTrip();
      res.status(verification.ok ? 200 : 502).json({
        ok: verification.ok,
        verification,
        storage: options.store.getStatus(),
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
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: 'Authentification requise.' });
      return;
    }
    try {
      await validateOwnerAccessToken(token);
      options.store.clearOwnerSession();
      roomManager.clearCache();
      res.json({ ok: true, storage: options.store.getStatus() });
    } catch {
      res.status(401).json({ ok: false, error: 'Jeton Google Drive invalide.' });
    }
  });

  // -------------------------------------------------------------------------
  // Serveur HTTP + Socket.IO (WebSocket uniquement)
  // -------------------------------------------------------------------------

  const httpServer = http.createServer(app);

  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    transports: ['websocket'],
    allowUpgrades: false,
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

    socket.on('room:create', async (payload, ack) => {
      const result = await roomManager.createRoom(payload);
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:inspect', async (payload, ack) => {
      const result = await roomManager.inspectRoom(payload);
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:join', async (payload, ack) => {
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

      // Diffuse la liste des joueurs à jour aux autres membres de la salle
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
        });
      }
    });

    socket.on('player:update', async (payload, ack) => {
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
      const code = normalizeRoomCode(payload?.code ?? '');
      const serverTime = roomManager.recordPresencePing(code, payload?.playerId ?? '');
      if (code) {
        const snapshot = roomManager.getPresenceSnapshot(code);
        io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
      }
      if (typeof ack === 'function') {
        ack({ ok: true, serverTime });
      }
    });

    socket.on('reaction:send', async (payload, ack) => {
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
      const result = await roomManager.resyncRoom(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        await socket.join(`room:${code}`);
        joinedRooms.set(code, payload.playerId);
        const onlinePlayerIds = roomManager.markSocketOnline(code, payload.playerId, socket.id);
        io.to(`room:${code}`).emit('room:presence', { code, onlinePlayerIds });
        result.room.players = result.room.players.map((p) => ({
          ...p,
          online: !p.excluded && onlinePlayerIds.includes(p.id),
        }));
      }
      if (typeof ack === 'function') ack(result);
    });

    // -----------------------------------------------------------------------
    // Actions Admin — Étape 2 (toutes vérifiées côté serveur via adminKey)
    // -----------------------------------------------------------------------

    socket.on('room:update_meta', async (payload, ack) => {
      const result = await roomManager.updateRoomMeta(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:update_cell', async (payload, ack) => {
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
      const result = await roomManager.updateGrid(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:shuffle', async (payload, ack) => {
      const result = await roomManager.shuffleGrid(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:duplicate', async (payload, ack) => {
      const result = await roomManager.duplicateRoom(payload);
      if (typeof ack === 'function') ack(result);
    });

    socket.on('admin:rename_player', async (payload, ack) => {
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
      const result = await roomManager.kickPlayer(payload);
      if (!result.ok) {
        if (typeof ack === 'function') ack(result);
        return;
      }
      const code = normalizeRoomCode(result.room.code);
      // Notifie et retire immédiatement les sockets du joueur exclu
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
      const onlinePlayerIds = roomManager.getOnlinePlayerIds(code);
      io.to(`room:${code}`).emit('room:presence', { code, onlinePlayerIds });
      io.to(`room:${code}`).emit('room:state', { room: result.room });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          room: result.room,
          kickedPlayerId: result.kickedPlayerId,
        });
      }
    });

    // -----------------------------------------------------------------------
    // Actions Admin — Étape 3 : règles, approbation, état/chrono, nouvelle manche
    // -----------------------------------------------------------------------

    socket.on('admin:update_rules', async (payload, ack) => {
      const result = await roomManager.updateRules(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('admin:review_claim', async (payload, ack) => {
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
      const result = await roomManager.updateStatus(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('room:new_round', async (payload, ack) => {
      const result = await roomManager.startNewRound(payload);
      if (result.ok) {
        const code = normalizeRoomCode(result.room.code);
        io.to(`room:${code}`).emit('room:state', { room: result.room });
      }
      if (typeof ack === 'function') ack(result);
    });

    socket.on('disconnect', () => {
      for (const [code, playerId] of joinedRooms.entries()) {
        roomManager.markSocketOffline(code, playerId, socket.id);
        const snapshot = roomManager.getPresenceSnapshot(code);
        io.to(`room:${code}`).emit('room:presence', { code, ...snapshot });
      }
      joinedRooms.clear();
    });
  });

  const close = async (): Promise<void> => {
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
