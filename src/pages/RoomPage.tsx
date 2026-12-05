import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  BellRing,
  Check,
  Clock,
  Flag,
  Grid3X3,
  History,
  Pause,
  Pencil,
  Play,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Timer,
  Trophy,
  UserPen,
  Users,
  X,
} from 'lucide-react';
import { QUICK_EMOJIS } from '../../shared/gridUtils.ts';
import {
  CELL_EMOJI_MAX_LENGTH,
  CELL_TEXT_MAX_LENGTH,
  normalizeRoomCode,
  PRESENCE_ACTIVE_WINDOW_MS,
  PRESENCE_PING_INTERVAL_MS,
  REACTION_COOLDOWN_MS,
  ROOM_CODE_LENGTH,
  type ReactionEmoji,
  type ReactionReceivedEvent,
  type RoomPresenceEvent,
} from '../../shared/protocol.ts';
import { computeRoundScoring } from '../../shared/scoring.ts';
import type {
  GridSize,
  PublicPlayer,
  PublicRoomState,
  RoomCell,
  RoomStatus,
} from '../../shared/types.ts';
import {
  AdminDrawer,
  type AdminRulesUpdateInput,
  type AdminStatusUpdateInput,
} from '../components/AdminDrawer.tsx';
import { BingoCell } from '../components/BingoCell.tsx';
import { CellDetailModal } from '../components/CellDetailModal.tsx';
import { ConfettiOverlay } from '../components/ConfettiOverlay.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { DeviceSettingsPanel } from '../components/DeviceSettingsPanel.tsx';
import type { GridEditorSubmitValues } from '../components/GridEditorForm.tsx';
import { IdentityForm } from '../components/IdentityForm.tsx';
import {
  FloatingReactionsOverlay,
  ReactionBar,
  type FloatingReactionItem,
} from '../components/ReactionBar.tsx';
import { ResultsModal } from '../components/ResultsModal.tsx';
import { ShareModal } from '../components/ShareModal.tsx';
import { useDevicePreferences } from '../context/PreferencesContext.tsx';
import { useSocketConnection } from '../hooks/useSocketConnection.ts';
import {
  computeTimerElapsedMs,
  formatClaimTime,
  formatDurationMmSs,
  formatLocalTimeHHmm,
} from '../lib/colorContrast.ts';
import {
  clearAllDeviceData,
  extractAdminKeyFromHash,
  getOrCreateDeviceIdentity,
  updateSavedPreferences,
} from '../lib/identity.ts';
import { getTextSizeMultiplier } from '../lib/preferences.ts';
import { recordLocalRecentRoom } from '../lib/recentRooms.ts';
import {
  playBingoFanfare,
  playOneCellLeftSound,
  playPeerClaimSound,
} from '../lib/sound.ts';
import { platform } from '../platform/index.ts';

interface LocationState {
  justCreated?: boolean;
  adminKey?: string;
}

const GRID_COLS_CLASS: Record<GridSize, string> = {
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
};

