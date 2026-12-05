import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Clock,
  Grid3X3,
  Lock,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import type { PublicRoomSummary, RoomStatus } from '../../shared/types.ts';
import {
  loadLocalRecentRooms,
  removeLocalRecentRoom,
  type LocalRecentRoom,
} from '../lib/recentRooms.ts';
import type { ConnectionState } from '../lib/socket.ts';
import { getServerUrl } from '../lib/urls.ts';

interface RecentRoomsSectionProps {
  storageConfigured?: boolean;
  socketStatus: ConnectionState;
  serverConfigError: string | null;
  adminRoomCodes?: ReadonlySet<string>;
}

interface DisplayRoomItem extends PublicRoomSummary {
  visitedOnDevice: boolean;
  localOnly: boolean;
}

type RoomFilter = 'all' | 'active';

const STATUS_META: Record<
  RoomStatus,
  { label: string; dotClass: string; badgeClass: string }
> = {
  active: {
    label: 'En cours',
    dotClass: 'bg-emerald-500',
    badgeClass:
      'bg-emerald-50 text-emerald-900 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800/70',
  },
  waiting: {
    label: 'En attente',
    dotClass: 'bg-amber-500',
    badgeClass:
      'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800/70',
  },
  paused: {
    label: 'En pause',
    dotClass: 'bg-amber-500',
    badgeClass:
      'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800/70',
  },
  finished: {
    label: 'Terminée',
    dotClass: 'bg-slate-400',
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
};

function formatRelativeTimeFr(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'à l’instant';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `il y a ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `il y a ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'hier';
  if (diffDays < 30) return `il y a ${diffDays} j`;
  return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

export function RecentRoomsSection({
  storageConfigured,
  socketStatus,
  serverConfigError,
  adminRoomCodes,
}: RecentRoomsSectionProps) {
  const [serverRooms, setServerRooms] = useState<PublicRoomSummary[]>([]);
  const [localRooms, setLocalRooms] = useState<LocalRecentRoom[]>(() => loadLocalRecentRooms());
  const [loading, setLoading] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RoomFilter>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fetchRecentRooms = useCallback(async () => {
    if (serverConfigError) return;
    const apiBase = getServerUrl();
    if (!apiBase) return;

    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`${apiBase}/api/rooms/recent?limit=12`, {
        headers: { Accept: 'application/json' },
      });
      const data = (await response.json()) as {
        ok?: boolean;
        rooms?: PublicRoomSummary[];
        error?: string;
      };
      if (!response.ok || !data.ok) {
        setError(data.error ?? 'Impossible de charger les parties récentes.');
        return;
      }
      setServerRooms(Array.isArray(data.rooms) ? data.rooms : []);
      setNowMs(Date.now());
    } catch {
      setError('Connexion au serveur indisponible pour charger la liste des parties.');
    } finally {
      setLoading(false);
      setHasLoadedOnce(true);
    }
  }, [serverConfigError]);

  // Charge la liste au montage, à la connexion Drive ou lors d'une reconnexion
  useEffect(() => {
    setLocalRooms(loadLocalRecentRooms());
    void fetchRecentRooms();
  }, [fetchRecentRooms, storageConfigured, socketStatus === 'connected']);

  // Rafraîchit l'affichage des durées relatives toutes les minutes
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const mergedRooms = useMemo<DisplayRoomItem[]>(() => {
    const localByCode = new Map<string, LocalRecentRoom>();
    for (const item of localRooms) {
      localByCode.set(item.code, item);
    }

    const combined: DisplayRoomItem[] = serverRooms.map((room) => ({
      ...room,
      visitedOnDevice: localByCode.has(room.code),
      localOnly: false,
    }));

    const seenCodes = new Set(serverRooms.map((r) => r.code));
    for (const local of localRooms) {
      if (seenCodes.has(local.code)) continue;
      combined.push({
        code: local.code,
        title: local.title,
        size: local.size,
        status: local.status,
        hasPassword: local.hasPassword,
        playerCount: 0,
        maxPlayers: null,
        onlineCount: 0,
        currentRound: 1,
        lastActivityAt: local.lastVisitedAt,
        visitedOnDevice: true,
        localOnly: true,
      });
    }

    return combined;
  }, [serverRooms, localRooms]);

  const activeCount = useMemo(
    () => mergedRooms.filter((r) => r.status !== 'finished').length,
    [mergedRooms]
  );

  const visibleRooms = useMemo(() => {
    if (filter === 'active') {
      return mergedRooms.filter((r) => r.status !== 'finished');
    }
    return mergedRooms;
  }, [mergedRooms, filter]);

  const handleRemoveLocal = (code: string) => {
    setLocalRooms(removeLocalRecentRoom(code));
  };

  return (
    <section
      id="parties"
      aria-labelledby="recent-rooms-heading"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="recent-rooms-heading" className="text-lg font-bold text-slate-900">
            Parties en cours et récentes
          </h2>
          <p className="mt-0.5 text-xs sm:text-sm text-slate-600">
            Rejoignez une salle active en un clic sans recopier le code.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setLocalRooms(loadLocalRecentRooms());
            void fetchRecentRooms();
          }}
          disabled={loading}
          aria-label="Actualiser la liste des parties"
          className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center justify-center shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {mergedRooms.length > 0 && (
        <div
          role="tablist"
          aria-label="Filtrer les parties"
          className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold"
        >
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            onClick={() => setFilter('all')}
            className={`min-h-[34px] px-3 rounded-lg transition-colors ${
              filter === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Toutes ({mergedRooms.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'active'}
            onClick={() => setFilter('active')}
            className={`min-h-[34px] px-3 rounded-lg transition-colors ${
              filter === 'active'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            En cours ({activeCount})
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          {error}
        </p>
      )}

      {loading && !hasLoadedOnce && mergedRooms.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true" aria-label="Chargement des parties">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="h-[74px] rounded-xl border border-slate-100 bg-slate-50 animate-pulse"
            />
          ))}
        </div>
      ) : visibleRooms.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-5 text-center space-y-1.5">
          <p className="text-sm font-semibold text-slate-800">
            {filter === 'active' && mergedRooms.length > 0
              ? 'Aucune partie active en ce moment'
              : storageConfigured === false
                ? 'Connectez Google Drive pour afficher les salles partagées'
                : 'Aucune partie récente pour le moment'}
          </p>
          <p className="text-xs text-slate-500">
            {filter === 'active' && mergedRooms.length > 0
              ? 'Consultez l’onglet « Toutes » pour retrouver les parties terminées.'
              : 'Créez votre première grille ou entrez un code à 6 caractères ci-dessus.'}
          </p>
        </div>
      ) : (
        <ul className="space-y-2.5" aria-label="Liste des parties">
          {visibleRooms.map((room) => {
            const statusMeta = STATUS_META[room.status] ?? STATUS_META.active;
            const isLiveNow = room.onlineCount > 0 && room.status !== 'finished';
            const relativeTime = formatRelativeTimeFr(room.lastActivityAt, nowMs);

            return (
              <li key={room.code} className="relative group">
                <Link
                  to={`/r/${room.code}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/50 hover:bg-white hover:border-[#1D4ED8]/50 px-3.5 py-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-sm text-slate-900 truncate">
                        {room.title}
                      </span>
                      {room.hasPassword && (
                        <Lock
                          className="w-3.5 h-3.5 text-slate-500 shrink-0"
                          aria-label="Salle protégée par mot de passe"
                        />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-600">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-semibold ${statusMeta.badgeClass}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass} ${
                            isLiveNow ? 'animate-pulse' : ''
                          }`}
                        />
                        {statusMeta.label}
                      </span>

                      <span className="font-mono font-semibold text-slate-700 tracking-wide">
                        {room.code}
                      </span>

                      <span className="inline-flex items-center gap-1">
                        <Grid3X3 className="w-3 h-3 text-slate-400" aria-hidden="true" />
                        {room.size}×{room.size}
                      </span>

                      {!room.localOnly && (
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3 text-slate-400" aria-hidden="true" />
                          {room.onlineCount > 0 ? (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {room.onlineCount} en ligne
                            </span>
                          ) : null}
                          {room.onlineCount > 0 && room.playerCount > 0 ? ' · ' : ''}
                          {room.maxPlayers !== null
                            ? `${room.playerCount}/${room.maxPlayers}`
                            : `${room.playerCount} ${room.playerCount > 1 ? 'joueurs' : 'joueur'}`}
                        </span>
                      )}

                      {relativeTime && (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <Clock className="w-3 h-3 text-slate-400" aria-hidden="true" />
                          {relativeTime}
                        </span>
                      )}

                      {adminRoomCodes?.has(room.code) ? (
                        <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white dark:bg-blue-600 text-[10px] font-semibold">
                          Admin
                        </span>
                      ) : (
                        room.visitedOnDevice && (
                          <span className="text-[10px] font-semibold text-[#1D4ED8] dark:text-blue-400">
                            Visitée
                          </span>
                        )
                      )}
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1 shrink-0 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400">
                    <span className="hidden sm:inline">Rejoindre</span>
                    <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </Link>

                {room.localOnly && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleRemoveLocal(room.code);
                    }}
                    aria-label={`Retirer ${room.title} de l’historique local`}
                    className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-white border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 shadow-xs flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
