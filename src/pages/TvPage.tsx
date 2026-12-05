import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  BellRing,
  Maximize2,
  Minimize2,
  Moon,
  Sun,
  Timer,
  Trophy,
  Tv,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  normalizeRoomCode,
  PRESENCE_ACTIVE_WINDOW_MS,
  ROOM_CODE_LENGTH,
  type ReactionReceivedEvent,
  type RoomPresenceEvent,
} from '../../shared/protocol.ts';
import { computeRoundScoring } from '../../shared/scoring.ts';
import type { GridSize, PublicPlayer, PublicRoomState } from '../../shared/types.ts';
import { BingoCell } from '../components/BingoCell.tsx';
import { ConfettiOverlay } from '../components/ConfettiOverlay.tsx';
import {
  FloatingReactionsOverlay,
  type FloatingReactionItem,
} from '../components/ReactionBar.tsx';
import { useDevicePreferences } from '../context/PreferencesContext.tsx';
import { useSocketConnection } from '../hooks/useSocketConnection.ts';
import {
  computeTimerElapsedMs,
  formatDurationMmSs,
  formatLocalTimeHHmm,
} from '../lib/colorContrast.ts';
import { getPlayerInitials, getTextSizeMultiplier } from '../lib/preferences.ts';
import {
  playBingoFanfare,
  playOneCellLeftSound,
  playPeerClaimSound,
} from '../lib/sound.ts';
import { buildPlayerShareUrl } from '../lib/urls.ts';
import { platform } from '../platform/index.ts';

const GRID_COLS_CLASS: Record<GridSize, string> = {
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
};

const STATUS_LABELS: Record<PublicRoomState['status'], string> = {
  waiting: 'En attente',
  active: 'En cours',
  paused: 'En pause',
  finished: 'Terminée',
};

