import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import {
  createExportedGridJson,
  parseExportedGridJson,
  parseListTextToProposals,
} from '../shared/gridUtils.ts';
import {
  OUTDATED_CLIENT_MESSAGE,
  PROTOCOL_VERSION,
  type ClientToServerEvents,
  type ReactionReceivedEvent,
  type RoomPresenceEvent,
  type ServerToClientEvents,
} from '../shared/protocol.ts';
import { computeRoundScoring, computeRoundStatistics } from '../shared/scoring.ts';
import {
  DEFAULT_ROOM_SETTINGS,
  DEFAULT_WINNING_PATTERNS,
  type PublicRoomState,
  type RoomCell,
  type RoomEvent,
  type RoomRound,
  type RoomSettings,
} from '../shared/types.ts';
import {
  parseBingoLink,
  parseDriveAuthDeepLink,
  sanitizePublicShareUrl,
} from '../src/lib/deepLinks.ts';
import { buildHistoryCsv } from '../src/lib/exportUtils.ts';
import {
  ConnectionLifecycleMachine,
  DEFAULT_PAUSE_GRACE_MS,
} from '../src/lib/lifecycleMachine.ts';
import {
  DEFAULT_DEVICE_PREFERENCES,
  getPlayerInitials,
  getTextSizeMultiplier,
} from '../src/lib/preferences.ts';
import { createBingoServer, type BingoServerInstance } from '../server/createApp.ts';
import { parseAndSanitizeProposals } from '../server/gemini.ts';
import { executeWithBackoff, isRetryableDriveError } from '../server/rateLimiter.ts';
import {
  buildFindRoomByAppPropertiesQuery,
  buildFindRoomByNameQuery,
  buildInactiveRoomsQuery,
  buildRecentRoomsQuery,
  DriveRoomStore,
  escapeDriveQueryLiteral,
} from '../server/storage/drive.ts';
import { MemoryRoomStore } from '../server/storage/memory.ts';
import { GOOGLE_DRIVE_SCOPES } from '../src/auth/googleDriveAuth.ts';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function makeCells(count: number, prefix = 'Case') {
  return Array.from({ length: count }, (_, i) => ({
    text: `${prefix} ${i + 1}`,
    emoji: i % 2 === 0 ? '🎯' : '',
  }));
}

async function connectSocket(
  url: string,
  options?: { protocolVersion?: number; origin?: string }
): Promise<TestSocket> {
  const socket: TestSocket = createClient(url, {
    transports: ['websocket'],
    reconnection: false,
    auth:
      options?.protocolVersion !== undefined
        ? { protocolVersion: options.protocolVersion }
        : { protocolVersion: PROTOCOL_VERSION },
    extraHeaders: options?.origin ? { Origin: options.origin } : undefined,
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timeout de connexion Socket.IO'));
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });

  return socket;
}

describe('Bingo Live — Utilitaires de grille (Étape 2)', () => {
  it('importe une liste avec emojis et valide export/import JSON', () => {
    const proposals = parseListTextToProposals('🎵 Chanson\n\nUn café\n🔥 Danse improvisée');
    expect(proposals).toEqual([
      { emoji: '🎵', text: 'Chanson' },
      { emoji: '', text: 'Un café' },
      { emoji: '🔥', text: 'Danse improvisée' },
    ]);

    const exported = createExportedGridJson({
      title: 'Ma grille 3x3',
      description: 'Description test',
      size: 3,
      freeCenter: true,
      cells: makeCells(9, 'Item'),
      pool: makeCells(15, 'Réserve'),
    });

    const parsed = parseExportedGridJson(JSON.stringify(exported));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.title).toBe('Ma grille 3x3');
      expect(parsed.data.size).toBe(3);
      expect(parsed.data.freeCenter).toBe(true);
      expect(parsed.data.cells).toHaveLength(9);
      expect(parsed.data.pool).toHaveLength(15);
    }

    const bad = parseExportedGridJson('{not valid json');
    expect(bad.ok).toBe(false);
  });
});