export function RoomPage() {
  const { code: rawCode } = useParams<{ code: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const locationState = (location.state as LocationState | null) ?? null;

  const roomCode = normalizeRoomCode(rawCode ?? '');
  const urlAdminKey = useMemo(
    () => extractAdminKeyFromHash(location.hash) ?? locationState?.adminKey ?? null,
    [location.hash, locationState?.adminKey]
  );
  // Jeton de session admin signé par le serveur (en mémoire uniquement, jamais en localStorage)
  const [sessionAdminKey, setSessionAdminKey] = useState<string | null>(null);
  const adminKey = urlAdminKey ?? sessionAdminKey;

  const {
    socket,
    status: socketStatus,
    connectionError,
    resyncRequestId,
    interactionsBlocked,
    markResyncComplete,
    isForegroundOrRecentBackground,
  } = useSocketConnection();
  const { preferences, resetPreferences } = useDevicePreferences();

  const [identity, setIdentity] = useState(() => getOrCreateDeviceIdentity());
  const [room, setRoom] = useState<PublicRoomState | null>(null);
  const [self, setSelf] = useState<PublicPlayer | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const [phase, setPhase] = useState<'loading' | 'onboarding' | 'playing' | 'error'>('loading');
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [pendingCellIndex, setPendingCellIndex] = useState<number | null>(null);
  const [confirmClaimCellIndex, setConfirmClaimCellIndex] = useState<number | null>(null);
  const [unclaimTarget, setUnclaimTarget] = useState<{
    cellIndex: number;
    targetPlayerId: string;
    targetPseudo: string;
  } | null>(null);
  const [sharedCellManageIndex, setSharedCellManageIndex] = useState<number | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(Boolean(locationState?.justCreated));
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Navigation basse (Étape 5) : Grille / Joueurs / Historique / Réglages
  const [activeTab, setActiveTab] = useState<'grid' | 'players' | 'history' | 'settings'>('grid');
  const [leaveAndEraseOpen, setLeaveAndEraseOpen] = useState(false);

  // Édition rapide d'une case sur la grille (admin uniquement)
  const [cellEditMode, setCellEditMode] = useState(false);
  const [editingCell, setEditingCell] = useState<{
    index: number;
    originalText: string;
    hasClaims: boolean;
    text: string;
    emoji: string;
  } | null>(null);
  const [confirmClearEditedCell, setConfirmClearEditedCell] = useState(false);

  const [toast, setToast] = useState<{ id: number; text: string; tone: 'info' | 'error' } | null>(
    null
  );

  // Étape 4 : vie de la partie (surbrillance, Bingo, alerte 1 case, réactions, détail, résultats)
  const [highlightedCells, setHighlightedCells] = useState<Set<number>>(() => new Set());
  const [confettiBurstKey, setConfettiBurstKey] = useState(0);
  const [bingoBanner, setBingoBanner] = useState<{
    winners: string[];
    labels: string[];
    atLabel: string;
  } | null>(null);
  const [oneCellLeftBanner, setOneCellLeftBanner] = useState<string | null>(null);
  const [floatingReactions, setFloatingReactions] = useState<FloatingReactionItem[]>([]);
  const [reactionCoolingDown, setReactionCoolingDown] = useState(false);
  const [detailCellIndex, setDetailCellIndex] = useState<number | null>(null);
  const [resultsOpen, setResultsOpen] = useState(false);

  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reactionCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const roomRef = useRef<PublicRoomState | null>(null);
  const prefsRef = useRef(preferences);
  const initializedRoundKeyRef = useRef<string | null>(null);
  const seenCompletedIdsRef = useRef<Set<string>>(new Set());
  const seenAlmostIdsRef = useRef<Set<string>>(new Set());

  roomRef.current = room;
  prefsRef.current = preferences;

  const showToast = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, tone });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 3400);
  }, []);

  const flashCellHighlight = useCallback((cellIndex: number) => {
    const existing = highlightTimersRef.current.get(cellIndex);
    if (existing) clearTimeout(existing);
    setHighlightedCells((prev) => {
      const next = new Set(prev);
      next.add(cellIndex);
      return next;
    });
    const timer = setTimeout(() => {
      highlightTimersRef.current.delete(cellIndex);
      setHighlightedCells((prev) => {
        if (!prev.has(cellIndex)) return prev;
        const next = new Set(prev);
        next.delete(cellIndex);
        return next;
      });
    }, 2400);
    highlightTimersRef.current.set(cellIndex, timer);
  }, []);

  useEffect(() => {
    const highlightMap = highlightTimersRef.current;
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (reactionCooldownTimerRef.current) clearTimeout(reactionCooldownTimerRef.current);
      for (const timer of highlightMap.values()) {
        clearTimeout(timer);
      }
      highlightMap.clear();
    };
  }, []);

  // Réinitialise l'état si on navigue vers une autre salle (ex: après Dupliquer)
  useEffect(() => {
    setPhase('loading');
    setRoom(null);
    setSelf(null);
    setIsAdmin(false);
    setSessionAdminKey(null);
    setAdminOpen(false);
    setCellEditMode(false);
    setEditingCell(null);
    setDetailCellIndex(null);
    setResultsOpen(false);
    setBingoBanner(null);
    setOneCellLeftBanner(null);
    setFloatingReactions([]);
    initializedRoundKeyRef.current = null;
    seenCompletedIdsRef.current = new Set();
    seenAlmostIdsRef.current = new Set();
    setFatalError(null);
    if (locationState?.justCreated) {
      setShareOpen(true);
    }
  }, [roomCode, locationState?.justCreated]);

  // Mémorise la salle dans l'historique local de l'appareil (sans aucune clé admin)
  useEffect(() => {
    if (!room) return;
    recordLocalRecentRoom({
      code: room.code,
      title: room.title,
      size: room.size,
      status: room.status,
      hasPassword: room.hasPassword,
    });
  }, [room?.code, room?.title, room?.size, room?.status, room?.hasPassword]);

  // 1. Inspection initiale de la salle & connexion automatique si appareil connu
  useEffect(() => {
    if (roomCode.length !== ROOM_CODE_LENGTH) {
      setPhase('error');
      setFatalError('Le code de salle dans l’URL est invalide (6 caractères attendus).');
      return;
    }

    if (socketStatus !== 'connected') {
      return;
    }

    if (phase === 'playing' || phase === 'onboarding' || phase === 'error') {
      return;
    }

    let cancelled = false;
    setFatalError(null);

    socket.emit(
      'room:inspect',
      {
        code: roomCode,
        playerId: identity.playerId,
        playerSecret: identity.playerSecret,
        adminKey: urlAdminKey ?? undefined,
      },
      (inspectRes) => {
        if (cancelled) return;
        if (!inspectRes.ok) {
          setPhase('error');
          setFatalError(inspectRes.error);
          return;
        }

        setRoom(inspectRes.room);
        setIsAdmin(inspectRes.isAdmin);
        if (inspectRes.adminSessionToken) {
          setSessionAdminKey(inspectRes.adminSessionToken);
        }

        if (inspectRes.knownPlayer) {
          socket.emit(
            'room:join',
            {
              code: roomCode,
              playerId: identity.playerId,
              playerSecret: identity.playerSecret,
              adminKey: urlAdminKey ?? inspectRes.adminSessionToken ?? undefined,
            },
            (joinRes) => {
              if (cancelled) return;
              if (!joinRes.ok) {
                if (joinRes.code === 'PLAYER_EXCLUDED') {
                  setPhase('error');
                  setFatalError(joinRes.error);
                  return;
                }
                setPhase('onboarding');
                setFormError(joinRes.error);
                return;
              }
              setRoom(joinRes.room);
              setSelf(joinRes.self);
              setIsAdmin(joinRes.isAdmin);
              if (joinRes.adminSessionToken) {
                setSessionAdminKey(joinRes.adminSessionToken);
              }
              setPhase('playing');
            }
          );
        } else {
          setPhase('onboarding');
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [roomCode, socket, socketStatus, identity.playerId, identity.playerSecret, urlAdminKey, phase]);

  // 2. Resynchronisation complète automatique après reconnexion ou reprise (resume Android)
  useEffect(() => {
    if (resyncRequestId === 0 || socketStatus !== 'connected') return;

    if (phase === 'playing') {
      let cancelled = false;
      socket.emit(
        'room:resync',
        {
          code: roomCode,
          playerId: identity.playerId,
          playerSecret: identity.playerSecret,
        },
        (res) => {
          if (cancelled) return;
          markResyncComplete();
          if (res.ok) {
            setRoom(res.room);
            if (res.isAdmin) setIsAdmin(true);
            if (res.adminSessionToken) setSessionAdminKey(res.adminSessionToken);
            const updatedSelf = res.room.players.find((p) => p.id === identity.playerId);
            if (updatedSelf) setSelf(updatedSelf);
            showToast('Grille resynchronisée');
          } else if (res.code === 'PLAYER_EXCLUDED') {
            setPhase('error');
            setFatalError(res.error);
          }
        }
      );
      return () => {
        cancelled = true;
      };
    }

    if (phase === 'onboarding') {
      let cancelled = false;
      socket.emit(
        'room:inspect',
        {
          code: roomCode,
          playerId: identity.playerId,
          playerSecret: identity.playerSecret,
          adminKey: urlAdminKey ?? undefined,
        },
        (inspectRes) => {
          if (cancelled) return;
          markResyncComplete();
          if (inspectRes.ok) {
            setRoom(inspectRes.room);
            setIsAdmin(inspectRes.isAdmin);
            if (inspectRes.adminSessionToken) {
              setSessionAdminKey(inspectRes.adminSessionToken);
            }
          }
        }
      );
      return () => {
        cancelled = true;
      };
    }

    markResyncComplete();
  }, [
    resyncRequestId,
    socketStatus,
    phase,
    socket,
    roomCode,
    identity.playerId,
    identity.playerSecret,
    urlAdminKey,
    markResyncComplete,
    showToast,
  ]);

  // 3. Abonnement aux événements temps réel du serveur
  useEffect(() => {
    const onRoomState = (payload: { room: PublicRoomState }) => {
      if (payload.room.code !== roomCode) return;
      setRoom(payload.room);
      const updatedSelf = payload.room.players.find((p) => p.id === identity.playerId);
      if (updatedSelf) {
        if (updatedSelf.excluded) {
          setPhase('error');
          setFatalError('Vous avez été exclu de cette salle par l’administrateur.');
          return;
        }
        setSelf(updatedSelf);
      }
    };

    const onCellUpdated = (payload: {
      code: string;
      round: number;
      cellIndex: number;
      claims: RoomCell['claims'];
      cell?: RoomCell;
      event: PublicRoomState['events'][number];
      lastActivityAt: string;
    }) => {
      if (payload.code !== roomCode) return;

      // Notification discrète + surbrillance quand un autre joueur valide une case
      const snapshot = roomRef.current;
      const isPeerValidation =
        payload.event.playerId !== null &&
        payload.event.playerId !== identity.playerId &&
        (payload.event.type === 'cell_claimed' || payload.event.type === 'cell_claim_approved');

      if (snapshot && isPeerValidation && payload.round === snapshot.currentRound) {
        const actor = snapshot.players.find((p) => p.id === payload.event.playerId);
        const roundObj = snapshot.rounds.find((r) => r.round === payload.round);
        const cellText =
          payload.cell?.text ??
          roundObj?.cells[payload.cellIndex]?.text ??
          `Case #${payload.cellIndex + 1}`;
        flashCellHighlight(payload.cellIndex);
        const p = prefsRef.current;
        if (p.notificationsEnabled) {
          const msg = `${actor?.pseudo ?? 'Un joueur'} a validé « ${cellText} »`;
          showToast(msg);
          const shouldSendLocalNotification = platform.isNative
            ? isForegroundOrRecentBackground()
            : typeof document !== 'undefined' && document.hidden;
          if (shouldSendLocalNotification) {
            void platform.notify(snapshot.title, { body: msg });
          }
        }
        playPeerClaimSound(p.soundEnabled && snapshot.settings.soundEnabled);
      }

      setRoom((prev) => {
        if (!prev) return prev;
        const nextRounds = prev.rounds.map((r) => {
          if (r.round !== payload.round) return r;
          const nextCells = r.cells.map((cell, idx) =>
            idx === payload.cellIndex
              ? payload.cell
                ? payload.cell
                : { ...cell, claims: payload.claims }
              : cell
          );
          return { ...r, cells: nextCells };
        });
        const hasEvent = prev.events.some((e) => e.id === payload.event.id);
        return {
          ...prev,
          lastActivityAt: payload.lastActivityAt,
          rounds: nextRounds,
          events: hasEvent ? prev.events : [...prev.events, payload.event],
        };
      });
    };

    const onPlayerUpdated = (payload: {
      code: string;
      player: PublicPlayer;
      lastActivityAt: string;
    }) => {
      if (payload.code !== roomCode) return;
      setRoom((prev) => {
        if (!prev) return prev;
        const exists = prev.players.some((p) => p.id === payload.player.id);
        const nextPlayers = exists
          ? prev.players.map((p) => (p.id === payload.player.id ? payload.player : p))
          : [...prev.players, payload.player];
        return {
          ...prev,
          lastActivityAt: payload.lastActivityAt,
          players: nextPlayers,
        };
      });
      if (payload.player.id === identity.playerId) {
        setSelf(payload.player);
      }
    };

    const onPresence = (payload: RoomPresenceEvent) => {
      if (payload.code !== roomCode) return;
      const onlineSet = new Set(payload.onlinePlayerIds);
      const lastSeenMap = payload.lastSeenByPlayerId ?? {};
      setRoom((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          players: prev.players.map((p) => ({
            ...p,
            online: !p.excluded && onlineSet.has(p.id),
            lastSeenAt: lastSeenMap[p.id] ?? p.lastSeenAt,
          })),
        };
      });
    };

    const onReaction = (payload: ReactionReceivedEvent) => {
      if (payload.code !== roomCode) return;
      const item: FloatingReactionItem = {
        id: payload.id,
        emoji: payload.emoji,
        pseudo: payload.pseudo,
        color: payload.color,
        offsetPercent: 14 + Math.floor(Math.random() * 72),
      };
      setFloatingReactions((prev) => [...prev.slice(-16), item]);
      setTimeout(() => {
        setFloatingReactions((prev) => prev.filter((r) => r.id !== item.id));
      }, 2500);
    };

    const onKicked = (payload: { code: string; reason: string }) => {
      if (payload.code !== roomCode) return;
      setPhase('error');
      setFatalError(payload.reason);
    };

    socket.on('room:state', onRoomState);
    socket.on('cell:updated', onCellUpdated);
    socket.on('player:updated', onPlayerUpdated);
    socket.on('room:presence', onPresence);
    socket.on('reaction:received', onReaction);
    socket.on('room:kicked', onKicked);

    return () => {
      socket.off('room:state', onRoomState);
      socket.off('cell:updated', onCellUpdated);
      socket.off('player:updated', onPlayerUpdated);
      socket.off('room:presence', onPresence);
      socket.off('reaction:received', onReaction);
      socket.off('room:kicked', onKicked);
    };
  }, [
    socket,
    roomCode,
    identity.playerId,
    flashCellHighlight,
    showToast,
    isForegroundOrRecentBackground,
  ]);

  // 4. Battement de présence éphémère toutes les 60 s (aucune écriture Drive)
  useEffect(() => {
    if (phase !== 'playing' || socketStatus !== 'connected') return;
    const interval = setInterval(() => {
      socket.emit('presence:ping', { code: roomCode, playerId: identity.playerId }, () => {});
    }, PRESENCE_PING_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [phase, socketStatus, socket, roomCode, identity.playerId]);

  // 5. Horloge locale : 1 s si chrono/since_start actif, sinon 15 s (présence < 2 min & heure relative)
  const needsFastTick = Boolean(
    room &&
      ((room.timer.enabled && room.status === 'active') ||
        room.settings.timeDisplayMode === 'since_start')
  );

  useEffect(() => {
    if (phase !== 'playing') return;
    setNowMs(Date.now());
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, needsFastTick ? 1000 : 15_000);
    return () => clearInterval(interval);
  }, [phase, needsFastTick]);

  // -------------------------------------------------------------------------
  // Actions joueur
  // -------------------------------------------------------------------------

  const handleOnboardingSubmit = (pseudo: string, color: string, password?: string) => {
    if (socketStatus !== 'connected') {
      setFormError('Vous êtes hors ligne. Reconnexion en cours…');
      return;
    }
    setFormBusy(true);
    setFormError(null);

    socket.emit(
      'room:join',
      {
        code: roomCode,
        playerId: identity.playerId,
        playerSecret: identity.playerSecret,
        pseudo,
        color,
        adminKey: adminKey ?? undefined,
        password,
      },
      (res) => {
        setFormBusy(false);
        if (!res.ok) {
          if (res.code === 'PLAYER_EXCLUDED') {
            setPhase('error');
            setFatalError(res.error);
            return;
          }
          setFormError(res.error);
          return;
        }
        const updatedId = updateSavedPreferences(res.self.pseudo, res.self.color);
        setIdentity(updatedId);
        setRoom(res.room);
        setSelf(res.self);
        setIsAdmin(res.isAdmin);
        if (res.adminSessionToken) {
          setSessionAdminKey(res.adminSessionToken);
        }
        setPhase('playing');
      }
    );
  };

  const handleProfileUpdate = (pseudo: string, color: string) => {
    if (socketStatus !== 'connected') {
      setFormError('Vous êtes hors ligne.');
      return;
    }
    setFormBusy(true);
    setFormError(null);

    socket.emit(
      'player:update',
      {
        code: roomCode,
        playerId: identity.playerId,
        playerSecret: identity.playerSecret,
        pseudo,
        color,
      },
      (res) => {
        setFormBusy(false);
        if (!res.ok) {
          setFormError(res.error);
          return;
        }
        const updatedId = updateSavedPreferences(res.player.pseudo, res.player.color);
        setIdentity(updatedId);
        setSelf(res.player);
        setEditProfileOpen(false);
        showToast('Profil mis à jour');
      }
    );
  };

  // -------------------------------------------------------------------------
  // Actions Admin (Étape 2 — vérifiées côté serveur via adminKey)
  // -------------------------------------------------------------------------

  const handleAdminSaveGrid = (values: GridEditorSubmitValues, confirmClearClaims: boolean) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);

    socket.emit(
      'room:update_grid',
      {
        code: room.code,
        adminKey,
        title: values.title,
        description: values.description,
        size: values.size,
        freeCenter: values.freeCenter,
        cells: values.cells,
        pool: values.pool,
        confirmClearClaims,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        setRoom(res.room);
        setAdminOpen(false);
        showToast(
          res.startedNewRound
            ? `Nouvelle manche démarrée (Manche ${res.room.currentRound})`
            : 'Grille mise à jour'
        );
      }
    );
  };

  const handleAdminShuffleNewRound = () => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit('room:shuffle', { code: room.code, adminKey, drawFromPool: true }, (res) => {
      setAdminBusy(false);
      if (!res.ok) {
        setAdminError(res.error);
        return;
      }
      setRoom(res.room);
      setAdminOpen(false);
      showToast(`Grille mélangée — Manche ${res.room.currentRound}`);
    });
  };

  const handleAdminDuplicate = () => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'room:duplicate',
      {
        code: room.code,
        adminKey,
        creatorPlayerId: identity.playerId,
        creatorPlayerSecret: identity.playerSecret,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        setAdminOpen(false);
        navigate(`/r/${res.code}#admin=${encodeURIComponent(res.adminKey)}`, {
          state: { justCreated: true, adminKey: res.adminKey },
        });
      }
    );
  };

  const handleAdminUpdateAccess = (opts: {
    maxPlayers: number | null;
    password?: string | null;
  }) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'room:update_meta',
      {
        code: room.code,
        adminKey,
        maxPlayers: opts.maxPlayers,
        password: opts.password,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        setRoom(res.room);
        showToast('Réglages d’accès enregistrés');
      }
    );
  };

  const handleAdminRenamePlayer = (targetPlayerId: string, newPseudo: string) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'admin:rename_player',
      {
        code: room.code,
        adminKey,
        targetPlayerId,
        pseudo: newPseudo,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        showToast(`Joueur renommé en « ${res.player.pseudo} »`);
      }
    );
  };

  const handleAdminKickPlayer = (targetPlayerId: string, removeClaims: boolean) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'admin:kick_player',
      {
        code: room.code,
        adminKey,
        targetPlayerId,
        removeClaims,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        setRoom(res.room);
        showToast(
          removeClaims ? 'Joueur exclu et cases retirées' : 'Joueur exclu (cases conservées)'
        );
      }
    );
  };

  // --- Actions Admin Étape 3 ---

  const handleAdminUpdateRules = (rules: AdminRulesUpdateInput) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'admin:update_rules',
      {
        code: room.code,
        adminKey,
        ...rules,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        setRoom(res.room);
        showToast('Règles de la partie enregistrées');
      }
    );
  };

  const handleAdminUpdateStatus = (statusUpdate: AdminStatusUpdateInput) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'admin:update_status',
      {
        code: room.code,
        adminKey,
        ...statusUpdate,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          setAdminError(res.error);
          return;
        }
        setRoom(res.room);
        setNowMs(Date.now());
        if (statusUpdate.status) {
          const labels: Record<RoomStatus, string> = {
            waiting: 'Partie mise en attente',
            active: 'Partie en cours',
            paused: 'Partie mise en pause (grille verrouillée)',
            finished: 'Partie terminée',
          };
          showToast(labels[statusUpdate.status]);
        } else if (statusUpdate.resetTimer) {
          showToast('Chronomètre remis à zéro');
        } else {
          showToast('Chronomètre mis à jour');
        }
      }
    );
  };

  const handleAdminStartNewRound = (shuffle: boolean) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit('room:new_round', { code: room.code, adminKey, shuffle }, (res) => {
      setAdminBusy(false);
      if (!res.ok) {
        setAdminError(res.error);
        return;
      }
      setRoom(res.room);
      setAdminOpen(false);
      setNowMs(Date.now());
      showToast(`Nouvelle manche démarrée (Manche ${res.room.currentRound})`);
    });
  };

  const handleAdminReviewClaim = (
    cellIndex: number,
    targetPlayerId: string,
    decision: 'approve' | 'reject'
  ) => {
    if (!adminKey || !room) return;
    setAdminBusy(true);
    socket.emit(
      'admin:review_claim',
      {
        code: room.code,
        adminKey,
        round: room.currentRound,
        cellIndex,
        targetPlayerId,
        decision,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          showToast(res.error, 'error');
          return;
        }
        showToast(decision === 'approve' ? 'Validation acceptée' : 'Validation refusée');
      }
    );
  };

  const submitSingleCellEdit = (confirmClearClaims: boolean) => {
    if (!editingCell || !adminKey || !room) return;
    setAdminBusy(true);
    setAdminError(null);
    socket.emit(
      'room:update_cell',
      {
        code: room.code,
        adminKey,
        round: room.currentRound,
        cellIndex: editingCell.index,
        text: editingCell.text.trim(),
        emoji: editingCell.emoji.trim(),
        confirmClearClaims,
      },
      (res) => {
        setAdminBusy(false);
        if (!res.ok) {
          if (res.code === 'CONFIRMATION_REQUIRED') {
            setConfirmClearEditedCell(true);
            return;
          }
          setAdminError(res.error);
          return;
        }
        setEditingCell(null);
        setConfirmClearEditedCell(false);
        showToast(
          res.clearedClaims
            ? 'Case modifiée et validations effacées'
            : 'Case mise à jour'
        );
      }
    );
  };

  const handleSingleCellFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingCell) return;
    const nextText = editingCell.text.trim();
    if (!nextText) return;

    if (editingCell.hasClaims && nextText !== editingCell.originalText) {
      setConfirmClearEditedCell(true);
      return;
    }
    submitSingleCellEdit(false);
  };

  // -------------------------------------------------------------------------
  // Données dérivées
  // -------------------------------------------------------------------------

  const currentRound = useMemo(() => {
    if (!room) return null;
    return room.rounds.find((r) => r.round === room.currentRound) ?? room.rounds[0] ?? null;
  }, [room]);

  const playersById = useMemo(() => {
    const map = new Map<string, PublicPlayer>();
    if (room) {
      for (const p of room.players) {
        map.set(p.id, p);
      }
    }
    return map;
  }, [room]);

  const activePlayers = useMemo(
    () => (room ? room.players.filter((p) => !p.excluded) : []),
    [room]
  );

  const roundScoring = useMemo(() => {
    if (!room || !currentRound) return null;
    return computeRoundScoring(
      currentRound,
      room.size,
      room.settings,
      room.players.map((p) => p.id)
    );
  }, [room, currentRound]);

  // 6. Détection en direct des nouveaux Bingo & alertes « plus qu’une case »
  useEffect(() => {
    if (phase !== 'playing' || !room || !currentRound || !roundScoring) return;
    const roundKey = `${room.code}:${room.currentRound}`;

    const currentCompletedIds = new Set(roundScoring.completedPatterns.map((p) => p.id));
    const currentAlmostIds = new Set(roundScoring.almostCompletedPatterns.map((p) => p.id));

    // Initialisation silencieuse au chargement de la salle ou changement de manche
    if (initializedRoundKeyRef.current !== roundKey) {
      initializedRoundKeyRef.current = roundKey;
      seenCompletedIdsRef.current = currentCompletedIds;
      seenAlmostIdsRef.current = currentAlmostIds;
      setBingoBanner(null);
      setOneCellLeftBanner(null);
      return;
    }

    const newlyCompleted = roundScoring.completedPatterns.filter(
      (cp) => !seenCompletedIdsRef.current.has(cp.id)
    );
    seenCompletedIdsRef.current = currentCompletedIds;

    if (newlyCompleted.length > 0) {
      const winnerSet = new Set<string>();
      const labels: string[] = [];
      let latestAt: string | null = null;
      for (const cp of newlyCompleted) {
        labels.push(cp.label);
        if (cp.completedByPlayerId) {
          const pseudo = playersById.get(cp.completedByPlayerId)?.pseudo;
          if (pseudo) winnerSet.add(pseudo);
        }
        if (cp.completedAt && (!latestAt || cp.completedAt > latestAt)) {
          latestAt = cp.completedAt;
        }
      }
      setBingoBanner({
        winners: Array.from(winnerSet),
        labels,
        atLabel: formatLocalTimeHHmm(latestAt ?? new Date().toISOString()),
      });
      setOneCellLeftBanner(null);
      setConfettiBurstKey((k) => k + 1);
      const p = prefsRef.current;
      playBingoFanfare(p.soundEnabled && room.settings.soundEnabled);
      if (p.vibrationEnabled) {
        platform.vibrate([40, 60, 40, 60, 120]);
      }
      const shouldNotifyBingo = platform.isNative
        ? isForegroundOrRecentBackground()
        : typeof document !== 'undefined' && document.hidden;
      if (p.notificationsEnabled && shouldNotifyBingo) {
        void platform.notify(`BINGO ! ${labels.join(' · ')}`, {
          body:
            winnerSet.size > 0
              ? `Complété par ${Array.from(winnerSet).join(', ')}`
              : `Un motif vient d'être complété dans ${room.title}`,
        });
      }
    } else if (room.settings.oneCellLeftAlert !== false) {
      const newlyAlmost = roundScoring.almostCompletedPatterns.filter(
        (ap) => !seenAlmostIdsRef.current.has(ap.id)
      );
      if (newlyAlmost.length > 0) {
        const first = newlyAlmost[0];
        const cellText =
          currentRound.cells[first.missingCellIndex]?.text ?? `Case #${first.missingCellIndex + 1}`;
        const ownerPseudo = first.ownerPlayerId
          ? playersById.get(first.ownerPlayerId)?.pseudo
          : null;
        const extra =
          newlyAlmost.length > 1
            ? ` (+${newlyAlmost.length - 1} autre${newlyAlmost.length > 2 ? 's' : ''})`
            : '';
        setOneCellLeftBanner(
          `Plus qu’une case pour ${first.label}${ownerPseudo ? ` (${ownerPseudo})` : ''} : « ${cellText} »${extra}`
        );
        const p = prefsRef.current;
        playOneCellLeftSound(p.soundEnabled && room.settings.soundEnabled);
        if (p.vibrationEnabled) {
          platform.vibrate(25);
        }
      } else if (roundScoring.almostCompletedPatterns.length === 0) {
        setOneCellLeftBanner(null);
      }
    } else {
      setOneCellLeftBanner(null);
    }

    seenAlmostIdsRef.current = currentAlmostIds;
  }, [phase, room, currentRound, roundScoring, playersById, isForegroundOrRecentBackground]);

  const handleSendReaction = useCallback(
    (emoji: ReactionEmoji) => {
      if (!room || socketStatus !== 'connected' || reactionCoolingDown) return;
      setReactionCoolingDown(true);
      if (reactionCooldownTimerRef.current) clearTimeout(reactionCooldownTimerRef.current);
      reactionCooldownTimerRef.current = setTimeout(() => {
        setReactionCoolingDown(false);
      }, REACTION_COOLDOWN_MS);

      socket.emit(
        'reaction:send',
        {
          code: room.code,
          playerId: identity.playerId,
          playerSecret: identity.playerSecret,
          emoji,
        },
        (res) => {
          if (!res.ok) {
            showToast(res.error, 'error');
          }
        }
      );
    },
    [room, socketStatus, reactionCoolingDown, socket, identity.playerId, identity.playerSecret, showToast]
  );

  const isPlayerActive = useCallback(
    (player: PublicPlayer): boolean => {
      if (player.excluded) return false;
      if (player.online) return true;
      const seenMs = Date.parse(player.lastSeenAt);
      if (Number.isNaN(seenMs)) return false;
      return nowMs - seenMs < PRESENCE_ACTIVE_WINDOW_MS;
    },
    [nowMs]
  );

  const sortedActivePlayers = useMemo(() => {
    if (!roundScoring) return activePlayers;
    return [...activePlayers].sort((a, b) => {
      const sa = roundScoring.scoresByPlayer.get(a.id);
      const sb = roundScoring.scoresByPlayer.get(b.id);
      const ptsDiff = (sb?.points ?? 0) - (sa?.points ?? 0);
      if (ptsDiff !== 0) return ptsDiff;
      const cellDiff = (sb?.approvedCells ?? 0) - (sa?.approvedCells ?? 0);
      if (cellDiff !== 0) return cellDiff;
      return a.pseudo.localeCompare(b.pseudo, 'fr');
    });
  }, [activePlayers, roundScoring]);

  const pendingApprovals = useMemo(() => {
    if (!currentRound) return [];
    const list: Array<{
      cellIndex: number;
      cellText: string;
      playerId: string;
      player: PublicPlayer | null;
      at: string;
    }> = [];
    currentRound.cells.forEach((cell, cellIndex) => {
      for (const claim of cell.claims) {
        if (claim.status === 'pending') {
          list.push({
            cellIndex,
            cellText: cell.text,
            playerId: claim.playerId,
            player: playersById.get(claim.playerId) ?? null,
            at: claim.at,
          });
        }
      }
    });
    return list;
  }, [currentRound, playersById]);

  const playableCellsCount = useMemo(() => {
    if (!currentRound) return 0;
    return currentRound.cells.filter((c) => !c.isFreeCenter).length;
  }, [currentRound]);

  const totalClaimedCells = useMemo(() => {
    if (!currentRound) return 0;
    return currentRound.cells.filter(
      (c) => !c.isFreeCenter && c.claims.some((cl) => cl.status !== 'pending')
    ).length;
  }, [currentRound]);

  const emitClaimCell = useCallback(
    (cellIndex: number) => {
      if (!room || socketStatus !== 'connected') return;
      setPendingCellIndex(cellIndex);
      socket.emit(
        'cell:claim',
        {
          code: room.code,
          playerId: identity.playerId,
          playerSecret: identity.playerSecret,
          round: room.currentRound,
          cellIndex,
        },
        (res) => {
          setPendingCellIndex(null);
          if (!res.ok) {
            if (prefsRef.current.vibrationEnabled) platform.vibrate([25, 35, 25]);
            showToast(res.error, 'error');
            return;
          }
          if (prefsRef.current.vibrationEnabled) platform.vibrate(16);
          if (res.pendingApproval) {
            showToast('Validation envoyée — en attente de l’accord de l’admin');
          }
        }
      );
    },
    [room, socketStatus, socket, identity.playerId, identity.playerSecret, showToast]
  );

  const canCancelTarget = useCallback(
    (targetPlayerId: string): boolean => {
      if (!room || !self) return false;
      const policy = room.settings.cancelPolicy;
      if (policy === 'admin_only') return isAdmin && Boolean(adminKey);
      if (policy === 'everyone') return true;
      return targetPlayerId === self.id || (isAdmin && Boolean(adminKey));
    },
    [room, self, isAdmin, adminKey]
  );

  const handleCellPress = (cellIndex: number) => {
    if (socketStatus !== 'connected' || interactionsBlocked || !room || !currentRound || !self) return;
    const cell = currentRound.cells[cellIndex];
    if (!cell) return;

    // Mode édition rapide d'une case pour l'admin
    if (cellEditMode && isAdmin && adminKey) {
      setAdminError(null);
      setEditingCell({
        index: cellIndex,
        originalText: cell.text,
        hasClaims: cell.claims.length > 0,
        text: cell.text,
        emoji: cell.emoji,
      });
      return;
    }

    if (room.status !== 'active') {
      const msg =
        room.status === 'waiting'
          ? 'La partie est en attente de démarrage.'
          : room.status === 'paused'
            ? 'Partie en pause : la grille est verrouillée.'
            : 'La partie est terminée.';
      showToast(msg, 'info');
      return;
    }

    if (cell.isFreeCenter) {
      showToast('Case centrale libre pour tous les joueurs');
      return;
    }

    const ownClaim = cell.claims.find((c) => c.playerId === self.id) ?? null;

    // Mode partagé : plusieurs joueurs sur la même case
    if (room.settings.cellMode === 'shared') {
      if (!ownClaim) {
        if (room.settings.confirmBeforeClaim) {
          setConfirmClaimCellIndex(cellIndex);
        } else {
          emitClaimCell(cellIndex);
        }
        return;
      }

      // Le joueur a déjà coché cette case : si plusieurs joueurs ont coché ET que le joueur peut en annuler d'autres, ouvrir la gestion de case
      const cancellableCount = cell.claims.filter((c) => canCancelTarget(c.playerId)).length;
      if (cell.claims.length > 1 && cancellableCount > 1) {
        setSharedCellManageIndex(cellIndex);
        return;
      }
      if (!canCancelTarget(self.id)) {
        showToast('Seul l’administrateur peut annuler une validation dans cette salle.', 'error');
        return;
      }
      setUnclaimTarget({
        cellIndex,
        targetPlayerId: self.id,
        targetPseudo: self.pseudo,
      });
      return;
    }

    // Mode exclusif : 1 case = 1 joueur
    const firstClaim = cell.claims[0] ?? null;
    if (firstClaim) {
      const owner = playersById.get(firstClaim.playerId);
      const ownerPseudo = owner?.pseudo ?? 'un autre joueur';
      if (canCancelTarget(firstClaim.playerId)) {
        setUnclaimTarget({
          cellIndex,
          targetPlayerId: firstClaim.playerId,
          targetPseudo: ownerPseudo,
        });
      } else if (firstClaim.playerId === self.id) {
        showToast('Seul l’administrateur peut annuler une validation dans cette salle.', 'error');
      } else if (firstClaim.status === 'pending') {
        showToast(`Case en attente d’accord administrateur (${ownerPseudo})`, 'info');
      } else {
        showToast(`Case déjà cochée par ${ownerPseudo}`, 'info');
      }
      return;
    }

    if (room.settings.confirmBeforeClaim) {
      setConfirmClaimCellIndex(cellIndex);
    } else {
      emitClaimCell(cellIndex);
    }
  };

  const confirmUnclaimCell = () => {
    if (!unclaimTarget || !room || socketStatus !== 'connected') {
      setUnclaimTarget(null);
      return;
    }
    const { cellIndex, targetPlayerId } = unclaimTarget;
    setUnclaimTarget(null);
    setPendingCellIndex(cellIndex);

    socket.emit(
      'cell:unclaim',
      {
        code: room.code,
        playerId: identity.playerId,
        playerSecret: identity.playerSecret,
        round: room.currentRound,
        cellIndex,
        targetPlayerId,
        adminKey: isAdmin && adminKey ? adminKey : undefined,
      },
      (res) => {
        setPendingCellIndex(null);
        if (!res.ok) {
          showToast(res.error, 'error');
          return;
        }
        if (prefsRef.current.vibrationEnabled) platform.vibrate(12);
        showToast('Validation annulée');
      }
    );
  };

  const handleGridKeyboardNavigate = useCallback((nextIndex: number) => {
    const container = gridContainerRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLButtonElement>(`[data-cell-index="${nextIndex}"]`);
    target?.focus();
  }, []);

  const handleConfirmLeaveAndErase = () => {
    setLeaveAndEraseOpen(false);
    if (room && socketStatus === 'connected') {
      socket.emit('room:leave', { code: room.code }, () => {});
    }
    clearAllDeviceData();
    resetPreferences();
    navigate('/', { replace: true });
  };

  // -------------------------------------------------------------------------
  // Rendu : Erreur / Chargement / Onboarding
  // -------------------------------------------------------------------------

  if (phase === 'error') {
    return (
      <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 space-y-4">
          <h1 className="text-xl font-bold text-slate-900">Salle indisponible</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            {fatalError ?? 'Impossible d’accéder à cette salle.'}
          </p>
          <Link
            to="/"
            className="min-h-[46px] px-4 rounded-xl bg-slate-900 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-slate-800 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Retour à l’accueil
          </Link>
        </div>
      </div>
    );
  }

  if (phase === 'loading') {
    return (
      <div className="min-h-screen bg-[#F6F7F9] flex flex-col items-center justify-center p-6 text-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-[#1D4ED8] border-t-transparent animate-spin" />
        <p className="text-sm font-medium text-slate-700">
          {connectionError ? connectionError : `Connexion à la salle ${roomCode}…`}
        </p>
      </div>
    );
  }

  if (phase === 'onboarding' && room) {
    const activeCount = room.players.filter((p) => !p.excluded).length;
    const isFull = room.settings.maxPlayers !== null && activeCount >= room.settings.maxPlayers;

    return (
      <div className="min-h-screen bg-[#F6F7F9] flex flex-col">
        <header className="h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between">
          <Link
            to="/"
            className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" />
            Accueil
          </Link>
          <span className="font-mono text-sm font-semibold tracking-wider text-slate-600">
            {room.code}
          </span>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 p-5 sm:p-7 space-y-5">
            <div>
              <p className="text-xs font-medium text-slate-500">
                Salle <span className="font-mono text-slate-700">{room.code}</span>
                <span aria-hidden="true" className="mx-1.5">
                  ·
                </span>
                Grille {room.size}×{room.size}
                <span aria-hidden="true" className="mx-1.5">
                  ·
                </span>
                {activeCount}
                {room.settings.maxPlayers !== null ? `/${room.settings.maxPlayers}` : ''}{' '}
                {activeCount > 1 ? 'joueurs' : 'joueur'}
              </p>
              <h1 className="mt-1 text-2xl font-bold text-slate-900">{room.title}</h1>
              {room.description && (
                <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">{room.description}</p>
              )}
              {isFull ? (
                <p className="mt-3 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm font-medium text-red-700">
                  Cette salle a atteint sa capacité maximale ({activeCount}/{room.settings.maxPlayers}{' '}
                  joueurs).
                </p>
              ) : (
                <p className="mt-1.5 text-sm text-slate-600">
                  Choisissez votre pseudo et votre couleur avant d’entrer sur la grille.
                </p>
              )}
            </div>

            {!isFull && (
              <IdentityForm
                initialPseudo={identity.lastPseudo ?? ''}
                initialColor={identity.lastColor}
                submitLabel="Entrer dans la salle"
                busy={formBusy}
                error={formError}
                requirePassword={room.hasPassword && !isAdmin}
                takenPseudos={room.players.filter((p) => !p.excluded).map((p) => p.pseudo)}
                onSubmit={handleOnboardingSubmit}
              />
            )}
          </div>
        </main>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Rendu : Salle active
  // -------------------------------------------------------------------------

  if (!room || !currentRound || !self) {
    return null;
  }

  const isOnline = socketStatus === 'connected' && !interactionsBlocked;
  const allEventsNewestFirst = [...room.events].reverse();
  const recentEvents = allEventsNewestFirst.slice(0, 14);
  const textScale = getTextSizeMultiplier(preferences.textSize);
  const unclaimCellText = unclaimTarget
    ? currentRound.cells[unclaimTarget.cellIndex]?.text ?? ''
    : '';
  const confirmClaimCellText =
    confirmClaimCellIndex !== null ? currentRound.cells[confirmClaimCellIndex]?.text ?? '' : '';
  const sharedManageCell =
    sharedCellManageIndex !== null ? currentRound.cells[sharedCellManageIndex] ?? null : null;

  const timerElapsedMs = computeTimerElapsedMs(room.timer, nowMs);
  const timerRemainingMs =
    room.timer.durationSeconds !== null
      ? Math.max(0, room.timer.durationSeconds * 1000 - timerElapsedMs)
      : null;
  const roundStartedAt = currentRound.startedAt ?? room.timer.startedAt ?? room.createdAt;
  const isGridLocked = room.status !== 'active' && !cellEditMode;
  const activeOnlineCount = activePlayers.filter((p) => isPlayerActive(p)).length;

  const renderEventLabel = (ev: PublicRoomState['events'][number]): string => {
    const actor = ev.playerId ? playersById.get(ev.playerId) : null;
    const roundObj = room.rounds.find((r) => r.round === ev.round);
    const cellText =
      ev.cellIndex !== null && roundObj?.cells[ev.cellIndex]
        ? roundObj.cells[ev.cellIndex].text
        : null;

    if (ev.type === 'player_joined') {
      return `${actor?.pseudo ?? 'Un joueur'} a rejoint la salle`;
    }
    if (ev.type === 'player_updated') {
      return `${actor?.pseudo ?? 'Un joueur'} a modifié son profil`;
    }
    if (ev.type === 'player_renamed') {
      return `L’admin a renommé un joueur en ${actor?.pseudo ?? 'inconnu'}`;
    }
    if (ev.type === 'player_kicked') {
      return `${actor?.pseudo ?? 'Un joueur'} a été exclu`;
    }
    if (ev.type === 'cell_claimed') {
      return `${actor?.pseudo ?? 'Un joueur'} a coché « ${cellText ?? `#${(ev.cellIndex ?? 0) + 1}`} »`;
    }
    if (ev.type === 'cell_claim_pending') {
      return `${actor?.pseudo ?? 'Un joueur'} demande la validation de « ${cellText ?? `#${(ev.cellIndex ?? 0) + 1}`} »`;
    }
    if (ev.type === 'cell_claim_approved') {
      return `L’admin a validé « ${cellText ?? `#${(ev.cellIndex ?? 0) + 1}`} » pour ${actor?.pseudo ?? 'un joueur'}`;
    }
    if (ev.type === 'cell_claim_rejected') {
      return `L’admin a refusé « ${cellText ?? `#${(ev.cellIndex ?? 0) + 1}`} » pour ${actor?.pseudo ?? 'un joueur'}`;
    }
    if (ev.type === 'cell_unclaimed') {
      return `${actor?.pseudo ?? 'Un joueur'} a annulé « ${cellText ?? `#${(ev.cellIndex ?? 0) + 1}`} »`;
    }
    if (ev.type === 'cell_edited') {
      return `Case #${(ev.cellIndex ?? 0) + 1} modifiée par l’admin`;
    }
    if (ev.type === 'round_started') {
      return `Nouvelle manche démarrée (Manche ${ev.round})`;
    }
    if (ev.type === 'room_status_changed') {
      return 'État de la partie ou chronomètre mis à jour';
    }
    if (ev.type === 'rules_updated') {
      return 'Règles de la partie mises à jour par l’admin';
    }
    if (ev.type === 'room_updated') {
      return 'Paramètres de la salle mis à jour';
    }
    return 'Salle créée';
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900">
      {/* Header compact <= 56px avec zone sûre haute */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 safe-top">
        <div className="max-w-6xl mx-auto h-14 px-2.5 sm:px-6 flex items-center justify-between gap-1.5 sm:gap-4">
          <div className="flex items-center gap-2 min-w-0">
            <Link
              to="/"
              aria-label="Retour à l'accueil"
              className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate leading-tight">
                {room.title}
              </h1>
              <div className="flex items-center gap-2 text-[11px] text-slate-500 leading-tight">
                <span className="font-mono font-semibold text-slate-700">{room.code}</span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`w-2 h-2 rounded-full ${
                      socketStatus === 'connected'
                        ? 'bg-emerald-500'
                        : socketStatus === 'reconnecting'
                          ? 'bg-amber-500'
                          : 'bg-red-500'
                    }`}
                  />
                  <span>
                    {socketStatus === 'connected'
                      ? 'Connecté'
                      : socketStatus === 'reconnecting'
                        ? 'Reconnexion…'
                        : 'Hors ligne'}
                  </span>
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setResultsOpen(true)}
              aria-label="Voir les résultats, la relecture et les exports"
              className="min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <BarChart3 className="w-4 h-4 text-[#1D4ED8]" />
              <span className="hidden sm:inline">Résultats</span>
            </button>

            {isAdmin && adminKey && (
              <button
                type="button"
                onClick={() => {
                  setAdminError(null);
                  setAdminOpen(true);
                }}
                aria-label="Ouvrir les outils d'administration"
                className="min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-slate-200 bg-slate-900 text-white text-xs sm:text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span className="hidden sm:inline">Admin</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShareOpen(true)}
              aria-label="Partager le lien et le QR code de la salle"
              className="min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Share2 className="w-4 h-4" />
              <span className="hidden sm:inline">Partager</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setEditProfileOpen(true);
              }}
              aria-label="Modifier mon pseudo et ma couleur"
              className="min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors inline-flex items-center gap-2 max-w-[125px] sm:max-w-[170px]"
            >
              <span
                aria-hidden="true"
                className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/15"
                style={{ backgroundColor: self.color }}
              />
              <span className="truncate">{self.pseudo}</span>
              <UserPen className="w-3.5 h-3.5 text-slate-400 shrink-0 hidden sm:block" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-2 sm:px-6 pt-3 sm:pt-6 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] space-y-4">
        {!isOnline && (
          <div
            role="status"
            className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-xs sm:text-sm font-medium text-amber-900"
          >
            {connectionError
              ? connectionError
              : interactionsBlocked && socketStatus === 'connected'
                ? 'Resynchronisation de la salle en cours… Les clics sur la grille sont temporairement désactivés.'
                : 'Reconnexion en cours… Les clics sur la grille sont temporairement désactivés.'}
          </div>
        )}

        {/* Bandeau d'état de partie (attente, pause, terminée) */}
        {room.status !== 'active' && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
              room.status === 'paused'
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : room.status === 'finished'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                  : 'bg-slate-100 border-slate-300 text-slate-900'
            }`}
          >
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              {room.status === 'waiting' && <Clock className="w-4 h-4 shrink-0" />}
              {room.status === 'paused' && <Pause className="w-4 h-4 shrink-0" />}
              {room.status === 'finished' && <Flag className="w-4 h-4 shrink-0" />}
              <span>
                {room.status === 'waiting'
                  ? 'Partie en attente — la grille s’ouvrira au démarrage.'
                  : room.status === 'paused'
                    ? 'Partie en pause — la grille est temporairement verrouillée.'
                    : 'Partie terminée — bravo aux participants !'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {room.status === 'finished' && (
                <button
                  type="button"
                  onClick={() => setResultsOpen(true)}
                  className="min-h-[38px] px-3.5 rounded-lg border border-emerald-300 bg-white text-emerald-900 text-xs font-semibold hover:bg-emerald-100/60 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  Résultats & exports
                </button>
              )}

              {isAdmin && adminKey && (
                <>
                  {room.status !== 'finished' ? (
                    <button
                      type="button"
                      disabled={adminBusy}
                      onClick={() => handleAdminUpdateStatus({ status: 'active' })}
                      className="min-h-[38px] px-3.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {room.status === 'waiting' ? 'Démarrer la partie' : 'Reprendre'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={adminBusy}
                      onClick={() => handleAdminStartNewRound(false)}
                      className="min-h-[38px] px-3.5 rounded-lg bg-[#1D4ED8] text-white text-xs font-semibold hover:bg-[#1E40AF] whitespace-nowrap"
                    >
                      Nouvelle manche
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* Bannière BINGO ! (nouveau motif complété en direct) */}
        {bingoBanner && (
          <div
            role="status"
            aria-live="assertive"
            className="rounded-2xl bg-amber-400 text-amber-950 border border-amber-500/50 shadow-sm px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Trophy className="w-5 h-5 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm sm:text-base font-extrabold leading-tight">
                  BINGO ! {bingoBanner.labels.join(' · ')}
                </p>
                <p className="text-xs sm:text-sm font-medium text-amber-950/90">
                  {bingoBanner.winners.length > 0
                    ? `Complété par ${bingoBanner.winners.join(', ')} à ${bingoBanner.atLabel}`
                    : `Complété à ${bingoBanner.atLabel}`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setResultsOpen(true)}
                className="min-h-[36px] px-3 rounded-lg bg-amber-950 text-amber-50 text-xs font-semibold hover:bg-amber-900 whitespace-nowrap"
              >
                Voir résultats
              </button>
              <button
                type="button"
                onClick={() => setBingoBanner(null)}
                aria-label="Fermer la bannière Bingo"
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-amber-500/40 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Alerte « plus qu'une case » (si activée par l'admin) */}
        {oneCellLeftBanner && room.settings.oneCellLeftAlert !== false && !bingoBanner && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl bg-blue-50 border border-blue-200 px-4 py-2.5 flex items-center justify-between gap-3 text-xs sm:text-sm text-blue-950"
          >
            <span className="font-semibold flex items-center gap-2 min-w-0">
              <BellRing className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <span className="truncate">{oneCellLeftBanner}</span>
            </span>
            <button
              type="button"
              onClick={() => setOneCellLeftBanner(null)}
              aria-label="Fermer l'alerte plus qu'une case"
              className="min-h-[32px] min-w-[32px] rounded-lg text-blue-700 hover:bg-blue-100 flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* File d'approbation admin (si accord de l'admin activé et demandes en attente) */}
        {isAdmin && adminKey && pendingApprovals.length > 0 && (
          <section
            aria-label="Validations en attente d'accord"
            className="rounded-2xl bg-blue-50/70 border border-blue-200 p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
                Validations en attente d’accord ({pendingApprovals.length})
              </h2>
            </div>
            <ul className="space-y-2">
              {pendingApprovals.map((item) => (
                <li
                  key={`${item.cellIndex}-${item.playerId}`}
                  className="rounded-xl bg-white border border-blue-200/80 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                      style={{ backgroundColor: item.player?.color ?? '#64748B' }}
                    />
                    <span className="text-xs sm:text-sm text-slate-800 truncate">
                      <strong>{item.player?.pseudo ?? 'Un joueur'}</strong> demande «{' '}
                      {item.cellText} »
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                      {formatLocalTimeHHmm(item.at)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={adminBusy}
                      onClick={() =>
                        handleAdminReviewClaim(item.cellIndex, item.playerId, 'approve')
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Accepter
                    </button>
                    <button
                      type="button"
                      disabled={adminBusy}
                      onClick={() =>
                        handleAdminReviewClaim(item.cellIndex, item.playerId, 'reject')
                      }
                      className="min-h-[36px] px-3 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100 inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" />
                      Refuser
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Onglet principal : Grille (+ panneau latéral sur desktop lg+) */}
        {activeTab === 'grid' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
            {/* Grille */}
            <section
              className="lg:col-span-8 space-y-2.5"
              aria-label={`Grille de bingo ${room.size} par ${room.size}`}
            >
              {room.description && (
                <p className="text-sm text-slate-600 leading-relaxed px-0.5">{room.description}</p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs text-slate-600">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>
                    Manche{' '}
                    <strong className="font-mono tabular-nums text-slate-900">
                      {room.currentRound}
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Grille {room.size}×{room.size}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    <strong className="font-mono tabular-nums text-slate-900">
                      {totalClaimedCells}/{playableCellsCount}
                    </strong>{' '}
                    cases validées
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {room.settings.cellMode === 'shared' ? 'Mode partagé' : 'Mode exclusif'}
                  </span>
                  {room.timer.enabled && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums font-bold text-slate-900">
                        <Timer className="w-3.5 h-3.5 text-[#1D4ED8]" />
                        {timerRemainingMs !== null
                          ? `${formatDurationMmSs(timerRemainingMs)} rest.`
                          : formatDurationMmSs(timerElapsedMs)}
                      </span>
                    </>
                  )}
                </div>

                {isAdmin && adminKey && (
                  <div className="flex items-center gap-1.5">
                    {room.status === 'active' && (
                      <button
                        type="button"
                        disabled={adminBusy}
                        onClick={() => handleAdminUpdateStatus({ status: 'paused' })}
                        className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Pause className="w-3.5 h-3.5" />
                        Pause
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setCellEditMode((v) => !v)}
                      className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                        cellEditMode
                          ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      {cellEditMode ? 'Quitter l’édition' : 'Éditer une case'}
                    </button>
                  </div>
                )}
              </div>

              {/* Motifs gagnants complétés */}
              {roundScoring && roundScoring.completedPatterns.length > 0 && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-amber-950">
                  <span className="font-bold inline-flex items-center gap-1.5">
                    <Trophy className="w-3.5 h-3.5 text-amber-600" />
                    {roundScoring.completedPatterns.length > 1
                      ? `${roundScoring.completedPatterns.length} motifs complétés :`
                      : 'Motif complété :'}
                  </span>
                  <span className="font-medium">
                    {roundScoring.completedPatterns
                      .map((cp) => {
                        const who = cp.completedByPlayerId
                          ? playersById.get(cp.completedByPlayerId)?.pseudo
                          : null;
                        return who ? `${cp.label} (${who})` : cp.label;
                      })
                      .join(' · ')}
                  </span>
                </div>
              )}

              {cellEditMode && (
                <p className="text-xs font-medium text-[#1D4ED8] px-0.5">
                  Touchez n’importe quelle case de la grille pour modifier son texte ou son emoji.
                </p>
              )}

              <div className="relative">
                <div
                  ref={gridContainerRef}
                  role="grid"
                  aria-label={`Grille de bingo ${room.size} sur ${room.size}`}
                  className={`grid ${GRID_COLS_CLASS[room.size]} ${
                    room.size === 6 ? 'gap-1 sm:gap-2' : 'gap-1.5 sm:gap-2.5'
                  }`}
                >
                  {currentRound.cells.map((cell, index) => (
                    <BingoCell
                      key={`${room.currentRound}-${index}`}
                      index={index}
                      gridSize={room.size}
                      cell={cell}
                      playersById={playersById}
                      selfPlayerId={self.id}
                      cellMode={room.settings.cellMode}
                      timeDisplayMode={room.settings.timeDisplayMode}
                      roundStartedAt={roundStartedAt}
                      nowMs={nowMs}
                      isWinningCell={Boolean(roundScoring?.winningCellIndices.has(index))}
                      isAlmostWinning={Boolean(
                        room.settings.oneCellLeftAlert !== false &&
                          roundScoring?.almostWinningCellIndices.has(index)
                      )}
                      isHighlighted={highlightedCells.has(index)}
                      colorblindMode={preferences.colorblindMode}
                      showPseudo={preferences.showCellPseudo}
                      showTime={preferences.showCellTime}
                      textScale={textScale}
                      disabled={!isOnline || isGridLocked}
                      pending={pendingCellIndex === index}
                      editMode={cellEditMode}
                      onPress={handleCellPress}
                      onLongPress={(idx) => setDetailCellIndex(idx)}
                      onKeyboardNavigate={handleGridKeyboardNavigate}
                    />
                  ))}
                </div>
                <FloatingReactionsOverlay reactions={floatingReactions} />
              </div>

              {/* Barre de réactions emoji éphémères (1/s max) */}
              <ReactionBar
                disabled={!isOnline}
                coolingDown={reactionCoolingDown}
                onSend={handleSendReaction}
              />

              <p className="text-[11px] text-slate-500 px-0.5">
                Astuce : appui long (ou clic droit / touche i) sur une case pour son détail et son
                historique complet. Flèches du clavier pour parcourir la grille.
              </p>
            </section>

            {/* Panneau latéral visible sur desktop (lg+) quand l'onglet Grille est actif */}
            <aside className="hidden lg:block lg:col-span-4 space-y-4">
              <section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-slate-500" />
                    <h2 className="text-sm font-bold text-slate-900">Classement & joueurs</h2>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {activeOnlineCount}/{activePlayers.length}
                    {room.settings.maxPlayers !== null ? ` (max ${room.settings.maxPlayers})` : ''}{' '}
                    actifs
                  </span>
                </div>

                <p className="mt-2 text-[11px] text-slate-500">
                  {room.settings.victoryMode === 'collective'
                    ? 'Victoire collective'
                    : 'Victoire individuelle'}{' '}
                  · {room.settings.pointsPerCell} pt/case · +{room.settings.pointsPerPattern}{' '}
                  pts/motif
                </p>

                <ul className="mt-1 divide-y divide-slate-100">
                  {sortedActivePlayers.map((player, rankIdx) => {
                    const summary = roundScoring?.scoresByPlayer.get(player.id);
                    const points = summary?.points ?? 0;
                    const approvedCells = summary?.approvedCells ?? 0;
                    const completedCount = summary?.completedPatterns ?? 0;
                    const progressPct = Math.round((summary?.bestPatternProgress ?? 0) * 100);
                    const isMe = player.id === self.id;
                    const activeNow = isPlayerActive(player);
                    return (
                      <li key={player.id} className="py-2.5 space-y-1 text-sm">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-5 text-[11px] font-mono tabular-nums font-bold text-slate-400 shrink-0">
                              #{rankIdx + 1}
                            </span>
                            <span
                              aria-hidden="true"
                              className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/10"
                              style={{ backgroundColor: player.color }}
                            />
                            <span className="font-medium text-slate-900 truncate">
                              {player.pseudo}
                              {isMe ? ' (vous)' : ''}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-xs text-slate-500 shrink-0">
                            <span className="font-mono tabular-nums font-bold text-slate-900">
                              {points} {points > 1 ? 'pts' : 'pt'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {approvedCells} {approvedCells > 1 ? 'cases' : 'case'}
                            </span>
                            {completedCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums font-semibold text-amber-700">
                                  {completedCount} 🏆
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pl-7 text-[11px] text-slate-500">
                          <span
                            className={`inline-flex items-center gap-1.5 ${
                              activeNow ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`w-1.5 h-1.5 rounded-full ${
                                activeNow ? 'bg-emerald-500' : 'bg-slate-300'
                              }`}
                            />
                            {activeNow ? 'Actif' : 'Inactif'}
                          </span>
                          {room.settings.victoryMode === 'individual' && (
                            <span className="font-mono tabular-nums text-slate-600">
                              Meilleur motif : {progressPct}%
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>

              <section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5">
                <h2 className="text-sm font-bold text-slate-900 pb-3 border-b border-slate-100">
                  Activité récente
                </h2>
                {recentEvents.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">Aucune action pour le moment.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {recentEvents.map((ev) => (
                      <li
                        key={ev.id}
                        className="flex items-baseline justify-between gap-3 text-xs text-slate-600"
                      >
                        <span className="leading-snug">{renderEventLabel(ev)}</span>
                        <span className="font-mono tabular-nums text-slate-400 shrink-0">
                          {formatLocalTimeHHmm(ev.at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </aside>
          </div>
        )}

        {/* Onglet Joueurs (plein écran mobile & desktop) */}
        {activeTab === 'players' && (
          <section
            aria-label="Classement et joueurs"
            className="max-w-2xl mx-auto rounded-2xl bg-white border border-slate-200 p-4 sm:p-6 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-[#1D4ED8]" />
                <h2 className="text-base font-bold text-slate-900">Classement & joueurs</h2>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {activeOnlineCount}/{activePlayers.length}
                {room.settings.maxPlayers !== null ? ` (max ${room.settings.maxPlayers})` : ''}{' '}
                actifs
              </span>
            </div>

            <p className="text-xs text-slate-500">
              {room.settings.victoryMode === 'collective'
                ? 'Victoire collective'
                : 'Victoire individuelle'}{' '}
              · {room.settings.pointsPerCell} pt/case · +{room.settings.pointsPerPattern} pts/motif
              · Actif si vu depuis moins de 2 min.
            </p>

            <ul className="divide-y divide-slate-100">
              {sortedActivePlayers.map((player, rankIdx) => {
                const summary = roundScoring?.scoresByPlayer.get(player.id);
                const points = summary?.points ?? 0;
                const approvedCells = summary?.approvedCells ?? 0;
                const completedCount = summary?.completedPatterns ?? 0;
                const progressPct = Math.round((summary?.bestPatternProgress ?? 0) * 100);
                const isMe = player.id === self.id;
                const activeNow = isPlayerActive(player);
                return (
                  <li key={player.id} className="py-3 space-y-1 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-6 text-xs font-mono tabular-nums font-bold text-slate-400 shrink-0">
                          #{rankIdx + 1}
                        </span>
                        <span
                          aria-hidden="true"
                          className="w-4 h-4 rounded-full shrink-0 border border-black/15"
                          style={{ backgroundColor: player.color }}
                        />
                        <span className="font-semibold text-slate-900 truncate">
                          {player.pseudo}
                          {isMe ? ' (vous)' : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-500 shrink-0">
                        <span className="font-mono tabular-nums font-bold text-slate-900">
                          {points} {points > 1 ? 'pts' : 'pt'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {approvedCells} {approvedCells > 1 ? 'cases' : 'case'}
                        </span>
                        {completedCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums font-semibold text-amber-700">
                              {completedCount} 🏆
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 pl-8 text-xs text-slate-500">
                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          activeNow ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`w-2 h-2 rounded-full ${
                            activeNow ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                        {activeNow ? 'Actif' : 'Inactif'}
                      </span>
                      {room.settings.victoryMode === 'individual' && (
                        <span className="font-mono tabular-nums text-slate-600">
                          Meilleur motif : {progressPct}%
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Onglet Historique (fil complet + raccourci résultats/exports) */}
        {activeTab === 'history' && (
          <section
            aria-label="Historique de la partie"
            className="max-w-2xl mx-auto rounded-2xl bg-white border border-slate-200 p-4 sm:p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <History className="w-5 h-5 text-[#1D4ED8]" />
                <h2 className="text-base font-bold text-slate-900">
                  Historique ({allEventsNewestFirst.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setResultsOpen(true)}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#1D4ED8] text-white text-xs font-semibold hover:bg-[#1E40AF] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <BarChart3 className="w-4 h-4" />
                Résultats, relecture & exports
              </button>
            </div>

            {allEventsNewestFirst.length === 0 ? (
              <p className="text-sm text-slate-500">Aucune action enregistrée pour le moment.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {allEventsNewestFirst.map((ev) => (
                  <li
                    key={ev.id}
                    className="py-2.5 flex items-baseline justify-between gap-3 text-xs sm:text-sm text-slate-700"
                  >
                    <span className="leading-snug">
                      <span className="font-mono text-[11px] text-slate-400 mr-1.5">
                        M{ev.round}
                      </span>
                      {renderEventLabel(ev)}
                    </span>
                    <span className="font-mono tabular-nums text-xs text-slate-400 shrink-0">
                      {formatLocalTimeHHmm(ev.at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* Onglet Réglages (préférences locales par appareil + quitter & effacer) */}
        {activeTab === 'settings' && (
          <div className="max-w-2xl mx-auto">
            <DeviceSettingsPanel
              roomCode={room.code}
              onRequestLeaveAndErase={() => setLeaveAndEraseOpen(true)}
              onRequestNotificationPermission={() => {
                void platform.requestNotificationPermission();
              }}
            />
          </div>
        )}
      </main>

      {/* Navigation basse fixe avec zones sûres (Grille / Joueurs / Historique / Réglages) */}
      <nav
        aria-label="Navigation principale de la salle"
        className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 safe-bottom"
      >
        <div className="max-w-3xl mx-auto grid grid-cols-4 px-1">
          {(
            [
              { id: 'grid', label: 'Grille', icon: Grid3X3 },
              { id: 'players', label: `Joueurs (${activeOnlineCount})`, shortLabel: 'Joueurs', icon: Users },
              { id: 'history', label: 'Historique', icon: History },
              { id: 'settings', label: 'Réglages', icon: Settings },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[56px] py-1.5 px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#1D4ED8] ${
                  active
                    ? 'text-[#1D4ED8]'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span className="truncate max-w-full">
                  {'shortLabel' in item ? item.shortLabel : item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Toast non bloquant (au-dessus de la barre basse) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md pointer-events-none"
        >
          <div
            className={`rounded-xl px-4 py-3 text-sm font-semibold shadow-lg text-center ${
              toast.tone === 'error' ? 'bg-red-700 text-white' : 'bg-slate-900 text-white'
            }`}
          >
            {toast.text}
          </div>
        </div>
      )}

      {/* Confirmation quitter la salle et effacer les données locales de cet appareil */}
      <ConfirmModal
        open={leaveAndEraseOpen}
        title="Quitter et effacer cet appareil ?"
        description="Vous quitterez cette salle et votre identifiant local, pseudo, couleur et préférences seront supprimés de cet appareil."
        confirmLabel="Quitter et effacer"
        cancelLabel="Annuler"
        destructive
        onCancel={() => setLeaveAndEraseOpen(false)}
        onConfirm={handleConfirmLeaveAndErase}
      />

      {/* Confettis de célébration Bingo */}
      <ConfettiOverlay burstKey={confettiBurstKey} />

      {/* Modale détail & historique complet d'une case (appui long / clic droit) */}
      <CellDetailModal
        open={detailCellIndex !== null}
        room={room}
        round={currentRound}
        cellIndex={detailCellIndex}
        playersById={playersById}
        isWinningCell={Boolean(
          detailCellIndex !== null && roundScoring?.winningCellIndices.has(detailCellIndex)
        )}
        isAlmostWinning={Boolean(
          detailCellIndex !== null &&
            room.settings.oneCellLeftAlert !== false &&
            roundScoring?.almostWinningCellIndices.has(detailCellIndex)
        )}
        canCancelTarget={canCancelTarget}
        onCancelClaim={(idx, targetPlayerId, targetPseudo) =>
          setUnclaimTarget({ cellIndex: idx, targetPlayerId, targetPseudo })
        }
        onClose={() => setDetailCellIndex(null)}
      />

      {/* Modale résultats, statistiques, relecture animée et exports PNG / CSV */}
      <ResultsModal
        open={resultsOpen}
        room={room}
        playersById={playersById}
        onClose={() => setResultsOpen(false)}
        onFeedback={(msg, tone) => showToast(msg, tone)}
      />

      {/* Modale de partage : QR code, code 6 caractères, copier lien, partage natif */}
      <ShareModal
        open={shareOpen}
        code={room.code}
        title={room.title}
        hasPassword={room.hasPassword}
        adminKey={isAdmin ? urlAdminKey : null}
        rejoinedAsCreator={isAdmin && !urlAdminKey}
        onClose={() => setShareOpen(false)}
        onFeedback={(msg) => showToast(msg)}
      />

      {/* Panneau d'administration */}
      {isAdmin && adminKey && (
        <AdminDrawer
          open={adminOpen}
          room={room}
          adminKey={adminKey}
          selfPlayerId={self.id}
          busy={adminBusy}
          error={adminError}
          onClose={() => setAdminOpen(false)}
          onSaveGrid={handleAdminSaveGrid}
          onShuffleNewRound={handleAdminShuffleNewRound}
          onStartNewRound={handleAdminStartNewRound}
          onDuplicateRoom={handleAdminDuplicate}
          onUpdateAccess={handleAdminUpdateAccess}
          onUpdateRules={handleAdminUpdateRules}
          onUpdateStatus={handleAdminUpdateStatus}
          onRenamePlayer={handleAdminRenamePlayer}
          onKickPlayer={handleAdminKickPlayer}
        />
      )}

      {/* Confirmation avant validation (si confirmBeforeClaim activé) */}
      <ConfirmModal
        open={confirmClaimCellIndex !== null}
        title="Valider cette case ?"
        description={
          room.settings.requireAdminApproval
            ? `Votre demande pour « ${confirmClaimCellText} » sera envoyée à l’administrateur pour accord.`
            : `Confirmez-vous la validation de la case « ${confirmClaimCellText} » ?`
        }
        confirmLabel="Valider"
        cancelLabel="Annuler"
        onCancel={() => setConfirmClaimCellIndex(null)}
        onConfirm={() => {
          if (confirmClaimCellIndex !== null) {
            const idx = confirmClaimCellIndex;
            setConfirmClaimCellIndex(null);
            emitClaimCell(idx);
          }
        }}
      />

      {/* Confirmation annulation d'une validation */}
      <ConfirmModal
        open={unclaimTarget !== null}
        title="Annuler cette validation ?"
        description={
          unclaimTarget && unclaimTarget.targetPlayerId !== self.id
            ? `La validation de ${unclaimTarget.targetPseudo} sur « ${unclaimCellText} » sera retirée et les scores seront recalculés.`
            : `Votre validation sur « ${unclaimCellText} » sera retirée et les scores seront recalculés.`
        }
        confirmLabel="Annuler la validation"
        cancelLabel="Conserver"
        destructive
        onCancel={() => setUnclaimTarget(null)}
        onConfirm={confirmUnclaimCell}
      />

      {/* Gestion multi-validations d'une case partagée (admin / tout le monde) */}
      {sharedCellManageIndex !== null && sharedManageCell && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shared-cell-manage-title"
          onClick={() => setSharedCellManageIndex(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="shared-cell-manage-title" className="text-base font-bold text-slate-900">
                Validations : « {sharedManageCell.text} »
              </h2>
              <button
                type="button"
                onClick={() => setSharedCellManageIndex(null)}
                aria-label="Fermer"
                className="min-h-[40px] min-w-[40px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {sharedManageCell.claims.map((claim) => {
                const player = playersById.get(claim.playerId);
                const allowed = canCancelTarget(claim.playerId);
                return (
                  <li
                    key={claim.playerId}
                    className="px-3 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                        style={{ backgroundColor: player?.color ?? '#64748B' }}
                      />
                      <span className="text-sm font-medium text-slate-900 truncate">
                        {player?.pseudo ?? 'Joueur'}
                        {claim.status === 'pending' ? ' (en attente)' : ''}
                      </span>
                      <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0">
                        {formatClaimTime(
                          claim.at,
                          room.settings.timeDisplayMode,
                          roundStartedAt,
                          nowMs
                        )}
                      </span>
                    </div>
                    {allowed && (
                      <button
                        type="button"
                        onClick={() => {
                          const idx = sharedCellManageIndex;
                          setSharedCellManageIndex(null);
                          setUnclaimTarget({
                            cellIndex: idx,
                            targetPlayerId: claim.playerId,
                            targetPseudo: player?.pseudo ?? 'Joueur',
                          });
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100 whitespace-nowrap"
                      >
                        Annuler
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}

      {/* Édition rapide d'une seule case (admin) */}
      {editingCell && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-cell-title"
          onClick={() => {
            if (!adminBusy) setEditingCell(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="edit-cell-title" className="text-lg font-bold text-slate-900">
                Modifier la case #{editingCell.index + 1}
              </h2>
              <button
                type="button"
                onClick={() => setEditingCell(null)}
                aria-label="Fermer"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editingCell.hasClaims && (
              <p className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-medium text-amber-900">
                Cette case est déjà validée. Modifier son texte demandera confirmation et effacera
                sa validation.
              </p>
            )}

            <form onSubmit={handleSingleCellFormSubmit} className="space-y-4">
              <div>
                <label htmlFor="single-cell-emoji" className="block text-xs font-semibold text-slate-700">
                  Emoji
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    id="single-cell-emoji"
                    type="text"
                    value={editingCell.emoji}
                    onChange={(e) =>
                      setEditingCell((prev) =>
                        prev ? { ...prev, emoji: e.target.value.slice(0, CELL_EMOJI_MAX_LENGTH) } : null
                      )
                    }
                    placeholder="Aucun"
                    className="w-24 min-h-[42px] px-3 rounded-xl border border-slate-300 text-base text-center"
                  />
                  <div className="flex flex-wrap gap-1 flex-1">
                    {QUICK_EMOJIS.slice(0, 8).map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() =>
                          setEditingCell((prev) => (prev ? { ...prev, emoji: em } : null))
                        }
                        className="w-8 h-8 rounded-lg hover:bg-slate-100 text-base flex items-center justify-center"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="single-cell-text" className="block text-xs font-semibold text-slate-700">
                  Texte de la case
                </label>
                <input
                  id="single-cell-text"
                  type="text"
                  value={editingCell.text}
                  onChange={(e) =>
                    setEditingCell((prev) => (prev ? { ...prev, text: e.target.value } : null))
                  }
                  maxLength={CELL_TEXT_MAX_LENGTH}
                  required
                  className="mt-1 w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm text-slate-900"
                />
              </div>

              {adminError && <p className="text-xs font-medium text-red-600">{adminError}</p>}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingCell(null)}
                  className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={adminBusy || editingCell.text.trim().length < 1}
                  className="min-h-[44px] px-5 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] disabled:opacity-50"
                >
                  Enregistrer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation pour effacer les validations d'une case éditée */}
      <ConfirmModal
        open={confirmClearEditedCell}
        title="Modifier cette case validée ?"
        description="Changer le texte de cette case effacera immédiatement sa validation actuelle pour tous les joueurs."
        confirmLabel="Modifier et effacer"
        destructive
        busy={adminBusy}
        onCancel={() => setConfirmClearEditedCell(false)}
        onConfirm={() => submitSingleCellEdit(true)}
      />

      {/* Modale d'édition du profil joueur */}
      {editProfileOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[2px] p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-profile-title"
          onClick={() => {
            if (!formBusy) setEditProfileOpen(false);
          }}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <h2 id="edit-profile-title" className="text-lg font-bold text-slate-900">
                Modifier mon profil
              </h2>
              <button
                type="button"
                onClick={() => setEditProfileOpen(false)}
                disabled={formBusy}
                aria-label="Fermer"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mt-4">
              <IdentityForm
                initialPseudo={self.pseudo}
                initialColor={self.color}
                submitLabel="Enregistrer"
                busy={formBusy}
                error={formError}
                takenPseudos={activePlayers
                  .filter((p) => p.id !== self.id)
                  .map((p) => p.pseudo)}
                onSubmit={(pseudo, color) => handleProfileUpdate(pseudo, color)}
                onCancel={() => setEditProfileOpen(false)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
