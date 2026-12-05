import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, QrCode, Settings, ShieldCheck, X } from 'lucide-react';
import { normalizeRoomCode, ROOM_CODE_LENGTH } from '../../shared/protocol.ts';
import { AdminRoomsSection } from '../components/AdminRoomsSection.tsx';
import { DeviceSettingsPanel } from '../components/DeviceSettingsPanel.tsx';
import { DriveOwnerSetup, type ServerStorageStatus } from '../components/DriveOwnerSetup.tsx';
import {
  GridEditorForm,
  type GridEditorSubmitValues,
} from '../components/GridEditorForm.tsx';
import { PWAInstallButton } from '../components/PWAInstallButton.tsx';
import { RecentRoomsSection } from '../components/RecentRoomsSection.tsx';
import { useSocketConnection } from '../hooks/useSocketConnection.ts';
import { parseBingoLink } from '../lib/deepLinks.ts';
import { getOrCreateDeviceIdentity } from '../lib/identity.ts';
import { getServerUrl } from '../lib/urls.ts';
import { platform } from '../platform/index.ts';

export function HomePage() {
  const navigate = useNavigate();
  const {
    socket,
    status: socketStatus,
    connectionError,
    serverConfigError,
    resyncRequestId,
    markResyncComplete,
  } = useSocketConnection();

  const [storage, setStorage] = useState<ServerStorageStatus | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [scanningQr, setScanningQr] = useState(false);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [adminRoomCodes, setAdminRoomCodes] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (resyncRequestId > 0) {
      markResyncComplete();
    }
  }, [resyncRequestId, markResyncComplete]);

  useEffect(() => {
    if (serverConfigError) return;
    let active = true;
    const apiBase = getServerUrl();
    if (!apiBase) return;
    fetch(`${apiBase}/api/health`)
      .then((r) => r.json())
      .then((data: { ok?: boolean; storage?: ServerStorageStatus }) => {
        if (active && data.storage) {
          setStorage(data.storage);
        }
      })
      .catch(() => {
        // le statut socket indique déjà l'état de connexion
      });
    return () => {
      active = false;
    };
  }, [serverConfigError]);

  const cleanJoinCode = normalizeRoomCode(joinCode);

  const handleJoinSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (cleanJoinCode.length !== ROOM_CODE_LENGTH) {
      setJoinError('Entrez un code de salle de 6 caractères.');
      return;
    }
    setJoinError(null);
    navigate(`/r/${cleanJoinCode}`);
  };

  const handleScanQrCode = async () => {
    if (!platform.isNative || scanningQr) return;
    setScanningQr(true);
    setJoinError(null);
    try {
      const scanned = await platform.scanQrCode();
      if (!scanned) return;
      const parsed = parseBingoLink(scanned);
      if (!parsed) {
        setJoinError('QR code non reconnu : scannez un lien /r/{code} ou un code à 6 caractères.');
        return;
      }
      navigate(parsed.targetPath);
    } catch (err) {
      setJoinError(
        err instanceof Error ? err.message : 'Impossible d’ouvrir le scanner de QR code.'
      );
    } finally {
      setScanningQr(false);
    }
  };

  const handleCreateSubmit = (values: GridEditorSubmitValues) => {
    if (socketStatus !== 'connected') {
      setCreateError('Connexion au serveur en cours… Réessayez dans un instant.');
      return;
    }

    setCreating(true);
    setCreateError(null);

    const creatorIdentity = getOrCreateDeviceIdentity();
    socket.emit(
      'room:create',
      {
        title: values.title,
        description: values.description,
        size: values.size,
        freeCenter: values.freeCenter,
        cells: values.cells,
        pool: values.pool,
        maxPlayers: values.maxPlayers,
        password: values.password,
        creatorPlayerId: creatorIdentity.playerId,
        creatorPlayerSecret: creatorIdentity.playerSecret,
      },
      (res) => {
        setCreating(false);
        if (!res.ok) {
          setCreateError(res.error);
          return;
        }
        navigate(`/r/${res.code}#admin=${encodeURIComponent(res.adminKey)}`, {
          state: { justCreated: true, adminKey: res.adminKey },
        });
      }
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900 safe-bottom">
      {/* Top Bar — Contrat 3 zones */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 safe-top">
        <div className="max-w-6xl mx-auto h-14 px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-8">
          <a
            href="#top"
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Bingo Live
          </a>

          <nav
            aria-label="Navigation principale"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            <a
              href="#rejoindre"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Rejoindre
            </a>
            <a
              href="#parties"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Parties
            </a>
            <a
              href="#creer"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Créer une grille
            </a>
            <Link
              to="/confidentialite"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Confidentialité
            </Link>
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Ouvrir les réglages de l'appareil"
              className="min-h-[42px] min-w-[42px] px-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 text-xs font-semibold whitespace-nowrap"
            >
              <Settings className="w-4 h-4" />
              <span className="hidden sm:inline">Réglages</span>
            </button>
            <a
              href="#creer"
              className="min-h-[42px] px-3 sm:px-4 py-2 rounded-xl bg-[#1D4ED8] text-white text-xs sm:text-sm font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center whitespace-nowrap shrink-0"
            >
              Nouvelle grille
            </a>
          </div>
        </div>
      </header>

      <main
        id="top"
        className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6"
      >
        {connectionError && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm font-medium text-red-800"
          >
            {connectionError}
          </div>
        )}

        {/* Configuration Google Drive propriétaire (web uniquement, jamais dans l'app Android) */}
        {!platform.isNative && (
          <DriveOwnerSetup storage={storage} onStorageUpdated={setStorage} />
        )}

        {/* Grille principale responsive : Rejoindre + Éditeur de création */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Colonne gauche : Intro + Rejoindre */}
          <div className="lg:col-span-5 space-y-6">
            <div className="space-y-2.5">
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-[1.12]">
                Cochez la même grille de bingo en direct.
              </h1>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                Personnalisez une grille de 3×3 à 6×6 avec emojis, réserve de propositions et QR
                code de partage. Les joueurs rejoignent sans compte.
              </p>
              <div className="pt-1 flex items-center gap-2 text-xs text-slate-500">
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
                    ? 'Serveur temps réel connecté'
                    : socketStatus === 'reconnecting'
                      ? 'Reconnexion au serveur…'
                      : 'Hors ligne'}
                </span>
              </div>
            </div>

            <section
              id="rejoindre"
              className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6"
            >
              <h2 className="text-lg font-bold text-slate-900">Rejoindre une salle</h2>
              <p className="mt-1 text-sm text-slate-600">
                Saisissez le code à 6 caractères communiqué par l’organisateur.
              </p>

              <form onSubmit={handleJoinSubmit} className="mt-4 space-y-3">
                <div>
                  <label htmlFor="join-code-input" className="sr-only">
                    Code de salle à 6 caractères
                  </label>
                  <input
                    id="join-code-input"
                    type="text"
                    value={joinCode}
                    onChange={(e) => {
                      setJoinCode(normalizeRoomCode(e.target.value));
                      if (joinError) setJoinError(null);
                    }}
                    maxLength={ROOM_CODE_LENGTH}
                    inputMode="text"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="EX : A7K9P2"
                    className="w-full min-h-[50px] px-4 rounded-xl border border-slate-300 bg-slate-50/50 font-mono text-xl tracking-[0.22em] text-center uppercase text-slate-900 placeholder:text-slate-400 placeholder:tracking-normal focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>

                {joinError && (
                  <p className="text-xs font-medium text-red-600" role="alert">
                    {joinError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={cleanJoinCode.length !== ROOM_CODE_LENGTH}
                  className="w-full min-h-[46px] px-4 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors disabled:opacity-40 inline-flex items-center justify-center gap-2"
                >
                  <span>Rejoindre la grille</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                {platform.isNative && (
                  <button
                    type="button"
                    disabled={scanningQr}
                    onClick={() => {
                      void handleScanQrCode();
                    }}
                    className="w-full min-h-[46px] px-4 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-semibold hover:bg-slate-50 transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    <QrCode className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                    <span>{scanningQr ? 'Ouverture du scanner…' : 'Scanner un QR code'}</span>
                  </button>
                )}
              </form>
            </section>

            <AdminRoomsSection
              storageConfigured={storage?.configured}
              socketStatus={socketStatus}
              serverConfigError={serverConfigError}
              onAdminCodesChange={setAdminRoomCodes}
            />

            <RecentRoomsSection
              storageConfigured={storage?.configured}
              socketStatus={socketStatus}
              serverConfigError={serverConfigError}
              adminRoomCodes={adminRoomCodes}
            />
          </div>

          {/* Colonne droite : Éditeur complet de création */}
          <section
            id="creer"
            className="lg:col-span-7 rounded-2xl bg-white border border-slate-200 p-5 sm:p-6"
          >
            <div className="mb-5">
              <h2 className="text-xl font-bold text-slate-900">Créer une grille</h2>
              <p className="mt-1 text-sm text-slate-600">
                Choisissez la taille (3×3 à 6×6), importez une liste ou un JSON, et lancez la
                salle. Un lien administrateur privé vous sera remis.
              </p>
            </div>

            <GridEditorForm
              mode="create"
              busy={creating}
              disabled={socketStatus !== 'connected' || storage?.configured === false}
              error={createError}
              submitLabel="Créer la salle"
              footerHint={
                storage?.configured
                  ? 'Sauvegarde immédiate sur Google Drive.'
                  : 'Connectez d’abord Google Drive ci-dessus pour enregistrer la salle.'
              }
              onSubmit={handleCreateSubmit}
            />
          </section>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white/80 py-4 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <span>Bingo Live — Grille de bingo multijoueur en temps réel</span>
          <Link
            to="/confidentialite"
            className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-[#1D4ED8] transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Confidentialité et règles
          </Link>
        </div>
      </footer>

      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-2 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="home-settings-title"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl bg-[#F6F7F9] border border-slate-200 shadow-xl flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-white border-b border-slate-200 rounded-t-2xl flex items-center justify-between gap-2 shrink-0">
              <h2 id="home-settings-title" className="text-base font-bold text-slate-900">
                Réglages de cet appareil
              </h2>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Fermer les réglages"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 sm:p-5 overflow-y-auto">
              <DeviceSettingsPanel
                onRequestNotificationPermission={() => {
                  void platform.requestNotificationPermission();
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