describe('Bingo Live — Étapes 1 & 2 (Socket.IO + MemoryRoomStore)', () => {
  let store: MemoryRoomStore;
  let server: BingoServerInstance;
  let serverUrl: string;
  const ALLOWED_TEST_ORIGIN = 'https://bingo-test.example.com';

  beforeAll(async () => {
    store = new MemoryRoomStore();
    server = createBingoServer({
      store,
      allowedOrigins: ALLOWED_TEST_ORIGIN,
      presenceFlushIntervalMs: 180_000,
      allowMissingOrigin: false,
    });

    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    serverUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  it('refuse un client plus ancien avec "Mettez l\'application à jour"', async () => {
    await expect(
      connectSocket(serverUrl, {
        protocolVersion: PROTOCOL_VERSION - 1,
        origin: ALLOWED_TEST_ORIGIN,
      })
    ).rejects.toThrow(OUTDATED_CLIENT_MESSAGE);
  });

  it('refuse une origine non autorisée et accepte ALLOWED_ORIGINS', async () => {
    await expect(
      connectSocket(serverUrl, {
        protocolVersion: PROTOCOL_VERSION,
        origin: 'https://evil-origin.example.net',
      })
    ).rejects.toThrow();

    const okSocket = await connectSocket(serverUrl, {
      protocolVersion: PROTOCOL_VERSION,
      origin: ALLOWED_TEST_ORIGIN,
    });
    expect(okSocket.connected).toBe(true);
    okSocket.disconnect();
  });

  it('étape 1 : création, concurrence sur une case, annulation, profil dynamique, quota présence et conflit ETag 412', async () => {
    const socketA = await connectSocket(serverUrl, { origin: serverUrl });
    const socketB = await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN });

    try {
      const created = await socketA.emitWithAck('room:create', {
        title: 'Soirée Test',
        size: 5,
        cells: makeCells(25, 'Défi'),
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      expect(created.code).toHaveLength(6);
      expect(created.adminKey.length).toBeGreaterThanOrEqual(24);
      expect(created.room.rounds[0].cells).toHaveLength(25);

      const rawStored = await store.getRoom(created.code);
      expect(rawStored).not.toBeNull();
      expect(rawStored!.data.adminKeyHash).not.toBe(created.adminKey);
      expect(rawStored!.data.adminKeyHash.startsWith('sha256$')).toBe(true);

      const joinA = await socketA.emitWithAck('room:join', {
        code: created.code,
        playerId: 'player-a-uuid-1234',
        playerSecret: 'secret-player-a-very-long-random-value',
        pseudo: 'Alice',
        color: '#2563EB',
        adminKey: created.adminKey,
      });
      expect(joinA.ok).toBe(true);
      if (!joinA.ok) return;
      expect(joinA.isAdmin).toBe(true);

      const dupJoin = await socketB.emitWithAck('room:join', {
        code: created.code,
        playerId: 'player-b-uuid-5678',
        playerSecret: 'secret-player-b-very-long-random-value',
        pseudo: 'aLiCe',
        color: '#DC2626',
      });
      expect(dupJoin.ok).toBe(false);
      if (!dupJoin.ok) {
        expect(dupJoin.code).toBe('PSEUDO_TAKEN');
      }

      const joinB = await socketB.emitWithAck('room:join', {
        code: created.code,
        playerId: 'player-b-uuid-5678',
        playerSecret: 'secret-player-b-very-long-random-value',
        pseudo: 'Bruno',
        color: '#DC2626',
      });
      expect(joinB.ok).toBe(true);

      const [claimResA, claimResB] = await Promise.all([
        socketA.emitWithAck('cell:claim', {
          code: created.code,
          playerId: 'player-a-uuid-1234',
          playerSecret: 'secret-player-a-very-long-random-value',
          round: 1,
          cellIndex: 7,
        }),
        socketB.emitWithAck('cell:claim', {
          code: created.code,
          playerId: 'player-b-uuid-5678',
          playerSecret: 'secret-player-b-very-long-random-value',
          round: 1,
          cellIndex: 7,
        }),
      ]);

      const successes = [claimResA, claimResB].filter((r) => r.ok);
      const failures = [claimResA, claimResB].filter((r) => !r.ok);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      const loser = failures[0];
      if (!loser.ok) {
        expect(loser.code).toBe('CELL_ALREADY_CLAIMED');
        expect(loser.error).toMatch(/^Trop tard, (Alice|Bruno) a été plus rapide$/);
      }

      // Présence éphémère = 0 écriture store
      const writesBeforePing = store.writeCount;
      const pingRes = await socketA.emitWithAck('presence:ping', {
        code: created.code,
        playerId: 'player-a-uuid-1234',
      });
      expect(pingRes.ok).toBe(true);
      expect(store.writeCount).toBe(writesBeforePing);

      // Conflit ETag (412) simulé
      store.simulateExternalMutation(created.code, (roomData) => {
        roomData.rounds[0].cells[12].claims.push({
          playerId: 'player-b-uuid-5678',
          at: new Date().toISOString(),
        });
      });

      const conflictClaim = await socketA.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'player-a-uuid-1234',
        playerSecret: 'secret-player-a-very-long-random-value',
        round: 1,
        cellIndex: 12,
      });
      expect(conflictClaim.ok).toBe(false);
      if (!conflictClaim.ok) {
        expect(conflictClaim.code).toBe('CELL_ALREADY_CLAIMED');
        expect(conflictClaim.error).toBe('Trop tard, Bruno a été plus rapide');
      }

      // Annulation
      const ownClaim = await socketA.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'player-a-uuid-1234',
        playerSecret: 'secret-player-a-very-long-random-value',
        round: 1,
        cellIndex: 3,
      });
      expect(ownClaim.ok).toBe(true);

      const validUnclaim = await socketA.emitWithAck('cell:unclaim', {
        code: created.code,
        playerId: 'player-a-uuid-1234',
        playerSecret: 'secret-player-a-very-long-random-value',
        round: 1,
        cellIndex: 3,
      });
      expect(validUnclaim.ok).toBe(true);
    } finally {
      socketA.disconnect();
      socketB.disconnect();
    }
  });

  it('étape 2 : vérification adminKey, taille 3x3 + case centrale libre, mot de passe, maxPlayers, édition confirmée, mélange/taille -> nouvelle manche, duplication, renommer & exclure', async () => {
    const adminSocket = await connectSocket(serverUrl, { origin: serverUrl });
    const player1Socket = await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN });
    const player2Socket = await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN });
    const player3Socket = await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN });

    try {
      // 1. Création 3x3 avec description, case centrale libre, réserve de 15 propositions, maxPlayers=2, mot de passe
      const created = await adminSocket.emitWithAck('room:create', {
        title: 'Mini Bingo 3x3',
        description: 'Soirée express',
        size: 3,
        freeCenter: true,
        cells: makeCells(9, 'Case3x3'),
        pool: makeCells(15, 'Réserve'),
        maxPlayers: 2,
        password: 'secret-password-42',
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      expect(created.room.size).toBe(3);
      expect(created.room.description).toBe('Soirée express');
      expect(created.room.hasPassword).toBe(true);
      expect(created.room.settings.freeCenter).toBe(true);
      expect(created.room.settings.maxPlayers).toBe(2);
      expect(created.room.rounds[0].cells[4].isFreeCenter).toBe(true);
      expect(created.room.pool).toHaveLength(15);

      // Mot de passe jamais stocké en clair
      const storedRoom = await store.getRoom(created.code);
      expect(storedRoom!.data.passwordHash).toBeTruthy();
      expect(storedRoom!.data.passwordHash).not.toBe('secret-password-42');

      // 2. Mot de passe vérifié à l'entrée
      const wrongPwd = await player1Socket.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p1-uuid-0001',
        playerSecret: 'p1-secret-value-long-enough-1234',
        pseudo: 'Chloé',
        color: '#2563EB',
        password: 'wrong-password',
      });
      expect(wrongPwd.ok).toBe(false);
      if (!wrongPwd.ok) expect(wrongPwd.code).toBe('INVALID_PASSWORD');

      const joinP1 = await player1Socket.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p1-uuid-0001',
        playerSecret: 'p1-secret-value-long-enough-1234',
        pseudo: 'Chloé',
        color: '#2563EB',
        password: 'secret-password-42',
      });
      expect(joinP1.ok).toBe(true);

      const joinP2 = await player2Socket.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p2-uuid-0002',
        playerSecret: 'p2-secret-value-long-enough-5678',
        pseudo: 'David',
        color: '#DC2626',
        password: 'secret-password-42',
      });
      expect(joinP2.ok).toBe(true);

      // 3. Limite maxPlayers=2 respectée
      const joinP3Full = await player3Socket.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p3-uuid-0003',
        playerSecret: 'p3-secret-value-long-enough-9012',
        pseudo: 'Emma',
        color: '#059669',
        password: 'secret-password-42',
      });
      expect(joinP3Full.ok).toBe(false);
      if (!joinP3Full.ok) expect(joinP3Full.code).toBe('ROOM_FULL');

      // 4. Case centrale libre (index 4 en 3x3) non cochable
      const claimCenter = await player1Socket.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p1-uuid-0001',
        playerSecret: 'p1-secret-value-long-enough-1234',
        round: 1,
        cellIndex: 4,
      });
      expect(claimCenter.ok).toBe(false);
      if (!claimCenter.ok) expect(claimCenter.code).toBe('CELL_FREE_CENTER');

      // 5. Sécurité : toute action admin échoue avec une mauvaise adminKey
      const badAdminMeta = await player1Socket.emitWithAck('room:update_meta', {
        code: created.code,
        adminKey: 'wrong-admin-key',
        title: 'Piraté',
      });
      expect(badAdminMeta.ok).toBe(false);
      if (!badAdminMeta.ok) expect(badAdminMeta.code).toBe('UNAUTHORIZED_ADMIN');

      const badAdminKick = await player1Socket.emitWithAck('admin:kick_player', {
        code: created.code,
        adminKey: 'wrong-admin-key',
        targetPlayerId: 'p2-uuid-0002',
        removeClaims: true,
      });
      expect(badAdminKick.ok).toBe(false);
      if (!badAdminKick.ok) expect(badAdminKick.code).toBe('UNAUTHORIZED_ADMIN');

      // 6. Modifier le texte d'une case validée exige confirmation et efface la validation
      const claim0 = await player1Socket.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p1-uuid-0001',
        playerSecret: 'p1-secret-value-long-enough-1234',
        round: 1,
        cellIndex: 0,
      });
      expect(claim0.ok).toBe(true);

      // Changer seulement l'emoji ne demande pas de confirmation et conserve la validation
      const editEmojiOnly = await adminSocket.emitWithAck('room:update_cell', {
        code: created.code,
        adminKey: created.adminKey,
        round: 1,
        cellIndex: 0,
        text: 'Case3x3 1',
        emoji: '🔥',
      });
      expect(editEmojiOnly.ok).toBe(true);
      if (editEmojiOnly.ok) {
        expect(editEmojiOnly.clearedClaims).toBe(false);
        expect(editEmojiOnly.cell.claims).toHaveLength(1);
        expect(editEmojiOnly.cell.emoji).toBe('🔥');
      }

      // Changer le texte sans confirmClearClaims -> refusé
      const editTextNoConfirm = await adminSocket.emitWithAck('room:update_cell', {
        code: created.code,
        adminKey: created.adminKey,
        round: 1,
        cellIndex: 0,
        text: 'Nouveau texte',
        emoji: '🔥',
      });
      expect(editTextNoConfirm.ok).toBe(false);
      if (!editTextNoConfirm.ok) expect(editTextNoConfirm.code).toBe('CONFIRMATION_REQUIRED');

      // Changer le texte AVEC confirmClearClaims: true -> accepté & validations effacées
      const editTextConfirmed = await adminSocket.emitWithAck('room:update_cell', {
        code: created.code,
        adminKey: created.adminKey,
        round: 1,
        cellIndex: 0,
        text: 'Nouveau texte',
        emoji: '🔥',
        confirmClearClaims: true,
      });
      expect(editTextConfirmed.ok).toBe(true);
      if (editTextConfirmed.ok) {
        expect(editTextConfirmed.clearedClaims).toBe(true);
        expect(editTextConfirmed.cell.claims).toHaveLength(0);
      }

      // 7. Admin renomme un joueur
      const renamed = await adminSocket.emitWithAck('admin:rename_player', {
        code: created.code,
        adminKey: created.adminKey,
        targetPlayerId: 'p2-uuid-0002',
        pseudo: 'DavidModifié',
      });
      expect(renamed.ok).toBe(true);
      if (renamed.ok) expect(renamed.player.pseudo).toBe('DavidModifié');

      // 8. Admin exclut David en retirant ses cases -> notification room:kicked reçue + place libérée
      const claim1 = await player2Socket.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p2-uuid-0002',
        playerSecret: 'p2-secret-value-long-enough-5678',
        round: 1,
        cellIndex: 1,
      });
      expect(claim1.ok).toBe(true);

      const kickedPromise = new Promise<{ code: string; removedClaims: boolean }>((resolve) => {
        player2Socket.once('room:kicked', (payload) => resolve(payload));
      });

      const kickRes = await adminSocket.emitWithAck('admin:kick_player', {
        code: created.code,
        adminKey: created.adminKey,
        targetPlayerId: 'p2-uuid-0002',
        removeClaims: true,
      });
      expect(kickRes.ok).toBe(true);
      if (kickRes.ok) {
        expect(kickRes.room.rounds[0].cells[1].claims).toHaveLength(0);
      }

      const kickedPayload = await kickedPromise;
      expect(kickedPayload.code).toBe(created.code);
      expect(kickedPayload.removedClaims).toBe(true);

      // David exclu ne peut plus revenir
      const rejoinKicked = await player2Socket.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p2-uuid-0002',
        playerSecret: 'p2-secret-value-long-enough-5678',
        password: 'secret-password-42',
      });
      expect(rejoinKicked.ok).toBe(false);
      if (!rejoinKicked.ok) expect(rejoinKicked.code).toBe('PLAYER_EXCLUDED');

      // Emma peut maintenant entrer (1/2 actif) et garde ses cases quand exclue avec removeClaims: false
      const joinP3Ok = await player3Socket.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p3-uuid-0003',
        playerSecret: 'p3-secret-value-long-enough-9012',
        pseudo: 'Emma',
        color: '#059669',
        password: 'secret-password-42',
      });
      expect(joinP3Ok.ok).toBe(true);

      const claim2 = await player3Socket.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p3-uuid-0003',
        playerSecret: 'p3-secret-value-long-enough-9012',
        round: 1,
        cellIndex: 2,
      });
      expect(claim2.ok).toBe(true);

      const kickKeepClaims = await adminSocket.emitWithAck('admin:kick_player', {
        code: created.code,
        adminKey: created.adminKey,
        targetPlayerId: 'p3-uuid-0003',
        removeClaims: false,
      });
      expect(kickKeepClaims.ok).toBe(true);
      if (kickKeepClaims.ok) {
        expect(kickKeepClaims.room.rounds[0].cells[2].claims).toHaveLength(1);
        expect(kickKeepClaims.room.rounds[0].cells[2].claims[0].playerId).toBe('p3-uuid-0003');
      }

      // 9. Mélanger démarre une nouvelle manche (Manche 2) depuis la réserve
      const shuffled = await adminSocket.emitWithAck('room:shuffle', {
        code: created.code,
        adminKey: created.adminKey,
        drawFromPool: true,
      });
      expect(shuffled.ok).toBe(true);
      if (shuffled.ok) {
        expect(shuffled.room.currentRound).toBe(2);
        expect(shuffled.room.rounds).toHaveLength(2);
        expect(shuffled.room.rounds[1].cells[4].isFreeCenter).toBe(true);
        expect(shuffled.room.rounds[1].cells.every((c) => c.claims.length === 0)).toBe(true);
      }

      // 10. Changer la taille (3x3 -> 4x4) démarre une nouvelle manche (Manche 3) et désactive freeCenter
      const resized = await adminSocket.emitWithAck('room:update_grid', {
        code: created.code,
        adminKey: created.adminKey,
        size: 4,
        freeCenter: true, // doit être ignoré sur taille paire 4x4
        cells: makeCells(16, 'Grille4x4'),
      });
      expect(resized.ok).toBe(true);
      if (resized.ok) {
        expect(resized.startedNewRound).toBe(true);
        expect(resized.room.currentRound).toBe(3);
        expect(resized.room.size).toBe(4);
        expect(resized.room.settings.freeCenter).toBe(false);
        expect(resized.room.rounds[2].cells).toHaveLength(16);
      }

      // 11. Dupliquer une grille crée une nouvelle salle vierge avec nouvelle adminKey
      const duplicated = await adminSocket.emitWithAck('room:duplicate', {
        code: created.code,
        adminKey: created.adminKey,
      });
      expect(duplicated.ok).toBe(true);
      if (duplicated.ok) {
        expect(duplicated.code).not.toBe(created.code);
        expect(duplicated.adminKey).not.toBe(created.adminKey);
        expect(duplicated.room.size).toBe(4);
        expect(duplicated.room.title).toContain('(copie)');
        expect(duplicated.room.currentRound).toBe(1);
        expect(duplicated.room.players).toHaveLength(0);
      }
    } finally {
      adminSocket.disconnect();
      player1Socket.disconnect();
      player2Socket.disconnect();
      player3Socket.disconnect();
    }
  });
});

// ---------------------------------------------------------------------------
// Étape 3 : Tests automatiques — Motifs, scores, règles & concurrence (latence + ETag 412)
// ---------------------------------------------------------------------------

