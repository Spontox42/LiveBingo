import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Clock,
  Grid3X3,
  Lock,
  RefreshCw,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import type { PublicRoomSummary, RoomStatus } from '../../shared/types.ts';
import { getOrCreateDeviceIdentity } from '../lib/identity.ts';
import type { ConnectionState } from '../lib/socket.ts';
import { getServerUrl } from '../lib/urls.ts';

interface AdminRoomsSectionProps {
  storageConfigured?: boolean;
  socketStatus: ConnectionState;
  serverConfigError: string | null;
  onAdminCodesChange?: (codes: Set<string>) => void;
}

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

export function AdminRoomsSection({
  storageConfigured,
  socketStatus,
  serverConfigError,
  onAdminCodesChange,
}: AdminRoomsSectionProps) {
  const [rooms, setRooms] = useState<PublicRoomSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fetchAdminRooms = useCallback(async () => {
    if (serverConfigError) return;
    const apiBase = getServerUrl();
    if (!apiBase) return;

    const identity = getOrCreateDeviceIdentity();
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`${apiBase}/api/rooms/admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          playerId: identity.playerId,
          playerSecret: identity.playerSecret,
          limit: 12,
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        rooms?: PublicRoomSummary[];
        error?: string;
      };
      if (!response.ok || !data.ok) {
        setError(data.error ?? 'Impossible de charger vos salles administrateur.');
        return;
      }
      const nextRooms = Array.isArray(data.rooms) ? data.rooms : [];
      setRooms(nextRooms);
      onAdminCodesChange?.(new Set(nextRooms.map((r) => r.code)));
      setNowMs(Date.now());
    } catch {
      setError('Connexion au serveur indisponible pour charger vos salles administrateur.');
    } finally {
      setLoading(false);
      setHasLoadedOnce(true);
    }
  }, [serverConfigError, onAdminCodesChange]);

  useEffect(() => {
    void fetchAdminRooms();
  }, [fetchAdminRooms, storageConfigured, socketStatus === 'connected']);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <section
      id="mes-salles"
      aria-labelledby="admin-rooms-heading"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-900 text-white dark:bg-blue-600 shrink-0">
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
            <h2 id="admin-rooms-heading" className="text-lg font-bold text-slate-900 truncate">
              Mes salles (Admin)
            </h2>
            {rooms.length > 0 && (
              <span className="inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 rounded-md bg-blue-50 border border-blue-200 text-[11px] font-bold text-[#1D4ED8] dark:text-blue-200">
                {rooms.length}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs sm:text-sm text-slate-600">
            Retrouvez vos grilles créées et rejoignez-les directement avec vos droits administrateur.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchAdminRooms()}
          disabled={loading}
          aria-label="Actualiser mes salles administrateur"
          className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center justify-center shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2"
        >
          {error}
        </p>
      )}

      {loading && !hasLoadedOnce && rooms.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true" aria-label="Chargement de vos salles administrateur">
          {[0, 1].map((idx) => (
            <div
              key={idx}
              className="h-[72px] rounded-xl border border-slate-100 bg-slate-50 animate-pulse"
            />
          ))}
        </div>
      ) : rooms.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-4 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-800">
            {storageConfigured === false
              ? 'Connectez Google Drive pour retrouver vos salles'
              : 'Aucune salle administrateur sur cet appareil'}
          </p>
          <p className="text-xs text-slate-500">
            Les grilles que vous créez s’affichent ici automatiquement pour les rouvrir en tant qu’admin.
          </p>
          {storageConfigured === false && (
            <div className="pt-1">
              <a
                href="#drive-setup"
                className="inline-flex items-center justify-center min-h-[40px] px-4 rounded-xl bg-[#1D4ED8] text-white text-xs font-semibold hover:bg-[#1E40AF] transition-colors"
              >
                Connecter Google Drive et choisir un dossier
              </a>
            </div>
          )}
        </div>
      ) : (
        <ul className="space-y-2.5" aria-label="Liste de mes salles administrateur">
          {rooms.map((room) => {
            const statusMeta = STATUS_META[room.status] ?? STATUS_META.active;
            const isLiveNow = room.onlineCount > 0 && room.status !== 'finished';
            const relativeTime = formatRelativeTimeFr(room.lastActivityAt, nowMs);

            return (
              <li key={room.code} className="group">
                <Link
                  to={`/r/${room.code}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-blue-200/80 bg-blue-50/40 dark:bg-blue-950/25 hover:bg-white dark:hover:bg-slate-900 hover:border-[#1D4ED8]/60 px-3.5 py-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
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

                      {relativeTime && (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <Clock className="w-3 h-3 text-slate-400" aria-hidden="true" />
                          {relativeTime}
                        </span>
                      )}
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1 shrink-0 px-2.5 py-1.5 rounded-lg bg-slate-900 text-white dark:bg-blue-600 text-xs font-semibold">
                    <span>Admin</span>
                    <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