export function TvPage() {
  const { code: rawCode } = useParams<{ code: string }>();
  const roomCode = normalizeRoomCode(rawCode ?? '');

  const {
    socket,
    status: socketStatus,
    connectionError,
    reconnectCount,
    resyncRequestId,
    markResyncComplete,
  } = useSocketConnection();
  const { preferences, resolvedTheme, updatePreferences } = useDevicePreferences();

  const [room, setRoom] = useState<PublicRoomState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [highlightedCells, setHighlightedCells] = useState<Set<number>>(new Set());
  const [floatingReactions, setFloatingReactions] = useState<FloatingReactionItem[]>([]);
  const [confettiBurstKey, setConfettiBurstKey] = useState(0);
  const [bingoBanner, setBingoBanner] = useState<{
    patternLabel: string;
    winnersText: string;
    at: string;
  } | null>(null);
  const [oneLeftBanner, setOneLeftBanner] = useState<{
    patternLabel: string;
    cellText: string;
  } | null>(null);

  const prevPatternIdsRef = useRef<Set<string> | null>(null);
  const prevAlmostIdsRef = useRef<Set<string> | null>(null);
  const prevRoundRef = useRef<number | null>(null);
  const soundEnabledRef = useRef(preferences.soundEnabled);
  soundEnabledRef.current = preferences.soundEnabled;

  // Maintien automatique de l'écran allumé en Mode TV (restauré à la sortie)
  useEffect(() => {
    void platform.keepAwake(true);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void platform.keepAwake(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void platform.keepAwake(preferences.keepAwake);
    };
  }, [preferences.keepAwake]);

  // Suivi de l'état plein écran
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Horloge locale (1 s) pour le chronomètre et les temps relatifs
  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  // Génère le QR code de partage joueur (JAMAIS de clé admin)
  const playerShareUrl = useMemo(
    () => (roomCode.length === ROOM_CODE_LENGTH ? buildPlayerShareUrl(roomCode) : ''),
    [roomCode]
  );

  useEffect(() => {
    if (!playerShareUrl) return;
    let active = true;
    QRCode.toDataURL(playerShareUrl, {
      width: 300,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [playerShareUrl]);

  // Souscription lecture seule à la salle via room:watch (non compté comme joueur)
  useEffect(() => {
    if (roomCode.length !== ROOM_CODE_LENGTH) {
      setLoading(false);
      setErrorMessage('Code de salle invalide.');
      return;
    }
    if (!socket || socketStatus !== 'connected') return;

    let active = true;
    setErrorMessage(null);

    socket.emit('room:watch', { code: roomCode }, (ack) => {
      if (!active) return;
      setLoading(false);
      markResyncComplete();
      if (!ack.ok) {
        setErrorMessage(ack.error || 'Impossible de charger la salle.');
        return;
      }
      setRoom(ack.room);
    });

    return () => {
      active = false;
    };
  }, [socket, socketStatus, roomCode, reconnectCount, resyncRequestId, markResyncComplete]);

  // Quitte proprement le canal Socket.IO au démontage
  useEffect(() => {
    if (!socket || roomCode.length !== ROOM_CODE_LENGTH) return;
    return () => {
      socket.emit('room:leave', { code: roomCode }, () => {});
    };
  }, [socket, roomCode]);

  // Événements temps réel (lecture seule)
  useEffect(() => {
    if (!socket) return;

    const onRoomState = (payload: { room: PublicRoomState }) => {
      if (normalizeRoomCode(payload.room.code) !== roomCode) return;
      setRoom(payload.room);
    };

    const onCellUpdated = (payload: {
      code: string;
      round: number;
      cellIndex: number;
      claims: PublicRoomState['rounds'][number]['cells'][number]['claims'];
      cell?: PublicRoomState['rounds'][number]['cells'][number];
      event: PublicRoomState['events'][number];
      lastActivityAt: string;
    }) => {
      if (normalizeRoomCode(payload.code) !== roomCode) return;

      setRoom((prev) => {
        if (!prev) return prev;
        const rounds = prev.rounds.map((r) => {
          if (r.round !== payload.round) return r;
          const nextCells = r.cells.map((c, idx) =>
            idx === payload.cellIndex
              ? payload.cell
                ? { ...payload.cell }
                : { ...c, claims: payload.claims }
              : c
          );
          return { ...r, cells: nextCells };
        });
        const alreadyHasEvent = prev.events.some((ev) => ev.id === payload.event.id);
        const events = alreadyHasEvent
          ? prev.events
          : [...prev.events, payload.event].slice(-300);
        return {
          ...prev,
          lastActivityAt: payload.lastActivityAt,
          rounds,
          events,
        };
      });

      if (payload.event.type === 'cell_claimed' || payload.event.type === 'cell_claim_approved') {
        playPeerClaimSound(soundEnabledRef.current);
        setHighlightedCells((prev) => {
          const next = new Set(prev);
          next.add(payload.cellIndex);
          return next;
        });
        window.setTimeout(() => {
          setHighlightedCells((prev) => {
            const next = new Set(prev);
            next.delete(payload.cellIndex);
            return next;
          });
        }, 1600);
      }
    };

    const onPlayerUpdated = (payload: {
      code: string;
      player: PublicPlayer;
      lastActivityAt: string;
    }) => {
      if (normalizeRoomCode(payload.code) !== roomCode) return;
      setRoom((prev) => {
        if (!prev) return prev;
        const exists = prev.players.some((p) => p.id === payload.player.id);
        const players = exists
          ? prev.players.map((p) => (p.id === payload.player.id ? payload.player : p))
          : [...prev.players, payload.player];
        return { ...prev, lastActivityAt: payload.lastActivityAt, players };
      });
    };

    const onPresence = (payload: RoomPresenceEvent) => {
      if (normalizeRoomCode(payload.code) !== roomCode) return;
      const onlineSet = new Set(payload.onlinePlayerIds);
      const lastSeenMap = payload.lastSeenByPlayerId ?? {};
      setRoom((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          players: prev.players.map((p) => ({
            ...p,
            online: onlineSet.has(p.id),
            lastSeenAt: lastSeenMap[p.id] ?? p.lastSeenAt,
          })),
        };
      });
    };

    const onReaction = (payload: ReactionReceivedEvent) => {
      if (normalizeRoomCode(payload.code) !== roomCode) return;
      const item: FloatingReactionItem = {
        id: payload.id,
        emoji: payload.emoji,
        pseudo: payload.pseudo,
        color: payload.color,
        offsetPercent: 14 + Math.floor(Math.random() * 72),
      };
      setFloatingReactions((prev) => [...prev.slice(-14), item]);
      window.setTimeout(() => {
        setFloatingReactions((prev) => prev.filter((r) => r.id !== item.id));
      }, 2600);
    };

    socket.on('room:state', onRoomState);
    socket.on('cell:updated', onCellUpdated);
    socket.on('player:updated', onPlayerUpdated);
    socket.on('room:presence', onPresence);
    socket.on('reaction:received', onReaction);

    return () => {
      socket.off('room:state', onRoomState);
      socket.off('cell:updated', onCellUpdated);
      socket.off('player:updated', onPlayerUpdated);
      socket.off('room:presence', onPresence);
      socket.off('reaction:received', onReaction);
    };
  }, [socket, roomCode]);

  const currentRound = useMemo(() => {
    if (!room) return null;
    return room.rounds.find((r) => r.round === room.currentRound) ?? room.rounds[room.rounds.length - 1] ?? null;
  }, [room]);

  const playersById = useMemo(() => {
    const map = new Map<string, PublicPlayer>();
    if (room) {
      for (const p of room.players) map.set(p.id, p);
    }
    return map;
  }, [room]);

  const activePlayers = useMemo(
    () => (room ? room.players.filter((p) => !p.excluded) : []),
    [room]
  );

  const scoring = useMemo(() => {
    if (!room || !currentRound) return null;
    return computeRoundScoring(
      currentRound,
      room.size,
      room.settings,
      room.players.map((p) => p.id)
    );
  }, [room, currentRound]);

  // Détection temps réel d'un nouveau Bingo ou d'une alerte « plus qu'une case »
  useEffect(() => {
    if (!room || !currentRound || !scoring) return;

    const currentIds = new Set(scoring.completedPatterns.map((p) => p.id));
    const currentAlmostIds = new Set(
      scoring.almostCompletedPatterns.map((ap) => `${ap.id}:${ap.ownerPlayerId ?? 'all'}`)
    );

    if (prevRoundRef.current !== room.currentRound || prevPatternIdsRef.current === null) {
      prevRoundRef.current = room.currentRound;
      prevPatternIdsRef.current = currentIds;
      prevAlmostIdsRef.current = currentAlmostIds;
      setBingoBanner(null);
      setOneLeftBanner(null);
      return;
    }

    const newPatterns = scoring.completedPatterns.filter(
      (p) => !prevPatternIdsRef.current!.has(p.id)
    );
    if (newPatterns.length > 0) {
      const latest = newPatterns[newPatterns.length - 1];
      const contributorIds = new Set<string>();
      for (const cellIdx of latest.cellIndices) {
        const cell = currentRound.cells[cellIdx];
        if (!cell) continue;
        for (const claim of cell.claims) {
          if (claim.status !== 'pending') {
            contributorIds.add(claim.playerId);
          }
        }
      }
      if (latest.completedByPlayerId) {
        contributorIds.add(latest.completedByPlayerId);
      }
      const winnerNames = Array.from(contributorIds)
        .map((id) => playersById.get(id)?.pseudo)
        .filter((name): name is string => Boolean(name));
      const completer = latest.completedByPlayerId
        ? playersById.get(latest.completedByPlayerId)?.pseudo
        : null;

      setBingoBanner({
        patternLabel: latest.label,
        winnersText:
          winnerNames.length > 0
            ? winnerNames.join(', ')
            : completer ?? 'Équipe',
        at: formatLocalTimeHHmm(latest.completedAt || new Date().toISOString()),
      });
      setConfettiBurstKey((k) => k + 1);
      playBingoFanfare(preferences.soundEnabled);
    }

    if (room.settings.oneCellLeftAlert && newPatterns.length === 0) {
      const newAlmost = scoring.almostCompletedPatterns.find(
        (ap) => !prevAlmostIdsRef.current!.has(`${ap.id}:${ap.ownerPlayerId ?? 'all'}`)
      );
      if (newAlmost) {
        const missingCell = currentRound.cells[newAlmost.missingCellIndex];
        setOneLeftBanner({
          patternLabel: newAlmost.label,
          cellText: missingCell?.text ?? `Case ${newAlmost.missingCellIndex + 1}`,
        });
        playOneCellLeftSound(preferences.soundEnabled);
      }
    }

    prevPatternIdsRef.current = currentIds;
    prevAlmostIdsRef.current = currentAlmostIds;
  }, [room, currentRound, scoring, playersById, preferences.soundEnabled]);

  // Classement trié par points puis cases puis motifs
  const leaderboard = useMemo(() => {
    if (!scoring) return [];
    return [...activePlayers]
      .map((player) => {
        const score = scoring.scoresByPlayer.get(player.id);
        const lastSeenMs = Date.parse(player.lastSeenAt);
        const isRecentlyActive =
          player.online || (Number.isFinite(lastSeenMs) && nowMs - lastSeenMs <= PRESENCE_ACTIVE_WINDOW_MS);
        return {
          player,
          points: score?.points ?? 0,
          cells: score?.approvedCells ?? 0,
          patterns: score?.completedPatterns ?? 0,
          isRecentlyActive,
        };
      })
      .sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        if (b.patterns !== a.patterns) return b.patterns - a.patterns;
        if (b.cells !== a.cells) return b.cells - a.cells;
        return a.player.pseudo.localeCompare(b.player.pseudo, 'fr');
      });
  }, [activePlayers, scoring, nowMs]);

  const timerDisplay = useMemo(() => {
    if (!room || !room.timer.enabled) return null;
    const elapsedMs = computeTimerElapsedMs(room.timer, nowMs);
    if (room.timer.durationSeconds && room.timer.durationSeconds > 0) {
      const remainingMs = Math.max(0, room.timer.durationSeconds * 1000 - elapsedMs);
      return formatDurationMmSs(remainingMs);
    }
    return formatDurationMmSs(elapsedMs);
  }, [room, nowMs]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Certains navigateurs mobiles ne supportent pas requestFullscreen
    }
  };

  const toggleTheme = () => {
    updatePreferences({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' });
  };

  const textScale = getTextSizeMultiplier(preferences.textSize);

  return (
    <div className="min-h-dvh flex flex-col bg-[#F8FAFC] dark:bg-slate-950 text-[#0F172A] dark:text-slate-100">
      <ConfettiOverlay burstKey={confettiBurstKey} />

      {/* En-tête compact TV */}
      <header className="safe-top sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
        <div className="max-w-[1600px] mx-auto px-3 sm:px-5 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              to={`/r/${roomCode}`}
              aria-label="Quitter le mode TV et revenir à la salle"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 shrink-0 focus-visible:outline-2 focus-visible:outline-[#1D4ED8]"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1 rounded-md bg-[#1D4ED8]/10 text-[#1D4ED8] dark:bg-blue-500/20 dark:text-blue-300 px-2 py-0.5 text-xs font-bold uppercase tracking-wide shrink-0">
                  <Tv className="w-3.5 h-3.5" aria-hidden="true" />
                  Mode TV
                </span>
                <h1 className="text-base sm:text-xl font-extrabold truncate">
                  {room?.title ?? `Salle ${roomCode}`}
                </h1>
              </div>
              {room && (
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex-wrap">
                  <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                    {room.code}
                  </span>
                  <span>·</span>
                  <span>Manche {room.currentRound}</span>
                  <span>·</span>
                  <span
                    className={`font-semibold ${
                      room.status === 'active'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : room.status === 'paused'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {STATUS_LABELS[room.status]}
                  </span>
                  <span>·</span>
                  <span>Lecture seule</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {timerDisplay && (
              <div
                aria-label="Chronomètre de la manche"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 font-mono text-sm sm:text-base font-bold"
              >
                <Timer className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
                {timerDisplay}
              </div>
            )}

            <span
              role="status"
              aria-label={
                socketStatus === 'connected' ? 'Connecté en temps réel' : 'Reconnexion en cours'
              }
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold border ${
                socketStatus === 'connected'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                  : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
              }`}
            >
              {socketStatus === 'connected' ? (
                <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {socketStatus === 'connected' ? 'En direct' : 'Reconnexion…'}
              </span>
            </span>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                resolvedTheme === 'dark' ? 'Passer en thème clair' : 'Passer en thème sombre'
              }
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1D4ED8]"
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              aria-label={isFullscreen ? 'Quitter le plein écran' : 'Afficher en plein écran'}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1D4ED8]"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Contenu principal */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-3 sm:px-5 py-4 safe-bottom">
        {loading && !room ? (
          <div className="flex flex-col items-center justify-center py-24 gap-3 text-slate-500 dark:text-slate-400">
            <Tv className="w-10 h-10 animate-pulse text-[#1D4ED8]" aria-hidden="true" />
            <p className="text-base font-semibold">Chargement de l’affichage TV…</p>
          </div>
        ) : errorMessage || connectionError ? (
          <div
            role="alert"
            className="max-w-lg mx-auto mt-12 rounded-2xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-6 text-center space-y-3"
          >
            <p className="text-base font-bold text-red-700 dark:text-red-300">
              {errorMessage ?? connectionError}
            </p>
            <Link
              to="/"
              className="inline-flex items-center justify-center rounded-xl bg-[#1D4ED8] text-white font-semibold px-4 py-2.5 text-sm hover:bg-blue-700"
            >
              Retour à l’accueil
            </Link>
          </div>
        ) : room && currentRound && scoring ? (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_390px] gap-4 sm:gap-6 items-start">
            {/* Colonne gauche : Grande grille en lecture seule */}
            <section
              aria-label="Grille de bingo en direct (lecture seule)"
              className="flex flex-col gap-3 min-w-0"
            >
              {/* Bannière Bingo */}
              {bingoBanner && (
                <div
                  role="status"
                  aria-live="assertive"
                  className="rounded-2xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/60 dark:border-amber-500 px-4 py-3 flex items-center justify-between gap-3 shadow-sm"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Trophy className="w-7 h-7 text-amber-500 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-base sm:text-lg font-extrabold text-amber-900 dark:text-amber-200 truncate">
                        BINGO ! {bingoBanner.patternLabel}
                      </p>
                      <p className="text-xs sm:text-sm font-medium text-amber-800 dark:text-amber-300 truncate">
                        {bingoBanner.winnersText} · {bingoBanner.at}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBingoBanner(null)}
                    aria-label="Fermer la bannière Bingo"
                    className="text-xs font-semibold text-amber-800 dark:text-amber-200 underline shrink-0 cursor-pointer"
                  >
                    Masquer
                  </button>
                </div>
              )}

              {/* Bannière Plus qu'une case */}
              {!bingoBanner && oneLeftBanner && room.settings.oneCellLeftAlert && (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/90 dark:bg-amber-950/40 px-4 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <BellRing className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                    <p className="text-sm font-semibold text-amber-900 dark:text-amber-200 truncate">
                      Plus qu’une case pour <span className="font-bold">{oneLeftBanner.patternLabel}</span> : « {oneLeftBanner.cellText} »
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOneLeftBanner(null)}
                    aria-label="Masquer l'alerte"
                    className="text-xs font-semibold text-amber-700 dark:text-amber-300 underline shrink-0 cursor-pointer"
                  >
                    OK
                  </button>
                </div>
              )}

              {/* Conteneur carré grande grille */}
              <div className="relative w-full max-w-[min(78vh,860px)] mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 sm:p-3.5 shadow-sm">
                <div
                  role="grid"
                  aria-label={`Grille de bingo ${room.size} par ${room.size} en lecture seule`}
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
                      selfPlayerId=""
                      cellMode={room.settings.cellMode}
                      timeDisplayMode={room.settings.timeDisplayMode}
                      roundStartedAt={currentRound.startedAt ?? room.createdAt}
                      nowMs={nowMs}
                      isWinningCell={scoring.winningCellIndices.has(index)}
                      isAlmostWinning={
                        room.settings.oneCellLeftAlert &&
                        scoring.almostWinningCellIndices.has(index)
                      }
                      isHighlighted={highlightedCells.has(index)}
                      colorblindMode={preferences.colorblindMode}
                      showPseudo={preferences.showCellPseudo}
                      showTime={preferences.showCellTime}
                      textScale={textScale}
                      readOnly={true}
                      disabled={true}
                      pending={false}
                      onPress={() => {}}
                    />
                  ))}
                </div>

                <FloatingReactionsOverlay reactions={floatingReactions} />
              </div>
            </section>

            {/* Colonne droite : Classement en direct + QR code pour rejoindre */}
            <aside className="flex flex-col gap-4">
              {/* Classement */}
              <section
                aria-label="Classement en direct"
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h2 className="text-base font-extrabold flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-amber-500" aria-hidden="true" />
                    Classement
                  </h2>
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Users className="w-3.5 h-3.5" aria-hidden="true" />
                    {activePlayers.length} joueur{activePlayers.length > 1 ? 's' : ''}
                  </span>
                </div>

                {leaderboard.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 py-4 text-center">
                    En attente de joueurs… Scannez le QR code ci-dessous pour rejoindre !
                  </p>
                ) : (
                  <ol className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
                    {leaderboard.map((entry, idx) => (
                      <li
                        key={entry.player.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/60 px-3 py-2"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-5 text-xs font-extrabold text-slate-400 text-center shrink-0">
                            {idx + 1}
                          </span>
                          <span
                            aria-hidden="true"
                            className="w-6 h-6 rounded-full shrink-0 border border-black/15 flex items-center justify-center text-[10px] font-extrabold text-white"
                            style={{ backgroundColor: entry.player.color }}
                          >
                            {preferences.colorblindMode
                              ? getPlayerInitials(entry.player.pseudo)
                              : ''}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-bold truncate flex items-center gap-1.5">
                              <span className="truncate">{entry.player.pseudo}</span>
                              <span
                                aria-label={entry.isRecentlyActive ? 'Actif' : 'Inactif'}
                                title={entry.isRecentlyActive ? 'Actif' : 'Inactif'}
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  entry.isRecentlyActive ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                }`}
                              />
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {entry.cells} case{entry.cells > 1 ? 's' : ''}
                              {entry.patterns > 0
                                ? ` · ${entry.patterns} motif${entry.patterns > 1 ? 's' : ''}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <span className="font-mono text-base font-extrabold text-[#1D4ED8] dark:text-blue-400 shrink-0">
                          {entry.points} <span className="text-[11px] font-semibold">pts</span>
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {/* Carte QR Code pour rejoindre depuis un téléphone */}
              <section
                aria-label="Rejoindre la partie"
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col items-center text-center gap-3"
              >
                <div className="space-y-0.5">
                  <h2 className="text-base font-extrabold">Rejoindre la partie</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Scannez le QR code ou saisissez le code sur votre téléphone
                  </p>
                </div>

                {qrDataUrl ? (
                  <div className="rounded-2xl bg-white p-3 border border-slate-200 shadow-xs">
                    <img
                      src={qrDataUrl}
                      alt={`QR code pour rejoindre la salle ${room.code}`}
                      className="w-44 h-44 sm:w-52 sm:h-52 object-contain"
                    />
                  </div>
                ) : (
                  <div className="w-44 h-44 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-xs text-slate-500">
                    Génération du QR code…
                  </div>
                )}

                <div className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2">
                  <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                    Code de la salle
                  </p>
                  <p className="font-mono text-3xl font-black tracking-[0.22em] text-[#0F172A] dark:text-white mt-0.5">
                    {room.code}
                  </p>
                </div>

                {room.hasPassword && (
                  <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                    Salle protégée par mot de passe
                  </p>
                )}

                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Affichage TV en lecture seule — cet écran n’est pas compté comme joueur.
                </p>
              </section>
            </aside>
          </div>
        ) : null}
      </main>
    </div>
  );
}