describe('Bingo Live — Motifs gagnants et calcul des scores (Étape 3)', () => {
  function makeEmptyRound3x3(freeCenter = false): RoomRound {
    const cells: RoomCell[] = Array.from({ length: 9 }, (_, i) => ({
      text: `Case ${i + 1}`,
      emoji: '',
      isFreeCenter: freeCenter && i === 4,
      claims: [],
    }));
    return { round: 1, cells };
  }

  it('détecte lignes, colonnes, diagonales, quatre coins (optionnel) et carton plein, avec +1/case +3/motif et recalcul après annulation', () => {
    const round = makeEmptyRound3x3(true);
    const settings: RoomSettings = {
      ...DEFAULT_ROOM_SETTINGS,
      freeCenter: true,
      patterns: { ...DEFAULT_WINNING_PATTERNS }, // lines, columns, diagonals, fullCard = true; fourCorners = false
      victoryMode: 'collective',
      pointsPerCell: 1,
      pointsPerPattern: 3,
    };

    // Diagonale principale : indices 0 (Alice à t1), 4 (case libre), 8 (Bruno à t2 -> complète la diagonale)
    round.cells[0].claims.push({ playerId: 'alice', at: '2026-01-01T10:00:01.000Z', status: 'approved' });
    round.cells[8].claims.push({ playerId: 'bruno', at: '2026-01-01T10:00:02.000Z', status: 'approved' });
    // Une validation en attente (pending) sur index 1 ne doit compter ni dans les points ni dans les motifs
    round.cells[1].claims.push({ playerId: 'alice', at: '2026-01-01T10:00:03.000Z', status: 'pending' });

    const summary1 = computeRoundScoring(round, 3, settings, ['alice', 'bruno']);
    expect(summary1.completedPatterns.map((p) => p.id)).toEqual(['diag-main']);
    expect(summary1.completedPatterns[0].completedByPlayerId).toBe('bruno');
    expect(summary1.scoresByPlayer.get('alice')?.points).toBe(1); // 1 case, 0 motif
    expect(summary1.scoresByPlayer.get('bruno')?.points).toBe(4); // 1 case + 3 bonus motif

    // Ajoute les 2 autres coins (2 et 6) : fourCorners est false par défaut, mais diag-anti (2, 4, 6) est complétée par Alice !
    round.cells[2].claims.push({ playerId: 'bruno', at: '2026-01-01T10:00:04.000Z', status: 'approved' });
    round.cells[6].claims.push({ playerId: 'alice', at: '2026-01-01T10:00:05.000Z', status: 'approved' });

    const summary2 = computeRoundScoring(round, 3, settings, ['alice', 'bruno']);
    expect(summary2.completedPatterns.map((p) => p.id).sort()).toEqual(['diag-anti', 'diag-main']);
    expect(summary2.scoresByPlayer.get('alice')?.points).toBe(2 + 3); // 2 cases + diag-anti
    expect(summary2.scoresByPlayer.get('bruno')?.points).toBe(2 + 3); // 2 cases + diag-main

    // Activation des 4 coins -> Alice (dernier coin posé à 10:00:05) reçoit le bonus four-corners
    const withCorners: RoomSettings = {
      ...settings,
      patterns: { ...settings.patterns, fourCorners: true },
    };
    const summaryCorners = computeRoundScoring(round, 3, withCorners, ['alice', 'bruno']);
    expect(summaryCorners.completedPatterns.map((p) => p.id).sort()).toEqual([
      'diag-anti',
      'diag-main',
      'four-corners',
    ]);
    expect(summaryCorners.scoresByPlayer.get('alice')?.points).toBe(2 + 6);

    // Annulation de la case 8 (Bruno) -> diag-main et four-corners disparaissent, scores recalculés !
    round.cells[8].claims = [];
    const afterUnclaim = computeRoundScoring(round, 3, withCorners, ['alice', 'bruno']);
    expect(afterUnclaim.completedPatterns.map((p) => p.id)).toEqual(['diag-anti']);
    expect(afterUnclaim.scoresByPlayer.get('bruno')?.points).toBe(1); // 1 case restante, 0 motif
    expect(afterUnclaim.scoresByPlayer.get('alice')?.points).toBe(2 + 3); // 2 cases + diag-anti uniquement

    // Remplit toute la grille -> carton plein + toutes les lignes/colonnes/diagonales
    round.cells[1].claims = [{ playerId: 'alice', at: '2026-01-01T10:00:06.000Z', status: 'approved' }];
    round.cells[3].claims = [{ playerId: 'alice', at: '2026-01-01T10:00:07.000Z', status: 'approved' }];
    round.cells[5].claims = [{ playerId: 'bruno', at: '2026-01-01T10:00:08.000Z', status: 'approved' }];
    round.cells[7].claims = [{ playerId: 'bruno', at: '2026-01-01T10:00:09.000Z', status: 'approved' }];
    round.cells[8].claims = [{ playerId: 'bruno', at: '2026-01-01T10:00:10.000Z', status: 'approved' }];

    const fullSummary = computeRoundScoring(round, 3, withCorners, ['alice', 'bruno']);
    expect(fullSummary.completedPatterns.some((p) => p.id === 'full-card')).toBe(true);
    const fullCard = fullSummary.completedPatterns.find((p) => p.id === 'full-card');
    expect(fullCard?.completedByPlayerId).toBe('bruno');
  });

  it('gère la victoire individuelle en mode partagé avec progression indépendante par joueur', () => {
    const round = makeEmptyRound3x3(false);
    const settings: RoomSettings = {
      ...DEFAULT_ROOM_SETTINGS,
      cellMode: 'shared',
      allowMultipleClaims: true,
      maxClaimsPerCell: 0,
      victoryMode: 'individual',
      patterns: { ...DEFAULT_WINNING_PATTERNS },
      pointsPerCell: 1,
      pointsPerPattern: 3,
    };

    // Ligne 1 (0, 1, 2) : Alice valide 0, 1, 2 ; Bruno valide 0, 1 seulement (progression 2/3)
    round.cells[0].claims.push(
      { playerId: 'alice', at: '2026-01-01T10:00:01.000Z', status: 'approved' },
      { playerId: 'bruno', at: '2026-01-01T10:00:02.000Z', status: 'approved' }
    );
    round.cells[1].claims.push(
      { playerId: 'alice', at: '2026-01-01T10:00:03.000Z', status: 'approved' },
      { playerId: 'bruno', at: '2026-01-01T10:00:04.000Z', status: 'approved' }
    );
    round.cells[2].claims.push({
      playerId: 'alice',
      at: '2026-01-01T10:00:05.000Z',
      status: 'approved',
    });

    const summary = computeRoundScoring(round, 3, settings, ['alice', 'bruno']);
    expect(summary.completedPatterns).toHaveLength(1);
    expect(summary.completedPatterns[0].ownerPlayerId).toBe('alice');
    expect(summary.scoresByPlayer.get('alice')?.points).toBe(3 + 3);
    expect(summary.scoresByPlayer.get('alice')?.bestPatternProgress).toBe(1);
    expect(summary.scoresByPlayer.get('bruno')?.points).toBe(2);
    expect(summary.scoresByPlayer.get('bruno')?.bestPatternProgress).toBeCloseTo(2 / 3, 5);
  });
});

describe('Bingo Live — Étape 3 : Concurrence N joueurs (latence + conflit ETag 412) et règles serveur', () => {
  let store: MemoryRoomStore;
  let server: BingoServerInstance;
  let serverUrl: string;
  const ALLOWED_TEST_ORIGIN = 'https://bingo-step3.example.com';

  beforeAll(async () => {
    store = new MemoryRoomStore({ latencyMs: 12 });
    server = createBingoServer({
      store,
      allowedOrigins: ALLOWED_TEST_ORIGIN,
      presenceFlushIntervalMs: 180_000,
      allowMissingOrigin: false,
    });
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    serverUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  it('N=10 validations simultanées de la même case avec latence simulée et conflit ETag 412 -> strictement 1 seul gagnant', async () => {
    const N = 10;
    const sockets: TestSocket[] = [];
    try {
      for (let i = 0; i < N; i += 1) {
        sockets.push(await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN }));
      }

      const created = await sockets[0].emitWithAck('room:create', {
        title: 'Stress Concurrence',
        size: 3,
        cells: makeCells(9, 'Rush'),
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      // Inscrit les N joueurs
      for (let i = 0; i < N; i += 1) {
        const joined = await sockets[i].emitWithAck('room:join', {
          code: created.code,
          playerId: `rush-player-${String(i).padStart(2, '0')}-uuid`,
          playerSecret: `rush-secret-${String(i).padStart(2, '0')}-very-long-token`,
          pseudo: `Joueur${i + 1}`,
          color: '#2563EB',
        });
        expect(joined.ok).toBe(true);
      }

      // Injecte un conflit ETag 412 déterministe sur la toute première écriture concurrente
      const conflictsBefore = store.conflictCount;
      store.injectNextWriteConflict(created.code);

      // Lance N clics simultanés sur la même case (index 4) avec latence simulée
      const results = await Promise.all(
        sockets.map((sock, i) =>
          sock.emitWithAck('cell:claim', {
            code: created.code,
            playerId: `rush-player-${String(i).padStart(2, '0')}-uuid`,
            playerSecret: `rush-secret-${String(i).padStart(2, '0')}-very-long-token`,
            round: 1,
            cellIndex: 4,
          })
        )
      );

      const winners = results.filter((r) => r.ok);
      const losers = results.filter((r) => !r.ok);

      expect(store.conflictCount).toBeGreaterThan(conflictsBefore);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(N - 1);

      const winnerRes = winners[0];
      expect(winnerRes.ok).toBe(true);
      if (!winnerRes.ok) return;

      for (const loser of losers) {
        if (!loser.ok) {
          expect(loser.code).toBe('CELL_ALREADY_CLAIMED');
          expect(loser.error).toMatch(/^Trop tard, Joueur\d+ a été plus rapide$/);
        }
      }

      // Vérifie dans le store qu'il n'y a strictement qu'une seule validation persistée
      const finalStored = await store.getRoom(created.code);
      expect(finalStored?.data.rounds[0].cells[4].claims).toHaveLength(1);
      expect(finalStored?.data.rounds[0].cells[4].claims[0].playerId).toBe(winnerRes.claim.playerId);
    } finally {
      for (const sock of sockets) sock.disconnect();
    }
  });

  it('applique mode partagé, politiques d’annulation, accord admin, délai minimal, états/chrono et nouvelle manche', async () => {
    store.setLatencyMs(0);
    const adminSock = await connectSocket(serverUrl, { origin: serverUrl });
    const p1Sock = await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN });
    const p2Sock = await connectSocket(serverUrl, { origin: ALLOWED_TEST_ORIGIN });

    try {
      const created = await adminSock.emitWithAck('room:create', {
        title: 'Test Règles Étape 3',
        size: 3,
        cells: makeCells(9, 'Règle'),
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const joinAdmin = await adminSock.emitWithAck('room:join', {
        code: created.code,
        playerId: 'adm-uuid-0001',
        playerSecret: 'adm-secret-very-long-0001',
        pseudo: 'Admin',
        color: '#4F46E5',
        adminKey: created.adminKey,
      });
      expect(joinAdmin.ok).toBe(true);

      const joinP1 = await p1Sock.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p1-s3-uuid-0001',
        playerSecret: 'p1-s3-secret-very-long-0001',
        pseudo: 'Léo',
        color: '#2563EB',
      });
      expect(joinP1.ok).toBe(true);

      const joinP2 = await p2Sock.emitWithAck('room:join', {
        code: created.code,
        playerId: 'p2-s3-uuid-0002',
        playerSecret: 'p2-s3-secret-very-long-0002',
        pseudo: 'Maya',
        color: '#DC2626',
      });
      expect(joinP2.ok).toBe(true);

      // 1. Sécurité : un non-admin ne peut pas modifier les règles
      const badRules = await p1Sock.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: 'mauvaise-cle',
        cellMode: 'shared',
      });
      expect(badRules.ok).toBe(false);
      if (!badRules.ok) expect(badRules.code).toBe('UNAUTHORIZED_ADMIN');

      // 2. Mode partagé : deux joueurs valident la même case avec deux horodatages
      const setShared = await adminSock.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: created.adminKey,
        cellMode: 'shared',
        victoryMode: 'individual',
        cancelPolicy: 'admin_only',
        timeDisplayMode: 'relative',
      });
      expect(setShared.ok).toBe(true);
      if (setShared.ok) {
        expect(setShared.room.settings.cellMode).toBe('shared');
        expect(setShared.room.settings.victoryMode).toBe('individual');
        expect(setShared.room.settings.cancelPolicy).toBe('admin_only');
        expect(setShared.room.settings.timeDisplayMode).toBe('relative');
      }

      const c1 = await p1Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p1-s3-uuid-0001',
        playerSecret: 'p1-s3-secret-very-long-0001',
        round: 1,
        cellIndex: 0,
      });
      const c2 = await p2Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p2-s3-uuid-0002',
        playerSecret: 'p2-s3-secret-very-long-0002',
        round: 1,
        cellIndex: 0,
      });
      expect(c1.ok).toBe(true);
      expect(c2.ok).toBe(true);

      const storedShared = await store.getRoom(created.code);
      expect(storedShared?.data.rounds[0].cells[0].claims).toHaveLength(2);

      // 3. Politique d'annulation admin_only : Léo ne peut pas annuler sa propre case, mais Admin peut
      const p1CancelBlocked = await p1Sock.emitWithAck('cell:unclaim', {
        code: created.code,
        playerId: 'p1-s3-uuid-0001',
        playerSecret: 'p1-s3-secret-very-long-0001',
        round: 1,
        cellIndex: 0,
      });
      expect(p1CancelBlocked.ok).toBe(false);
      if (!p1CancelBlocked.ok) expect(p1CancelBlocked.code).toBe('CANCEL_NOT_ALLOWED');

      const adminCancelOk = await adminSock.emitWithAck('cell:unclaim', {
        code: created.code,
        playerId: 'adm-uuid-0001',
        playerSecret: 'adm-secret-very-long-0001',
        round: 1,
        cellIndex: 0,
        targetPlayerId: 'p1-s3-uuid-0001',
        adminKey: created.adminKey,
      });
      expect(adminCancelOk.ok).toBe(true);
      if (adminCancelOk.ok) expect(adminCancelOk.removedPlayerId).toBe('p1-s3-uuid-0001');

      // Politique everyone : Léo peut annuler la case de Maya
      await adminSock.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: created.adminKey,
        cancelPolicy: 'everyone',
      });
      const everyoneCancel = await p1Sock.emitWithAck('cell:unclaim', {
        code: created.code,
        playerId: 'p1-s3-uuid-0001',
        playerSecret: 'p1-s3-secret-very-long-0001',
        round: 1,
        cellIndex: 0,
        targetPlayerId: 'p2-s3-uuid-0002',
      });
      expect(everyoneCancel.ok).toBe(true);

      // 4. Accord de l'admin + mode exclusif
      await adminSock.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: created.adminKey,
        cellMode: 'exclusive',
        requireAdminApproval: true,
        claimCooldownSeconds: 0,
      });

      const pendingClaim = await p1Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p1-s3-uuid-0001',
        playerSecret: 'p1-s3-secret-very-long-0001',
        round: 1,
        cellIndex: 2,
      });
      expect(pendingClaim.ok).toBe(true);
      if (pendingClaim.ok) {
        expect(pendingClaim.pendingApproval).toBe(true);
        expect(pendingClaim.claim.status).toBe('pending');
      }

      // Un autre joueur ne peut pas prendre la case déjà en attente en mode exclusif
      const blockedByPending = await p2Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p2-s3-uuid-0002',
        playerSecret: 'p2-s3-secret-very-long-0002',
        round: 1,
        cellIndex: 2,
      });
      expect(blockedByPending.ok).toBe(false);
      if (!blockedByPending.ok) expect(blockedByPending.code).toBe('CELL_PENDING_APPROVAL');

      // Délai minimal entre deux validations : activé à 5 s, Léo qui vient de valider case 2 est bloqué sur case 3
      await adminSock.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: created.adminKey,
        claimCooldownSeconds: 5,
      });

      const cooldownHit = await p1Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p1-s3-uuid-0001',
        playerSecret: 'p1-s3-secret-very-long-0001',
        round: 1,
        cellIndex: 3,
      });
      expect(cooldownHit.ok).toBe(false);
      if (!cooldownHit.ok) expect(cooldownHit.code).toBe('COOLDOWN_ACTIVE');

      // Remet le délai à 0 pour tester le refus sur une demande de Maya
      await adminSock.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: created.adminKey,
        claimCooldownSeconds: 0,
      });

      // Admin accepte la validation en attente de Léo
      const approved = await adminSock.emitWithAck('admin:review_claim', {
        code: created.code,
        adminKey: created.adminKey,
        round: 1,
        cellIndex: 2,
        targetPlayerId: 'p1-s3-uuid-0001',
        decision: 'approve',
      });
      expect(approved.ok).toBe(true);
      if (approved.ok) {
        expect(approved.cell.claims[0].status).toBe('approved');
      }

      // Maya fait une demande sur case 5, puis Admin la refuse
      const pendingMaya = await p2Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p2-s3-uuid-0002',
        playerSecret: 'p2-s3-secret-very-long-0002',
        round: 1,
        cellIndex: 5,
      });
      expect(pendingMaya.ok).toBe(true);

      const rejected = await adminSock.emitWithAck('admin:review_claim', {
        code: created.code,
        adminKey: created.adminKey,
        round: 1,
        cellIndex: 5,
        targetPlayerId: 'p2-s3-uuid-0002',
        decision: 'reject',
      });
      expect(rejected.ok).toBe(true);
      if (rejected.ok) {
        expect(rejected.cell.claims).toHaveLength(0);
      }

      // 5. États de partie : pause verrouille la grille, chrono activé
      const paused = await adminSock.emitWithAck('admin:update_status', {
        code: created.code,
        adminKey: created.adminKey,
        status: 'paused',
        timerEnabled: true,
        timerDurationSeconds: 600,
      });
      expect(paused.ok).toBe(true);
      if (paused.ok) {
        expect(paused.room.status).toBe('paused');
        expect(paused.room.timer.enabled).toBe(true);
        expect(paused.room.timer.durationSeconds).toBe(600);
        expect(paused.room.timer.runningSince).toBeNull();
      }

      const claimWhilePaused = await p2Sock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 'p2-s3-uuid-0002',
        playerSecret: 'p2-s3-secret-very-long-0002',
        round: 1,
        cellIndex: 6,
      });
      expect(claimWhilePaused.ok).toBe(false);
      if (!claimWhilePaused.ok) expect(claimWhilePaused.code).toBe('ROOM_NOT_ACTIVE');

      // 6. Nouvelle manche : archive la précédente et conserve tous les joueurs
      const newRound = await adminSock.emitWithAck('room:new_round', {
        code: created.code,
        adminKey: created.adminKey,
        shuffle: false,
      });
      expect(newRound.ok).toBe(true);
      if (newRound.ok) {
        expect(newRound.room.currentRound).toBe(2);
        expect(newRound.room.status).toBe('active');
        expect(newRound.room.rounds).toHaveLength(2);
        expect(newRound.room.rounds[0].endedAt).toBeTruthy();
        expect(newRound.room.rounds[0].cells[2].claims).toHaveLength(1); // manche 1 archivée intacte
        expect(newRound.room.rounds[1].cells.every((c) => c.claims.length === 0)).toBe(true);
        expect(newRound.room.players).toHaveLength(3); // tous les joueurs conservés
      }
    } finally {
      adminSock.disconnect();
      p1Sock.disconnect();
      p2Sock.disconnect();
    }
  });
});

