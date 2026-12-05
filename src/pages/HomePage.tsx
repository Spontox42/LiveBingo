import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { normalizeRoomCode, ROOM_CODE_LENGTH } from '../../shared/protocol.ts';
import { DriveOwnerSetup, type ServerStorageStatus } from '../components/DriveOwnerSetup.tsx';
import {
  GridEditorForm,
  type GridEditorSubmitValues,
} from '../components/GridEditorForm.tsx';
import { useSocketConnection } from '../hooks/useSocketConnection.ts';
import { getServerUrl } from '../lib/urls.ts';

export function HomePage() {
  const navigate = useNavigate();
  const { socket, status: socketStatus, connectionError } = useSocketConnection();

  const [storage, setStorage] = useState<ServerStorageStatus | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const apiBase = getServerUrl();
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
  }, []);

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

  const handleCreateSubmit = (values: GridEditorSubmitValues) => {
    if (socketStatus !== 'connected') {
      setCreateError('Connexion au serveur en cours… Réessayez dans un instant.');
      return;
    }

    setCreating(true);
    setCreateError(null);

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
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900">
      {/* Top Bar — Contrat 3 zones */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Bingo Live
          </a>

          <nav className="hidden sm:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#rejoindre"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Rejoindre
            </a>
            <a
              href="#creer"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Créer une grille
            </a>
          </nav>

          <a
            href="#creer"
            className="min-h-[40px] px-4 py-2 rounded-xl bg-[#1D4ED8] text-white text-xs sm:text-sm font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center whitespace-nowrap shrink-0"
          >
            Nouvelle grille
          </a>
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

        {/* Configuration Google Drive propriétaire */}
        <DriveOwnerSetup storage={storage} onStorageUpdated={setStorage} />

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
              </form>
            </section>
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
    </div>
  );
}