// ---------------------------------------------------------------------------
// Étape 4 : Vie de la partie (réactions éphémères 1/s, présence, alerte 1 case,
// statistiques de résultats & export CSV)
// ---------------------------------------------------------------------------

describe('Bingo Live — Étape 4 : Vie de la partie, statistiques & exports', () => {
  it('détecte les motifs « plus qu’une case », calcule les statistiques de manche et sécurise l’export CSV', () => {
    const cells: RoomCell[] = Array.from({ length: 9 }, (_, i) => ({
      text: i === 0 ? '=SUM(A1:A2) risqué' : `Case "spéciale" ${i + 1}`,
      emoji: i === 0 ? '🔥' : '',
      isFreeCenter: false,
      claims: [],
    }));
    cells[0].claims.push({
      playerId: 'alice',
      at: '2026-01-01T10:00:01.000Z',
      status: 'approved',
    });
    cells[1].claims.push({
      playerId: 'bruno',
      at: '2026-01-01T10:00:05.000Z',
      status: 'approved',
    });
    const round: RoomRound = { round: 1, cells };

    const scoring = computeRoundScoring(
      round,
      3,
      { ...DEFAULT_ROOM_SETTINGS, victoryMode: 'collective' },
      ['alice', 'bruno']
    );
    expect(scoring.completedPatterns).toHaveLength(0);
    expect(scoring.almostCompletedPatterns.some((ap) => ap.id === 'line-0' && ap.missingCellIndex === 2)).toBe(true);
    expect(scoring.almostWinningCellIndices.has(2)).toBe(true);

    const events: RoomEvent[] = [
      {
        id: 'e1',
        type: 'cell_claimed',
        round: 1,
        cellIndex: 0,
        playerId: 'alice',
        at: '2026-01-01T10:00:01.000Z',
      },
      {
        id: 'e2',
        type: 'cell_claimed',
        round: 1,
        cellIndex: 1,
        playerId: 'bruno',
        at: '2026-01-01T10:00:05.000Z',
      },
      {
        id: 'e3',
        type: 'cell_unclaimed',
        round: 1,
        cellIndex: 1,
        playerId: 'bruno',
        at: '2026-01-01T10:00:07.000Z',
      },
      {
        id: 'e4',
        type: 'cell_claimed',
        round: 1,
        cellIndex: 1,
        playerId: 'bruno',
        at: '2026-01-01T10:00:09.000Z',
      },
    ];

    const stats = computeRoundStatistics(1, events);
    expect(stats.firstValidation).toEqual({
      playerId: 'alice',
      cellIndex: 0,
      at: '2026-01-01T10:00:01.000Z',
    });
    expect(stats.mostActivePlayer).toEqual({
      playerId: 'bruno',
      actionCount: 3,
    });
    expect(stats.replayEvents).toHaveLength(4);

    // Export CSV : BOM UTF-8, neutralisation de formule tableur (=SUM...) et guillemets doublés
    const fakeRoom: PublicRoomState = {
      code: 'ABC123',
      title: 'Soirée CSV',
      description: '',
      size: 3,
      status: 'finished',
      createdAt: '2026-01-01T09:59:00.000Z',
      lastActivityAt: '2026-01-01T10:00:09.000Z',
      currentRound: 1,
      hasPassword: false,
      settings: { ...DEFAULT_ROOM_SETTINGS },
      timer: { enabled: false, startedAt: null, durationSeconds: null, elapsedMs: 0, runningSince: null },
      pool: [],
      players: [
        {
          id: 'alice',
          pseudo: '=Alice',
          color: '#2563EB',
          joinedAt: '2026-01-01T09:59:10.000Z',
          lastSeenAt: '2026-01-01T10:00:09.000Z',
          online: true,
        },
        {
          id: 'bruno',
          pseudo: 'Bruno',
          color: '#DC2626',
          joinedAt: '2026-01-01T09:59:20.000Z',
          lastSeenAt: '2026-01-01T10:00:09.000Z',
          online: true,
        },
      ],
      rounds: [round],
      events,
    };

    const csv = buildHistoryCsv(fakeRoom, 1);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=Alice");
    expect(csv).toContain("'=SUM(A1:A2) risqué");
    expect(csv).toContain('"Case ""spéciale"" 2"');
  });

  it('diffuse les réactions éphémères (1/s max, 0 écriture Drive), met à jour lastSeenByPlayerId sur presence:ping et persiste oneCellLeftAlert', async () => {
    const store = new MemoryRoomStore();
    const server = createBingoServer({
      store,
      allowedOrigins: 'https://bingo-step4.example.com',
      presenceFlushIntervalMs: 180_000,
      allowMissingOrigin: false,
    });

    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;

    const sockA = await connectSocket(url, { origin: url });
    const sockB = await connectSocket(url, { origin: 'https://bingo-step4.example.com' });

    try {
      const created = await sockA.emitWithAck('room:create', {
        title: 'Test Étape 4',
        size: 3,
        cells: makeCells(9, 'Vie'),
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.room.settings.oneCellLeftAlert).toBe(true);

      await sockA.emitWithAck('room:join', {
        code: created.code,
        playerId: 's4-alice-uuid-0001',
        playerSecret: 's4-alice-secret-very-long-0001',
        pseudo: 'Alice',
        color: '#2563EB',
        adminKey: created.adminKey,
      });
      await sockB.emitWithAck('room:join', {
        code: created.code,
        playerId: 's4-bruno-uuid-0002',
        playerSecret: 's4-bruno-secret-very-long-0002',
        pseudo: 'Bruno',
        color: '#DC2626',
      });

      // Option admin oneCellLeftAlert modifiable et persistée
      const toggleOff = await sockA.emitWithAck('admin:update_rules', {
        code: created.code,
        adminKey: created.adminKey,
        oneCellLeftAlert: false,
      });
      expect(toggleOff.ok).toBe(true);
      if (toggleOff.ok) {
        expect(toggleOff.room.settings.oneCellLeftAlert).toBe(false);
      }

      // Réaction éphémère : reçue par Bruno + 0 écriture store
      const writesBeforeReactions = store.writeCount;
      const receivedPromise = new Promise<ReactionReceivedEvent>((resolve) => {
        sockB.once('reaction:received', (payload) => resolve(payload));
      });

      const react1 = await sockA.emitWithAck('reaction:send', {
        code: created.code,
        playerId: 's4-alice-uuid-0001',
        playerSecret: 's4-alice-secret-very-long-0001',
        emoji: '🔥',
      });
      expect(react1.ok).toBe(true);

      const received = await receivedPromise;
      expect(received.emoji).toBe('🔥');
      expect(received.pseudo).toBe('Alice');
      expect(received.color).toBe('#2563EB');

      // 2e réaction dans la même seconde -> RATE_LIMITED
      const reactTooFast = await sockA.emitWithAck('reaction:send', {
        code: created.code,
        playerId: 's4-alice-uuid-0001',
        playerSecret: 's4-alice-secret-very-long-0001',
        emoji: '👏',
      });
      expect(reactTooFast.ok).toBe(false);
      if (!reactTooFast.ok) {
        expect(reactTooFast.code).toBe('RATE_LIMITED');
      }

      // presence:ping diffuse lastSeenByPlayerId sans aucune écriture store
      const presencePromise = new Promise<RoomPresenceEvent>((resolve) => {
        sockB.once('room:presence', (payload) => resolve(payload));
      });
      const pingAck = await sockA.emitWithAck('presence:ping', {
        code: created.code,
        playerId: 's4-alice-uuid-0001',
      });
      expect(pingAck.ok).toBe(true);
      const presenceEv = await presencePromise;
      expect(presenceEv.lastSeenByPlayerId?.['s4-alice-uuid-0001']).toBeTruthy();

      expect(store.writeCount).toBe(writesBeforeReactions);
    } finally {
      sockA.disconnect();
      sockB.disconnect();
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Étape 5 : Mode TV lecture seule (room:watch), room:leave, préférences
// par appareil et assets PWA / Android (icon-only 1024x1024, splash 2732x2732)
// ---------------------------------------------------------------------------

function readPngDimensions(relativePath: string): { width: number; height: number } {
  const fullPath = path.resolve(process.cwd(), relativePath);
  const buf = fs.readFileSync(fullPath);
  // Signature PNG : 89 50 4E 47 0D 0A 1A 0A, puis IHDR width (octets 16..19) & height (20..23)
  expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('Bingo Live — Étape 5 : Mode TV, room:leave, préférences & assets PWA/Android', () => {
  it('fournit les préférences par défaut (thème auto, sons/vibrations/notifications séparés), les initiales daltonien et les icônes/splash aux dimensions attendues', () => {
    expect(DEFAULT_DEVICE_PREFERENCES.theme).toBe('auto');
    expect(DEFAULT_DEVICE_PREFERENCES.soundEnabled).toBe(true);
    expect(DEFAULT_DEVICE_PREFERENCES.vibrationEnabled).toBe(true);
    expect(DEFAULT_DEVICE_PREFERENCES.notificationsEnabled).toBe(true);
    expect(DEFAULT_DEVICE_PREFERENCES.colorblindMode).toBe(false);
    expect(DEFAULT_DEVICE_PREFERENCES.showCellPseudo).toBe(true);
    expect(DEFAULT_DEVICE_PREFERENCES.showCellTime).toBe(true);
    expect(DEFAULT_DEVICE_PREFERENCES.keepAwake).toBe(false);

    expect(getPlayerInitials('Alice Martin')).toBe('AM');
    expect(getPlayerInitials('Jean-Luc')).toBe('JL');
    expect(getPlayerInitials('Chloé')).toBe('CH');
    expect(getPlayerInitials('  ')).toBe('??');

    expect(getTextSizeMultiplier('sm')).toBeLessThan(getTextSizeMultiplier('md'));
    expect(getTextSizeMultiplier('lg')).toBeGreaterThan(getTextSizeMultiplier('md'));

    // Vérification exacte des assets Android & PWA générés
    expect(readPngDimensions('assets/icon-only.png')).toEqual({ width: 1024, height: 1024 });
    expect(readPngDimensions('assets/splash.png')).toEqual({ width: 2732, height: 2732 });
    expect(readPngDimensions('public/pwa-192x192.png')).toEqual({ width: 192, height: 192 });
    expect(readPngDimensions('public/pwa-512x512.png')).toEqual({ width: 512, height: 512 });
    expect(readPngDimensions('public/pwa-maskable-512x512.png')).toEqual({
      width: 512,
      height: 512,
    });
    expect(readPngDimensions('public/apple-touch-icon.png')).toEqual({ width: 180, height: 180 });
  });

  it('mode TV (room:watch) : lecture seule, reçoit les événements en direct, 0 écriture Drive, non compté comme joueur, et room:leave met hors ligne', async () => {
    const store = new MemoryRoomStore();
    const server = createBingoServer({
      store,
      allowedOrigins: 'https://bingo-step5.example.com',
      presenceFlushIntervalMs: 180_000,
      allowMissingOrigin: false,
    });

    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;

    const playerSock = await connectSocket(url, { origin: url });
    const tvSock = await connectSocket(url, { origin: 'https://bingo-step5.example.com' });

    try {
      const created = await playerSock.emitWithAck('room:create', {
        title: 'Soirée TV',
        size: 3,
        cells: makeCells(9, 'TV'),
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const joined = await playerSock.emitWithAck('room:join', {
        code: created.code,
        playerId: 's5-player-uuid-0001',
        playerSecret: 's5-player-secret-very-long-0001',
        pseudo: 'Claire',
        color: '#2563EB',
        adminKey: created.adminKey,
      });
      expect(joined.ok).toBe(true);

      // L'écran TV s'abonne en lecture seule : 0 écriture store, joueurs inchangés
      const writesBeforeWatch = store.writeCount;
      const watched = await tvSock.emitWithAck('room:watch', { code: created.code });
      expect(watched.ok).toBe(true);
      if (!watched.ok) return;
      expect(watched.room.code).toBe(created.code);
      expect(watched.room.players).toHaveLength(1);
      expect(store.writeCount).toBe(writesBeforeWatch);

      // L'écran TV reçoit en direct les validations (cell:updated) et réactions (reaction:received)
      const tvCellPromise = new Promise<{ cellIndex: number }>((resolve) => {
        tvSock.once('cell:updated', (payload) => resolve({ cellIndex: payload.cellIndex }));
      });
      const claimAck = await playerSock.emitWithAck('cell:claim', {
        code: created.code,
        playerId: 's5-player-uuid-0001',
        playerSecret: 's5-player-secret-very-long-0001',
        round: 1,
        cellIndex: 0,
      });
      expect(claimAck.ok).toBe(true);
      const tvCellUpdate = await tvCellPromise;
      expect(tvCellUpdate.cellIndex).toBe(0);

      const tvReactionPromise = new Promise<ReactionReceivedEvent>((resolve) => {
        tvSock.once('reaction:received', (payload) => resolve(payload));
      });
      const reactAck = await playerSock.emitWithAck('reaction:send', {
        code: created.code,
        playerId: 's5-player-uuid-0001',
        playerSecret: 's5-player-secret-very-long-0001',
        emoji: '🎉',
      });
      expect(reactAck.ok).toBe(true);
      const tvReaction = await tvReactionPromise;
      expect(tvReaction.emoji).toBe('🎉');

      // Vérifie que la TV n'a toujours pas été ajoutée comme joueur
      const storedAfterTv = await store.getRoom(created.code);
      expect(storedAfterTv?.data.players).toHaveLength(1);

      // Quand le joueur quitte la salle via room:leave, la TV reçoit room:presence sans ce joueur en ligne
      const presenceAfterLeavePromise = new Promise<RoomPresenceEvent>((resolve) => {
        tvSock.once('room:presence', (payload) => resolve(payload));
      });
      const leaveAck = await playerSock.emitWithAck('room:leave', { code: created.code });
      expect(leaveAck.ok).toBe(true);
      const presenceAfterLeave = await presenceAfterLeavePromise;
      expect(presenceAfterLeave.onlinePlayerIds).not.toContain('s5-player-uuid-0001');
    } finally {
      playerSock.disconnect();
      tvSock.disconnect();
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Étape 6 : Durcissement (échappement Drive q, backoff 429/503, ALLOWED_ORIGINS
// dont https://localhost et GitHub Pages, scope drive.file, rate limits,
// validation stricte, scrypt et suppression des salles inactives > 30 jours)
// ---------------------------------------------------------------------------

describe('Bingo Live — Étape 6 : Durcissement & sécurité', () => {
  it('échappe strictement les requêtes Google Drive (q) et rejette toute injection de filtre', () => {
    expect(escapeDriveQueryLiteral("abc'def\\ghi\n\r\0")).toBe("abc\\'def\\\\ghi");

    const qByProp = buildFindRoomByAppPropertiesQuery('1Folder_Id-Valid', 'A7K9P2');
    expect(qByProp).toContain("appProperties has { key='roomCode' and value='A7K9P2' }");
    expect(qByProp).toContain("'1Folder_Id-Valid' in parents");
    expect(qByProp).toContain('trashed = false');

    const qByName = buildFindRoomByNameQuery('1Folder_Id-Valid', 'A7K9P2');
    expect(qByName).toContain("name = 'room-A7K9P2.json'");

    const qInactive = buildInactiveRoomsQuery('1Folder_Id-Valid', '2026-01-01T00:00:00.000Z');
    expect(qInactive).toContain("modifiedTime < '2026-01-01T00:00:00.000Z'");
    expect(qInactive).toContain("'1Folder_Id-Valid' in parents");
    expect(qInactive).toContain('trashed = false');

    // Tentatives d'injection rejetées
    expect(() => buildFindRoomByAppPropertiesQuery('1Folder_Id-Valid', "A7' or true or '1")).toThrow();
    expect(() => buildFindRoomByNameQuery("123' or '1'='1", 'A7K9P2')).toThrow();
    expect(() => buildInactiveRoomsQuery("bad'folder", '2026-01-01T00:00:00.000Z')).toThrow();
    expect(() => buildInactiveRoomsQuery('1Folder_Id-Valid', "2026-01-01' or true")).toThrow();
  });

  it('applique un backoff exponentiel sur erreurs Google Drive 429 et 503, et échoue immédiatement sur 400/404', async () => {
    expect(isRetryableDriveError({ code: 429 })).toBe(true);
    expect(isRetryableDriveError({ response: { status: 503 } })).toBe(true);
    expect(isRetryableDriveError({ code: 400 })).toBe(false);
    expect(isRetryableDriveError({ code: 404 })).toBe(false);

    let attempts = 0;
    const result = await executeWithBackoff(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error('Too Many Requests'), { code: 429 });
        }
        if (attempts === 2) {
          throw Object.assign(new Error('Service Unavailable'), { response: { status: 503 } });
        }
        return 'ok-after-retry';
      },
      { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 25 }
    );
    expect(result).toBe('ok-after-retry');
    expect(attempts).toBe(3);

    let nonRetryAttempts = 0;
    await expect(
      executeWithBackoff(
        async () => {
          nonRetryAttempts += 1;
          throw Object.assign(new Error('Bad Request'), { code: 400 });
        },
        { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 25 }
      )
    ).rejects.toThrow('Bad Request');
    expect(nonRetryAttempts).toBe(1);
  });

  it('limite la portée OAuth Drive à drive.file uniquement et n’expose ni folderId ni ownerEmail sur /api/health', async () => {
    expect(GOOGLE_DRIVE_SCOPES).toEqual(['https://www.googleapis.com/auth/drive.file']);

    const store = new MemoryRoomStore();
    const server = createBingoServer({
      store,
      allowedOrigins: 'https://mon-user.github.io',
      allowMissingOrigin: false,
    });
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;

    try {
      const healthRes = await fetch(`${url}/api/health`);
      expect(healthRes.status).toBe(200);
      const body = (await healthRes.json()) as Record<string, unknown>;
      expect(body.ok).toBe(true);
      expect(body.protocolVersion).toBe(PROTOCOL_VERSION);
      const storage = body.storage as Record<string, unknown>;
      expect(storage.configured).toBe(true);
      expect(storage.folderId).toBeUndefined();
      expect(storage.ownerEmail).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('refresh_token');
      expect(JSON.stringify(body)).not.toContain('client_secret');
    } finally {
      await server.close();
    }
  });

  it('vérifie ALLOWED_ORIGINS : refuse une origine inconnue, accepte https://localhost (Android) et GitHub Pages', async () => {
    const store = new MemoryRoomStore();
    const server = createBingoServer({
      store,
      allowedOrigins: 'https://mon-user.github.io',
      allowMissingOrigin: false,
    });
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Origine inconnue refusée (WebSocket et POST /api/*)
      await expect(connectSocket(url, { origin: 'https://intrus.example.com' })).rejects.toThrow();

      const badPost = await fetch(`${url}/api/owner/drive/test`, {
        method: 'POST',
        headers: { Origin: 'https://intrus.example.com' },
      });
      expect(badPost.status).toBe(403);

      // 2. Origine Android (https://localhost) acceptée
      const androidSock = await connectSocket(url, { origin: 'https://localhost' });
      expect(androidSock.connected).toBe(true);
      androidSock.disconnect();

      // 3. Origine GitHub Pages configurée acceptée
      const ghPagesSock = await connectSocket(url, { origin: 'https://mon-user.github.io' });
      expect(ghPagesSock.connected).toBe(true);
      ghPagesSock.disconnect();
    } finally {
      await server.close();
    }
  });

  it('applique les limites de débit par connexion et par création de salle, valide strictement les entrées et hache les mots de passe avec scrypt', async () => {
    const store = new MemoryRoomStore();
    const server = createBingoServer({
      store,
      allowedOrigins: 'https://mon-user.github.io',
      allowMissingOrigin: false,
      connectionRateLimit: { maxRequests: 6, windowMs: 10_000 },
      roomCreateRateLimit: { maxRequests: 3, windowMs: 60_000 },
    });
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;

    const sock1 = await connectSocket(url, { origin: 'https://localhost' });
    const sock2 = await connectSocket(url, { origin: 'https://localhost' });

    try {
      // Validation stricte côté serveur : payload malformé ou description trop longue -> INVALID_PAYLOAD
      const badCreate = await sock1.emitWithAck('room:create', {
        title: 'Test',
        description: 'x'.repeat(500),
        size: 3,
        cells: makeCells(9),
      });
      expect(badCreate.ok).toBe(false);
      if (!badCreate.ok) expect(badCreate.code).toBe('INVALID_PAYLOAD');

      // Création avec mot de passe : hash scrypt stocké
      const c1 = await sock1.emitWithAck('room:create', {
        title: 'Salle 1',
        size: 3,
        cells: makeCells(9),
        password: 'mon-secret-solide',
      });
      expect(c1.ok).toBe(true);
      if (!c1.ok) return;

      const stored = await store.getRoom(c1.code);
      expect(stored?.data.passwordHash?.startsWith('scrypt$')).toBe(true);

      // 2e création autorisée
      const c2 = await sock1.emitWithAck('room:create', {
        title: 'Salle 2',
        size: 3,
        cells: makeCells(9),
      });
      expect(c2.ok).toBe(true);

      // 3e création dans la fenêtre -> RATE_LIMITED
      const c3 = await sock1.emitWithAck('room:create', {
        title: 'Salle 3',
        size: 3,
        cells: makeCells(9),
      });
      expect(c3.ok).toBe(false);
      if (!c3.ok) expect(c3.code).toBe('RATE_LIMITED');

      // Limite par connexion : 7 événements rapides sur sock2 -> RATE_LIMITED
      let sawRateLimit = false;
      for (let i = 0; i < 8; i += 1) {
        const res = await sock2.emitWithAck('room:inspect', { code: c1.code });
        if (!res.ok && res.code === 'RATE_LIMITED') {
          sawRateLimit = true;
          break;
        }
      }
      expect(sawRateLimit).toBe(true);
    } finally {
      sock1.disconnect();
      sock2.disconnect();
      await server.close();
    }
  });

  it('supprime les salles inactives depuis plus de 30 jours à la création d’une salle, limité à au plus une fois par heure', async () => {
    const store = new MemoryRoomStore();
    const oldDate = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000).toISOString();
    const recentDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();

    await store.createRoom({
      code: 'OLD001',
      title: 'Ancienne salle',
      description: '',
      size: 3,
      settings: { ...DEFAULT_ROOM_SETTINGS },
      status: 'active',
      adminKeyHash: 'sha256$test',
      passwordHash: null,
      pool: [],
      currentRound: 1,
      createdAt: oldDate,
      lastActivityAt: oldDate,
      players: [],
      rounds: [{ round: 1, cells: makeCells(9).map((c) => ({ ...c, isFreeCenter: false, claims: [] })) }],
      events: [],
    });

    await store.createRoom({
      code: 'NEW001',
      title: 'Salle récente',
      description: '',
      size: 3,
      settings: { ...DEFAULT_ROOM_SETTINGS },
      status: 'active',
      adminKeyHash: 'sha256$test',
      passwordHash: null,
      pool: [],
      currentRound: 1,
      createdAt: recentDate,
      lastActivityAt: recentDate,
      players: [],
      rounds: [{ round: 1, cells: makeCells(9).map((c) => ({ ...c, isFreeCenter: false, claims: [] })) }],
      events: [],
    });

    const server = createBingoServer({
      store,
      allowedOrigins: 'https://localhost',
      allowMissingOrigin: false,
      cleanupIntervalMs: 60 * 60 * 1000,
      inactiveMaxAgeMs: 30 * 24 * 60 * 60 * 1000,
      deletePermanently: false,
    });
    await new Promise<void>((resolve) => {
      server.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;
    const sock = await connectSocket(url, { origin: 'https://localhost' });

    try {
      const created1 = await sock.emitWithAck('room:create', {
        title: 'Déclencheur 1',
        size: 3,
        cells: makeCells(9),
      });
      expect(created1.ok).toBe(true);

      // Laisse la promesse asynchrone de nettoyage se terminer
      await new Promise((r) => setTimeout(r, 40));

      expect(store.cleanupCallCount).toBe(1);
      expect(store.trashedRoomCodes).toContain('OLD001');
      expect(await store.getRoom('OLD001')).toBeNull();
      expect(await store.getRoom('NEW001')).not.toBeNull();

      // Une 2e création dans l'heure ne doit PAS redéclencher de nettoyage (limite 1 fois/heure)
      const created2 = await sock.emitWithAck('room:create', {
        title: 'Déclencheur 2',
        size: 3,
        cells: makeCells(9),
      });
      expect(created2.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 40));
      expect(store.cleanupCallCount).toBe(1);

      // Vérifie également le mode suppression définitive (DRIVE_DELETE_PERMANENTLY=true)
      await store.createRoom({
        code: 'OLD002',
        title: 'Ancienne salle 2',
        description: '',
        size: 3,
        settings: { ...DEFAULT_ROOM_SETTINGS },
        status: 'active',
        adminKeyHash: 'sha256$test',
        passwordHash: null,
        pool: [],
        currentRound: 1,
        createdAt: oldDate,
        lastActivityAt: oldDate,
        players: [],
        rounds: [{ round: 1, cells: makeCells(9).map((c) => ({ ...c, isFreeCenter: false, claims: [] })) }],
        events: [],
      });
      const permRes = await store.cleanupInactiveRooms(
        new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
        { permanent: true }
      );
      expect(permRes.removedCount).toBe(1);
      expect(permRes.mode).toBe('permanent');
      expect(store.permanentlyDeletedRoomCodes).toContain('OLD002');
    } finally {
      sock.disconnect();
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Étape 7 : Application Android (Capacitor) — Analyse des liens profonds / QR
// et machine d'état pause / resume (grâce 30 s, déconnexion, reconnexion, resync)
// ---------------------------------------------------------------------------

describe('Bingo Live — Étape 7 : Liens profonds, QR codes & cycle de vie pause/resume', () => {
  it('analyse correctement un code seul, une URL complète (avec sous-chemin), le schéma bingolive://, le mode TV et le fragment #admin', () => {
    // 1. Code simple à 6 caractères (majuscules, minuscules, tirets/espaces)
    expect(parseBingoLink('A7K9P2')).toEqual({
      code: 'A7K9P2',
      adminKey: null,
      isTv: false,
      targetPath: '/r/A7K9P2',
    });
    expect(parseBingoLink('  a7k-9p2  ')).toEqual({
      code: 'A7K9P2',
      adminKey: null,
      isTv: false,
      targetPath: '/r/A7K9P2',
    });

    // 2. URL HTTPS complète (racine et GitHub Pages) avec et sans fragment #admin
    expect(parseBingoLink('https://mon-user.github.io/bingo-live/r/B8M3Q4')).toEqual({
      code: 'B8M3Q4',
      adminKey: null,
      isTv: false,
      targetPath: '/r/B8M3Q4',
    });
    expect(
      parseBingoLink('https://mon-user.github.io/bingo-live/r/B8M3Q4#admin=AdminKey_2026-Secret')
    ).toEqual({
      code: 'B8M3Q4',
      adminKey: 'AdminKey_2026-Secret',
      isTv: false,
      targetPath: '/r/B8M3Q4#admin=AdminKey_2026-Secret',
    });

    // 3. Schéma personnalisé bingolive://r/{code}[#admin={clé}]
    expect(parseBingoLink('bingolive://r/C4N7X9')).toEqual({
      code: 'C4N7X9',
      adminKey: null,
      isTv: false,
      targetPath: '/r/C4N7X9',
    });
    expect(parseBingoLink('bingolive://r/C4N7X9#admin=CleAdmin_987654321')).toEqual({
      code: 'C4N7X9',
      adminKey: 'CleAdmin_987654321',
      isTv: false,
      targetPath: '/r/C4N7X9#admin=CleAdmin_987654321',
    });
    expect(parseBingoLink('bingolive:///r/C4N7X9#admin=CleAdmin_987654321')).toEqual({
      code: 'C4N7X9',
      adminKey: 'CleAdmin_987654321',
      isTv: false,
      targetPath: '/r/C4N7X9#admin=CleAdmin_987654321',
    });

    // 4. Lien mode TV (ignore un éventuel #admin)
    expect(parseBingoLink('https://bingo.example.com/r/D2P5V8/tv#admin=IgnoredKey123')).toEqual({
      code: 'D2P5V8',
      adminKey: null,
      isTv: true,
      targetPath: '/r/D2P5V8/tv',
    });

    // 5. Rejet des entrées invalides ou schémas dangereux
    expect(parseBingoLink('')).toBeNull();
    expect(parseBingoLink('12345')).toBeNull();
    expect(parseBingoLink('1234567')).toBeNull();
    expect(parseBingoLink('javascript:alert(1)')).toBeNull();
    expect(parseBingoLink('ftp://bingo.example.com/r/A7K9P2')).toBeNull();
    expect(parseBingoLink('https://bingo.example.com/autre/A7K9P2')).toBeNull();

    // 6. sanitizePublicShareUrl : toujours URL web (jamais bingolive://) et sans #admin
    expect(
      sanitizePublicShareUrl('https://mon-user.github.io/bingo-live/r/A7K9P2#admin=Secret1234')
    ).toBe('https://mon-user.github.io/bingo-live/r/A7K9P2');
    expect(() => sanitizePublicShareUrl('bingolive://r/A7K9P2')).toThrow();
  });

  it('machine d’état pause/resume : conserve la connexion 30 s, déconnecte ensuite, reconnecte au retour et verrouille les clics jusqu’à resynchronisation', () => {
    vi.useFakeTimers();
    try {
      let connected = true;
      const connectSpy = vi.fn(() => {
        connected = true;
      });
      const disconnectSpy = vi.fn(() => {
        connected = false;
      });
      const resyncSpy = vi.fn();

      const machine = new ConnectionLifecycleMachine(
        {
          isConnected: () => connected,
          connect: connectSpy,
          disconnect: disconnectSpy,
          requestResync: resyncSpy,
        },
        DEFAULT_PAUSE_GRACE_MS
      );

      // État initial actif : clics autorisés
      expect(machine.getSnapshot().phase).toBe('active');
      expect(machine.areInteractionsBlocked()).toBe(false);
      expect(machine.isForegroundOrRecentBackground()).toBe(true);

      // Scénario 1 : pause courte (20 s < 30 s) -> ne déconnecte pas, puis resume verrouille les clics jusqu'au resync
      machine.onPause();
      expect(machine.getSnapshot().phase).toBe('paused_grace');
      expect(machine.isForegroundOrRecentBackground()).toBe(true);

      vi.advanceTimersByTime(20_000);
      expect(disconnectSpy).not.toHaveBeenCalled();
      expect(connected).toBe(true);

      machine.onResume();
      expect(machine.getSnapshot().phase).toBe('resuming');
      expect(machine.areInteractionsBlocked()).toBe(true);
      expect(connectSpy).not.toHaveBeenCalled(); // déjà connecté
      expect(resyncSpy).toHaveBeenCalledTimes(1);

      // Fin de resynchronisation -> clics réactivés
      machine.onResyncComplete();
      expect(machine.getSnapshot().phase).toBe('active');
      expect(machine.areInteractionsBlocked()).toBe(false);

      // Scénario 2 : pause longue (>= 30 s) -> déconnecte proprement à 30 s
      machine.onPause();
      vi.advanceTimersByTime(29_999);
      expect(disconnectSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(connected).toBe(false);
      expect(machine.getSnapshot().phase).toBe('paused_disconnected');
      expect(machine.areInteractionsBlocked()).toBe(true);
      expect(machine.isForegroundOrRecentBackground()).toBe(false);

      // Resume après déconnexion -> reconnecte, garde les clics bloqués tant que resync non terminé
      connectSpy.mockImplementationOnce(() => {
        // Simule une reconnexion asynchrone
      });
      machine.onResume();
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(machine.getSnapshot().phase).toBe('resuming');
      expect(machine.areInteractionsBlocked()).toBe(true);
      expect(resyncSpy).toHaveBeenCalledTimes(1); // attend la reconnexion socket

      // Socket reconnecté -> déclenche room:resync mais clics toujours bloqués
      connected = true;
      machine.onSocketConnected();
      expect(resyncSpy).toHaveBeenCalledTimes(2);
      expect(machine.areInteractionsBlocked()).toBe(true);

      // Réponse de room:resync reçue -> clics de nouveau actifs
      machine.onResyncComplete();
      expect(machine.getSnapshot().phase).toBe('active');
      expect(machine.areInteractionsBlocked()).toBe(false);

      machine.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Propositions de cases IA (Gemini serveur + quota par salle)', () => {
  it('parse, assainit, déduplique et limite les propositions JSON structurées', () => {
    const raw = JSON.stringify({
      proposals: [
        { emoji: '🎉', text: 'Toast improvisé' },
        { emoji: '🎉', text: 'toast improvise' }, // doublon insensible accents/casse
        { emoji: '☕', text: 'Café renversé' }, // déjà présent dans la grille
        { emoji: '⚡', text: '  Réunion qui\u0000 déborde de 15 min  ' },
        { emoji: '😂', text: 'Blague validée par personne' },
      ],
    });

    const parsed = parseAndSanitizeProposals(raw, 2, ['Cafe renverse']);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ emoji: '🎉', text: 'Toast improvisé' });
    expect(parsed[1]).toEqual({ emoji: '⚡', text: 'Réunion qui déborde de 15 min' });
  });

  it('vérifie la clé admin, valide les entrées et limite les appels IA par salle', async () => {
    const store = new MemoryRoomStore();
    const suggestMock = vi.fn(async (input: { theme: string; tone: string; count: number }) =>
      Array.from({ length: input.count }, (_, idx) => ({
        emoji: '✨',
        text: `${input.theme} (${input.tone}) #${idx + 1}`,
      }))
    );

    const server = createBingoServer({
      store,
      allowMissingOrigin: true,
      aiRoomQuota: { maxRequests: 2, windowMs: 60_000 },
      suggestCells: suggestMock,
    });

    await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const address = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const roomA = await server.roomManager.createRoom({
        title: 'Salle A',
        size: 3,
        cells: Array.from({ length: 9 }, (_, i) => ({ text: `Case A${i + 1}`, emoji: '' })),
      });
      const roomB = await server.roomManager.createRoom({
        title: 'Salle B',
        size: 3,
        cells: Array.from({ length: 9 }, (_, i) => ({ text: `Case B${i + 1}`, emoji: '' })),
      });
      expect(roomA.ok).toBe(true);
      expect(roomB.ok).toBe(true);
      if (!roomA.ok || !roomB.ok) return;

      // 1. Sans clé admin -> 401
      const noAuth = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'Soirée', tone: 'drôle', count: 3 }),
      });
      expect(noAuth.status).toBe(401);

      // 2. Mauvaise clé admin -> 403 et ne consomme PAS le quota de la salle
      const wrongAuth = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${roomB.adminKey}`,
        },
        body: JSON.stringify({ theme: 'Soirée', tone: 'drôle', count: 3 }),
      });
      expect(wrongAuth.status).toBe(403);

      // 3. Entrée invalide -> 400
      const invalidCount = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${roomA.adminKey}`,
        },
        body: JSON.stringify({ theme: 'Soirée', tone: 'drôle', count: 99 }),
      });
      expect(invalidCount.status).toBe(400);

      // 4. Appel 1 et 2 sur salle A -> 200 avec propositions structurées et quota décroissant
      const ok1 = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${roomA.adminKey}`,
        },
        body: JSON.stringify({ theme: 'Mariage', tone: 'festif', count: 3 }),
      });
      expect(ok1.status).toBe(200);
      const body1 = (await ok1.json()) as {
        ok: boolean;
        proposals: Array<{ emoji: string; text: string }>;
        quota: { used: number; limit: number; remaining: number };
      };
      expect(body1.ok).toBe(true);
      expect(body1.proposals).toHaveLength(3);
      expect(body1.quota.used).toBe(1);
      expect(body1.quota.limit).toBe(2);
      expect(body1.quota.remaining).toBe(1);

      const ok2 = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${roomA.adminKey}`,
        },
        body: JSON.stringify({ theme: 'Mariage', tone: 'drôle', count: 2 }),
      });
      expect(ok2.status).toBe(200);
      const body2 = (await ok2.json()) as { quota: { remaining: number } };
      expect(body2.quota.remaining).toBe(0);

      // 5. Appel 3 sur salle A -> 429 quota atteint avec message clair
      const blocked = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${roomA.adminKey}`,
        },
        body: JSON.stringify({ theme: 'Mariage', tone: 'absurde', count: 2 }),
      });
      expect(blocked.status).toBe(429);
      const blockedBody = (await blocked.json()) as {
        ok: boolean;
        code: string;
        error: string;
        quota: { remaining: number; limit: number };
      };
      expect(blockedBody.ok).toBe(false);
      expect(blockedBody.code).toBe('AI_ROOM_QUOTA_EXCEEDED');
      expect(blockedBody.error).toContain('Quota');
      expect(blockedBody.quota.remaining).toBe(0);

      // 6. La salle B conserve son propre quota intact
      const okRoomB = await fetch(`${baseUrl}/api/rooms/${roomB.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${roomB.adminKey}`,
        },
        body: JSON.stringify({ theme: 'Road trip', tone: 'familial', count: 2 }),
      });
      expect(okRoomB.status).toBe(200);
      expect(suggestMock).toHaveBeenCalledTimes(3);

      // 7. Vérifie qu'aucun fichier client n'importe @google/genai ni ne référence GEMINI_API_KEY
      const srcDir = path.resolve(process.cwd(), 'src');
      const walk = (dir: string): string[] =>
        fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = path.join(dir, entry.name);
          return entry.isDirectory() ? walk(full) : [full];
        });
      for (const file of walk(srcDir)) {
        const content = fs.readFileSync(file, 'utf8');
        expect(content).not.toContain('@google/genai');
        expect(content).not.toContain('GEMINI_API_KEY');
      }
    } finally {
      await server.close();
    }
  });
});

describe('Liste des parties en cours et récentes (GET /api/rooms/recent)', () => {
  it('construit une requête Drive échappée, trie les salles actives/en ligne en tête et n’expose aucun secret', async () => {
    // 1. Requête Drive sécurisée contre toute injection
    expect(() => buildRecentRoomsQuery("folder' or 1=1")).toThrow();
    const safeQuery = buildRecentRoomsQuery('folder_12345');
    expect(safeQuery).toContain("'folder_12345' in parents");
    expect(safeQuery).toContain('trashed = false');

    // 2. Serveur éphémère avec 3 salles : terminée, active sans joueur connecté, active avec joueur connecté + mot de passe
    const store = new MemoryRoomStore();
    const server = createBingoServer({
      store,
      allowMissingOrigin: true,
      allowedOrigins: 'https://localhost',
    });

    await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const address = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    let liveSocket: TestSocket | null = null;
    try {
      const makeTestCells = (prefix: string) =>
        Array.from({ length: 9 }, (_, i) => ({ text: `${prefix} ${i + 1}`, emoji: '' }));

      const finishedRoom = await server.roomManager.createRoom({
        title: 'Partie terminée',
        size: 3,
        cells: makeTestCells('Fin'),
      });
      expect(finishedRoom.ok).toBe(true);
      if (!finishedRoom.ok) return;
      await server.roomManager.updateStatus({
        code: finishedRoom.code,
        adminKey: finishedRoom.adminKey,
        status: 'finished',
      });

      const activeIdleRoom = await server.roomManager.createRoom({
        title: 'Partie active sans connecté',
        size: 4,
        cells: Array.from({ length: 16 }, (_, i) => ({ text: `Idle ${i + 1}`, emoji: '' })),
      });
      expect(activeIdleRoom.ok).toBe(true);
      if (!activeIdleRoom.ok) return;

      const liveRoom = await server.roomManager.createRoom({
        title: 'Soirée en direct',
        size: 3,
        cells: makeTestCells('Live'),
        password: 'secret-room-password',
        maxPlayers: 10,
      });
      expect(liveRoom.ok).toBe(true);
      if (!liveRoom.ok) return;

      // Connecte un joueur sur liveRoom pour vérifier onlineCount > 0 et la priorité de tri
      liveSocket = await connectSocket(baseUrl);
      const joinAck = await liveSocket.emitWithAck('room:join', {
        code: liveRoom.code,
        playerId: 'recent-player-0001',
        playerSecret: 'recent-player-secret-very-long-0001',
        pseudo: 'Camille',
        color: '#2563EB',
        password: 'secret-room-password',
      });
      expect(joinAck.ok).toBe(true);

      // Requête depuis une origine non autorisée -> 403
      const forbidden = await fetch(`${baseUrl}/api/rooms/recent`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(forbidden.status).toBe(403);

      // Requête valide -> ordre : liveRoom (en ligne) > activeIdleRoom (active) > finishedRoom (terminée)
      const res = await fetch(`${baseUrl}/api/rooms/recent?limit=10`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        configured: boolean;
        rooms: Array<Record<string, unknown>>;
      };
      expect(body.ok).toBe(true);
      expect(body.configured).toBe(true);
      expect(body.rooms.map((r) => r.code)).toEqual([
        liveRoom.code,
        activeIdleRoom.code,
        finishedRoom.code,
      ]);

      const first = body.rooms[0];
      expect(first.title).toBe('Soirée en direct');
      expect(first.size).toBe(3);
      expect(first.status).toBe('active');
      expect(first.hasPassword).toBe(true);
      expect(first.playerCount).toBe(1);
      expect(first.maxPlayers).toBe(10);
      expect(first.onlineCount).toBe(1);

      // Aucune donnée sensible exposée dans le résumé public
      for (const room of body.rooms) {
        expect(room).not.toHaveProperty('adminKey');
        expect(room).not.toHaveProperty('adminKeyHash');
        expect(room).not.toHaveProperty('creatorSecretHash');
        expect(room).not.toHaveProperty('passwordHash');
        expect(room).not.toHaveProperty('fileId');
        expect(room).not.toHaveProperty('players');
      }
    } finally {
      liveSocket?.disconnect();
      await server.close();
    }
  });
});

describe('Reconnexion automatique admin créateur & liste Mes salles (POST /api/rooms/admin)', () => {
  it('reconnecte automatiquement le créateur en tant qu’admin sans #admin, sécurise le jeton par salle et filtre /api/rooms/admin', async () => {
    const store = new MemoryRoomStore();
    const suggestMock = vi.fn(async ({ count }: { count: number }) =>
      Array.from({ length: count }, (_, i) => ({ emoji: '✨', text: `Idée créateur ${i + 1}` }))
    );
    const server = createBingoServer({
      store,
      allowMissingOrigin: true,
      allowedOrigins: 'https://localhost',
      suggestCells: suggestMock,
    });

    await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const address = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    let creatorSocket: TestSocket | null = null;
    let otherSocket: TestSocket | null = null;
    try {
      const creatorId = 'creator-device-0001';
      const creatorSecret = 'creator-device-secret-very-long-0001';
      const otherId = 'other-device-0002';
      const otherSecret = 'other-device-secret-very-long-0002';

      // 1. Le créateur crée une salle A protégée par mot de passe ; un autre joueur crée une salle B
      const roomA = await server.roomManager.createRoom({
        title: 'Ma salle créateur',
        size: 3,
        cells: makeCells(9, 'Créateur'),
        password: 'mot-de-passe-prive',
        creatorPlayerId: creatorId,
        creatorPlayerSecret: creatorSecret,
      });
      expect(roomA.ok).toBe(true);
      if (!roomA.ok) return;

      const roomB = await server.roomManager.createRoom({
        title: 'Salle d’un autre joueur',
        size: 3,
        cells: makeCells(9, 'Autre'),
        creatorPlayerId: otherId,
        creatorPlayerSecret: otherSecret,
      });
      expect(roomB.ok).toBe(true);
      if (!roomB.ok) return;

      // 2. Le créateur inspecte et rejoint la salle A SANS adminKey et SANS mot de passe -> reconnu admin automatiquement
      creatorSocket = await connectSocket(baseUrl);
      const inspectAck = await creatorSocket.emitWithAck('room:inspect', {
        code: roomA.code,
        playerId: creatorId,
        playerSecret: creatorSecret,
      });
      expect(inspectAck.ok).toBe(true);
      if (!inspectAck.ok) return;
      expect(inspectAck.isAdmin).toBe(true);
      expect(inspectAck.adminSessionToken).toBeTruthy();

      const joinAck = await creatorSocket.emitWithAck('room:join', {
        code: roomA.code,
        playerId: creatorId,
        playerSecret: creatorSecret,
        pseudo: 'Orga',
        color: '#2563EB',
      });
      expect(joinAck.ok).toBe(true);
      if (!joinAck.ok) return;
      expect(joinAck.isAdmin).toBe(true);
      const sessionToken = joinAck.adminSessionToken ?? inspectAck.adminSessionToken!;
      expect(sessionToken).toBeTruthy();

      // 3. Le jeton de session permet d'exécuter les actions admin Socket.IO et REST IA sur la salle A
      const statusAck = await creatorSocket.emitWithAck('admin:update_status', {
        code: roomA.code,
        adminKey: sessionToken,
        status: 'paused',
      });
      expect(statusAck.ok).toBe(true);
      if (statusAck.ok) expect(statusAck.room.status).toBe('paused');

      const aiRes = await fetch(`${baseUrl}/api/rooms/${roomA.code}/suggest-cells`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ theme: 'Soirée', tone: 'drôle', count: 2 }),
      });
      expect(aiRes.status).toBe(200);

      // 4. Le jeton de la salle A est strictement refusé sur la salle B (scope salle + créateur)
      const crossRoomAck = await creatorSocket.emitWithAck('admin:update_status', {
        code: roomB.code,
        adminKey: sessionToken,
        status: 'paused',
      });
      expect(crossRoomAck.ok).toBe(false);
      if (!crossRoomAck.ok) expect(crossRoomAck.code).toBe('UNAUTHORIZED_ADMIN');

      // 5. Un autre joueur qui rejoint la salle A avec le mot de passe n'obtient PAS les droits admin
      otherSocket = await connectSocket(baseUrl);
      const otherJoin = await otherSocket.emitWithAck('room:join', {
        code: roomA.code,
        playerId: otherId,
        playerSecret: otherSecret,
        pseudo: 'Invité',
        color: '#DC2626',
        password: 'mot-de-passe-prive',
      });
      expect(otherJoin.ok).toBe(true);
      if (!otherJoin.ok) return;
      expect(otherJoin.isAdmin).toBe(false);
      expect(otherJoin.adminSessionToken).toBeUndefined();

      // 6. POST /api/rooms/admin : refuse mauvaise origine, vérifie playerSecret, et ne renvoie que les salles du créateur
      const badOrigin = await fetch(`${baseUrl}/api/rooms/admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ playerId: creatorId, playerSecret: creatorSecret }),
      });
      expect(badOrigin.status).toBe(403);

      const wrongSecret = await fetch(`${baseUrl}/api/rooms/admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: creatorId,
          playerSecret: 'wrong-secret-trying-to-impersonate',
        }),
      });
      expect(wrongSecret.status).toBe(200);
      const wrongSecretBody = (await wrongSecret.json()) as { rooms: unknown[] };
      expect(wrongSecretBody.rooms).toHaveLength(0);

      const validAdminList = await fetch(`${baseUrl}/api/rooms/admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId: creatorId, playerSecret: creatorSecret }),
      });
      expect(validAdminList.status).toBe(200);
      const adminBody = (await validAdminList.json()) as {
        ok: boolean;
        rooms: Array<Record<string, unknown>>;
      };
      expect(adminBody.ok).toBe(true);
      expect(adminBody.rooms.map((r) => r.code)).toEqual([roomA.code]);
      expect(adminBody.rooms[0]).not.toHaveProperty('adminKey');
      expect(adminBody.rooms[0]).not.toHaveProperty('adminKeyHash');
      expect(adminBody.rooms[0]).not.toHaveProperty('creatorSecretHash');
      expect(adminBody.rooms[0]).not.toHaveProperty('passwordHash');
    } finally {
      creatorSocket?.disconnect();
      otherSocket?.disconnect();
      await server.close();
    }
  });
});

describe('Connexion Google Drive & choix de dossier sur Android (relais PKCE S256)', () => {
  it('analyse les liens profonds bingolive://drive-auth sans accepter d’identifiants ou schémas invalides', () => {
    const validId = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    expect(parseDriveAuthDeepLink(`bingolive://drive-auth?handoff=${validId}`)).toEqual({
      handoffId: validId,
    });
    expect(parseDriveAuthDeepLink(`bingolive://drive-auth#handoff=${validId}`)).toEqual({
      handoffId: validId,
    });
    expect(
      parseDriveAuthDeepLink(`https://serveur.example.com/drive-auth#handoff=${validId}`)
    ).toEqual({
      handoffId: validId,
    });
    expect(parseDriveAuthDeepLink('bingolive://drive-auth?handoff=tropcourt')).toBeNull();
    expect(parseDriveAuthDeepLink('javascript:alert(1)')).toBeNull();
    expect(parseDriveAuthDeepLink('bingolive://r/A7K9P2')).toBeNull();
  });

  it('effectue le relais PKCE complet depuis https://localhost, garde le jeton OAuth côté serveur et permet de lister/créer un dossier Drive', async () => {
    const store = new MemoryRoomStore();
    const fakeGoogleAccessToken = 'ya29.fake-google-drive-access-token-secret-12345';
    const folders: Array<{ id: string; name: string; modifiedTime: string | null }> = [
      { id: 'folder_bingo_01', name: 'Bingo Live', modifiedTime: '2026-12-05T10:00:00.000Z' },
    ];

    const server = createBingoServer({
      store,
      allowMissingOrigin: false,
      ownerDriveOps: {
        validateOwnerAccessToken: async (token) => {
          if (token !== fakeGoogleAccessToken) {
            throw new Error('Jeton Google refusé');
          }
          return { email: 'orga@example.com', displayName: 'Organisateur' };
        },
        listOwnerDriveFolders: async (token) => {
          if (token !== fakeGoogleAccessToken) throw new Error('Unauthorized');
          return [...folders];
        },
        createOwnerDriveFolder: async (token, name) => {
          if (token !== fakeGoogleAccessToken) throw new Error('Unauthorized');
          const created = {
            id: `folder_created_${folders.length + 1}`,
            name,
            modifiedTime: new Date().toISOString(),
          };
          folders.unshift(created);
          return created;
        },
      },
    });

    await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const address = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');

      // 1. Origine inconnue refusée sur /handoff/start
      const forbiddenStart = await fetch(`${baseUrl}/api/owner/drive/handoff/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ challenge }),
      });
      expect(forbiddenStart.status).toBe(403);

      // 2. Android (Origin: https://localhost) démarre un relais PKCE
      const startRes = await fetch(`${baseUrl}/api/owner/drive/handoff/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
        },
        body: JSON.stringify({ challenge }),
      });
      expect(startRes.status).toBe(200);
      const startBody = (await startRes.json()) as { ok: boolean; handoffId: string };
      expect(startBody.ok).toBe(true);
      expect(startBody.handoffId.length).toBeGreaterThanOrEqual(24);

      // 3. Avant la connexion dans Chrome, claim renvoie status = pending ; mauvais verifier -> 403
      const pendingRes = await fetch(`${baseUrl}/api/owner/drive/handoff/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
        },
        body: JSON.stringify({ handoffId: startBody.handoffId, verifier }),
      });
      expect(pendingRes.status).toBe(200);
      expect(await pendingRes.json()).toEqual({ ok: true, status: 'pending' });

      const badVerifierRes = await fetch(`${baseUrl}/api/owner/drive/handoff/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
        },
        body: JSON.stringify({
          handoffId: startBody.handoffId,
          verifier: crypto.randomBytes(32).toString('base64url'),
        }),
      });
      expect(badVerifierRes.status).toBe(403);

      // 4. Chrome sur la page /drive-auth (même origine serveur) valide le jeton Google
      const badTokenComplete = await fetch(`${baseUrl}/api/owner/drive/handoff/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: 'Bearer invalid-google-token-value',
        },
        body: JSON.stringify({ handoffId: startBody.handoffId }),
      });
      expect(badTokenComplete.status).toBe(401);

      const completeRes = await fetch(`${baseUrl}/api/owner/drive/handoff/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Authorization: `Bearer ${fakeGoogleAccessToken}`,
        },
        body: JSON.stringify({ handoffId: startBody.handoffId }),
      });
      expect(completeRes.status).toBe(200);
      expect(await completeRes.json()).toEqual({
        ok: true,
        owner: { email: 'orga@example.com' },
      });

      // 5. Android récupère la session : reçoit un setupToken opaque (jamais le jeton Google brut)
      const claimRes = await fetch(`${baseUrl}/api/owner/drive/handoff/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
        },
        body: JSON.stringify({ handoffId: startBody.handoffId, verifier }),
      });
      expect(claimRes.status).toBe(200);
      const claimText = await claimRes.text();
      expect(claimText).not.toContain(fakeGoogleAccessToken);
      const claimBody = JSON.parse(claimText) as {
        ok: boolean;
        status: string;
        setupToken: string;
        owner: { email: string };
      };
      expect(claimBody.ok).toBe(true);
      expect(claimBody.status).toBe('ready');
      expect(claimBody.setupToken.startsWith('setup_')).toBe(true);
      expect(claimBody.owner.email).toBe('orga@example.com');

      // 6. Usage unique : une seconde tentative de claim échoue en 404
      const replayRes = await fetch(`${baseUrl}/api/owner/drive/handoff/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
        },
        body: JSON.stringify({ handoffId: startBody.handoffId, verifier }),
      });
      expect(replayRes.status).toBe(404);

      // 7. Android liste et crée des dossiers Drive avec Authorization: Bearer setup_...
      const listRes = await fetch(`${baseUrl}/api/owner/drive/folders`, {
        headers: {
          Origin: 'https://localhost',
          Authorization: `Bearer ${claimBody.setupToken}`,
        },
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        ok: boolean;
        folders: Array<{ id: string; name: string }>;
      };
      expect(listBody.ok).toBe(true);
      expect(listBody.folders[0]?.name).toBe('Bingo Live');

      const createFolderRes = await fetch(`${baseUrl}/api/owner/drive/folders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://localhost',
          Authorization: `Bearer ${claimBody.setupToken}`,
        },
        body: JSON.stringify({ name: 'Soirées Android' }),
      });
      expect(createFolderRes.status).toBe(200);
      const createdBody = (await createFolderRes.json()) as {
        ok: boolean;
        folder: { id: string; name: string };
      };
      expect(createdBody.ok).toBe(true);
      expect(createdBody.folder.name).toBe('Soirées Android');
    } finally {
      await server.close();
    }
  });
});

// Test d'intégration optionnel contre Google Drive réel si TEST_DRIVE_FOLDER_ID + creds OAuth2 sont fournis
const hasDriveIntegrationEnv = Boolean(
  process.env.TEST_DRIVE_FOLDER_ID &&
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN
);

describe.skipIf(!hasDriveIntegrationEnv)(
  'Intégration Google Drive réelle (TEST_DRIVE_FOLDER_ID)',
  () => {
    it('crée, lit, met à jour avec If-Match et supprime un fichier dans TEST_DRIVE_FOLDER_ID', async () => {
      const driveStore = new DriveRoomStore({
        overrideFolderId: process.env.TEST_DRIVE_FOLDER_ID,
      });
      expect(driveStore.isConfigured()).toBe(true);
      const result = await driveStore.testRoundTrip();
      expect(result.ok).toBe(true);
      expect(result.steps.create).toBe(true);
      expect(result.steps.read).toBe(true);
      expect(result.steps.updateWithEtag).toBe(true);
      expect(result.steps.cleanup).toBe(true);
    });
  }
);
