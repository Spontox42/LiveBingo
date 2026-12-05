import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  Folder,
  FolderPlus,
  HardDrive,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import {
  clearOwnerSetupSession,
  createDriveAuthPkcePair,
  getOwnerAccessToken,
  getOwnerSetupEmail,
  initOwnerGoogleAuth,
  onDriveAuthHandoffReturn,
  setOwnerSetupSession,
  signInOwnerWithGoogle,
  signOutOwnerGoogle,
} from '../auth/googleDriveAuth.ts';
import { getServerUrl } from '../lib/urls.ts';
import { platform } from '../platform/index.ts';
import { ConfirmModal } from './ConfirmModal.tsx';

export interface ServerStorageStatus {
  mode: 'drive-env' | 'drive-owner-session' | 'memory-test' | 'unconfigured';
  configured: boolean;
}

interface DriveFolderItem {
  id: string;
  name: string;
  modifiedTime?: string | null;
}

interface DriveRoundTripResult {
  ok: boolean;
  steps: {
    create: boolean;
    read: boolean;
    updateWithEtag: boolean;
    cleanup: boolean;
  };
  message: string;
}

interface PendingNativeHandoff {
  handoffId: string;
  verifier: string;
  authUrl: string;
  expiresAt: number;
}

interface DriveOwnerSetupProps {
  storage: ServerStorageStatus | null;
  onStorageUpdated: (status: ServerStorageStatus) => void;
}

export function DriveOwnerSetup({ storage, onStorageUpdated }: DriveOwnerSetupProps) {
  const [ownerEmail, setOwnerEmail] = useState<string | null>(() => getOwnerSetupEmail());
  const [hasToken, setHasToken] = useState(Boolean(getOwnerAccessToken()));
  const [folders, setFolders] = useState<DriveFolderItem[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [newFolderName, setNewFolderName] = useState('Bingo Live');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<DriveRoundTripResult | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [pendingHandoff, setPendingHandoff] = useState<PendingNativeHandoff | null>(null);

  const claimInFlightRef = useRef(false);

  const [pendingAction, setPendingAction] = useState<
    | { type: 'create-folder'; name: string }
    | { type: 'connect-folder'; folderId: string; folderName: string }
    | { type: 'test-drive' }
    | null
  >(null);

  const apiBase = getServerUrl();

  const loadFolders = useCallback(
    async (token: string) => {
      if (!apiBase) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`${apiBase}/api/owner/drive/folders`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json()) as {
          ok: boolean;
          owner?: { email: string | null };
          folders?: DriveFolderItem[];
          error?: string;
        };
        if (res.status === 401) {
          clearOwnerSetupSession();
          setHasToken(false);
          throw new Error(data.error || 'Session Google Drive expirée. Reconnectez-vous.');
        }
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Impossible de lister les dossiers Google Drive.');
        }
        setOwnerEmail(data.owner?.email ?? null);
        const list = data.folders ?? [];
        setFolders(list);
        if (list.length > 0) {
          const preferred =
            list.find((f) => f.name.toLowerCase().includes('bingo')) ?? list[0];
          setSelectedFolderId(preferred.id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erreur Google Drive.');
      } finally {
        setBusy(false);
      }
    },
    [apiBase]
  );

  // Sur le web, écoute l'état Firebase Auth ; sur Android, recharge si un setupToken est déjà en mémoire
  useEffect(() => {
    const existing = getOwnerAccessToken();
    if (existing && platform.isNative) {
      setHasToken(true);
      setOwnerEmail(getOwnerSetupEmail());
      void loadFolders(existing);
      return;
    }

    return initOwnerGoogleAuth(
      (user, token) => {
        setOwnerEmail(user.email);
        setHasToken(true);
        void loadFolders(token);
      },
      () => {
        setHasToken(Boolean(getOwnerAccessToken()));
      }
    );
  }, [loadFolders]);

  const claimPendingHandoff = useCallback(
    async (handoff: PendingNativeHandoff, silentIfPending = true) => {
      if (!apiBase || claimInFlightRef.current) return;
      if (Date.now() >= handoff.expiresAt) {
        setPendingHandoff(null);
        setError('La session de connexion Google a expiré. Relancez la connexion.');
        return;
      }

      claimInFlightRef.current = true;
      try {
        const res = await fetch(`${apiBase}/api/owner/drive/handoff/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            handoffId: handoff.handoffId,
            verifier: handoff.verifier,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          status?: 'pending' | 'ready';
          setupToken?: string;
          owner?: { email?: string | null };
          error?: string;
        };

        if (res.status === 404 || res.status === 403) {
          setPendingHandoff(null);
          setError(data.error || 'Session de connexion expirée. Relancez la connexion Google.');
          return;
        }
        if (!res.ok || !data.ok) {
          if (!silentIfPending) {
            setError(data.error || 'Impossible de vérifier la connexion Google Drive.');
          }
          return;
        }

        if (data.status === 'ready' && data.setupToken) {
          setPendingHandoff(null);
          const email = data.owner?.email ?? null;
          setOwnerSetupSession(data.setupToken, email);
          setOwnerEmail(email);
          setHasToken(true);
          setExpanded(true);
          await loadFolders(data.setupToken);
        } else if (!silentIfPending) {
          setError(
            'Connexion Google pas encore terminée dans votre navigateur. Terminez la connexion puis réessayez.'
          );
        }
      } catch {
        if (!silentIfPending) {
          setError('Impossible de joindre le serveur pour vérifier la connexion Google.');
        }
      } finally {
        claimInFlightRef.current = false;
      }
    },
    [apiBase, loadFolders]
  );

  // Écoute le retour du navigateur (lien profond bingolive://drive-auth, reprise d'app, et polling doux)
  useEffect(() => {
    if (!pendingHandoff) return;

    const unsubDeepLink = onDriveAuthHandoffReturn((returnedId) => {
      if (returnedId === pendingHandoff.handoffId) {
        void claimPendingHandoff(pendingHandoff, true);
      }
    });

    const unsubLifecycle = platform.onLifecycle({
      onPause: () => {},
      onResume: () => {
        void claimPendingHandoff(pendingHandoff, true);
      },
    });

    const pollId = window.setInterval(() => {
      void claimPendingHandoff(pendingHandoff, true);
    }, 4_000);

    return () => {
      unsubDeepLink();
      unsubLifecycle();
      window.clearInterval(pollId);
    };
  }, [pendingHandoff, claimPendingHandoff]);

  const handleNativeBrowserSignIn = async () => {
    if (!apiBase) {
      setError('Adresse du serveur non configurée.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const { verifier, challenge } = await createDriveAuthPkcePair();
      const res = await fetch(`${apiBase}/api/owner/drive/handoff/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        handoffId?: string;
        expiresInSeconds?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.handoffId) {
        throw new Error(data.error || 'Impossible de démarrer la connexion Google Drive.');
      }

      const authUrl = `${apiBase}/drive-auth#handoff=${encodeURIComponent(data.handoffId)}`;
      const expiresAt = Date.now() + (data.expiresInSeconds ?? 300) * 1000;
      setPendingHandoff({
        handoffId: data.handoffId,
        verifier,
        authUrl,
        expiresAt,
      });

      platform.openExternalUrl(authUrl);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible d’ouvrir le navigateur pour la connexion Google.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSignIn = async () => {
    if (platform.isNative) {
      await handleNativeBrowserSignIn();
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const { user, accessToken } = await signInOwnerWithGoogle();
      setOwnerEmail(user.email);
      setHasToken(true);
      await loadFolders(accessToken);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'La connexion Google a été annulée ou refusée.'
      );
    } finally {
      setBusy(false);
    }
  };

  const executeCreateFolder = async (folderName: string) => {
    const token = getOwnerAccessToken();
    if (!token) {
      setError('Reconnectez-vous avec Google pour continuer.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/api/owner/drive/folders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: folderName }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        folder?: DriveFolderItem;
        error?: string;
      };
      if (res.status === 401) {
        clearOwnerSetupSession();
        setHasToken(false);
      }
      if (!res.ok || !data.ok || !data.folder) {
        throw new Error(data.error || 'Création du dossier échouée.');
      }
      setFolders((prev) => [data.folder!, ...prev]);
      setSelectedFolderId(data.folder.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création du dossier.');
    } finally {
      setBusy(false);
    }
  };

  const executeConnectFolder = async (folderId: string) => {
    const token = getOwnerAccessToken();
    if (!token) {
      setError('Reconnectez-vous avec Google pour continuer.');
      return;
    }
    setBusy(true);
    setError(null);
    setVerification(null);
    try {
      const res = await fetch(`${apiBase}/api/owner/drive/connect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ folderId }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        storage?: ServerStorageStatus;
        verification?: DriveRoundTripResult;
        error?: string;
      };
      if (res.status === 401) {
        clearOwnerSetupSession();
        setHasToken(false);
      }
      if (data.verification) {
        setVerification(data.verification);
      }
      if (!res.ok || !data.ok || !data.storage) {
        throw new Error(data.error || 'Connexion au dossier Drive échouée.');
      }
      onStorageUpdated(data.storage);
      setExpanded(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de la connexion Drive.');
    } finally {
      setBusy(false);
    }
  };

  const executeDriveTest = async () => {
    const token = getOwnerAccessToken();
    setBusy(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(`${apiBase}/api/owner/drive/test`, {
        method: 'POST',
        headers,
      });
      const data = (await res.json()) as {
        ok: boolean;
        verification?: DriveRoundTripResult;
        error?: string;
      };
      if (res.status === 401) {
        clearOwnerSetupSession();
        setHasToken(false);
      }
      if (data.verification) {
        setVerification(data.verification);
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Le test Google Drive a échoué.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de test Drive.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    const token = getOwnerAccessToken();
    setBusy(true);
    setError(null);
    setPendingHandoff(null);
    try {
      if (token) {
        const res = await fetch(`${apiBase}/api/owner/drive/disconnect`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json()) as { ok: boolean; storage?: ServerStorageStatus };
        if (data.ok && data.storage) {
          onStorageUpdated(data.storage);
        }
      }
      await signOutOwnerGoogle();
      setHasToken(false);
      setFolders([]);
      setSelectedFolderId('');
      setVerification(null);
      setOwnerEmail(null);
    } catch {
      // ignore
    } finally {
      setBusy(false);
    }
  };

  if (storage?.mode === 'drive-env') {
    return (
      <div
        id="drive-setup"
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-4 py-3 flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300">
          <HardDrive className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span className="font-medium text-slate-900 dark:text-slate-100">
            Stockage Google Drive serveur actif
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
            ·
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            Aucun compte requis pour les joueurs
          </span>
        </div>
      </div>
    );
  }

  if (storage?.configured && !expanded) {
    return (
      <div
        id="drive-setup"
        className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700 dark:text-slate-300 min-w-0">
          <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            Google Drive connecté (portée minimale drive.file)
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPendingAction({ type: 'test-drive' })}
            disabled={busy}
            className="min-h-[40px] px-3 py-1.5 text-xs font-semibold text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            Vérifier Drive
          </button>
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="min-h-[40px] px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline whitespace-nowrap"
          >
            Changer de dossier
          </button>
        </div>

        {verification && (
          <p
            className={`w-full text-xs ${
              verification.ok
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {verification.message}
          </p>
        )}

        <ConfirmModal
          open={pendingAction?.type === 'test-drive'}
          title="Tester l’écriture sur Google Drive ?"
          description="Un fichier temporaire de diagnostic sera créé, relu, mis à jour (avec contrôle If-Match / ETag) puis supprimé dans votre dossier Google Drive."
          confirmLabel="Lancer le test"
          busy={busy}
          onCancel={() => setPendingAction(null)}
          onConfirm={() => {
            setPendingAction(null);
            void executeDriveTest();
          }}
        />
      </div>
    );
  }

  const selectedFolder = folders.find((f) => f.id === selectedFolderId);

  return (
    <section
      id="drive-setup"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 scroll-mt-20"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Stockage Google Drive (Propriétaire)
          </h2>
          <p className="mt-1 text-sm text-slate-600 leading-relaxed max-w-2xl">
            Les grilles sont enregistrées dans votre Google Drive (un fichier{' '}
            <span className="font-mono text-xs text-slate-800">room-&#123;code&#125;.json</span>{' '}
            par salle). Une fois connecté, les joueurs rejoignent sans aucun compte Google.
          </p>
        </div>
        {storage?.configured && (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="min-h-[40px] px-3 text-xs font-semibold text-slate-600 hover:text-slate-900"
          >
            Fermer
          </button>
        )}
      </div>

      {!hasToken ? (
        <div className="mt-4 space-y-3">
          {pendingHandoff ? (
            <div className="rounded-xl bg-blue-50 border border-blue-200 p-4 space-y-3">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-blue-950">
                  Connexion Google ouverte dans votre navigateur…
                </p>
                <p className="text-xs text-blue-900 leading-relaxed">
                  Connectez-vous avec votre compte Google dans Chrome, puis revenez dans Bingo Live
                  pour choisir ou créer votre dossier Drive.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void claimPendingHandoff(pendingHandoff, false)}
                  disabled={busy}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#1D4ED8] text-white text-xs font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Vérifier la connexion
                </button>
                <button
                  type="button"
                  onClick={() => platform.openExternalUrl(pendingHandoff.authUrl)}
                  className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Réouvrir le navigateur
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingHandoff(null);
                    setError(null);
                  }}
                  className="min-h-[40px] px-3 rounded-xl text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  Annuler
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="gsi-material-button"
                onClick={() => void handleSignIn()}
                disabled={busy}
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon" aria-hidden="true">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: 'block' }}
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {busy ? 'Connexion…' : 'Sign in with Google'}
                  </span>
                </div>
              </button>

              <span className="text-xs text-slate-500">
                {platform.isNative
                  ? 'La connexion Google s’ouvre dans votre navigateur sécurisé, puis vous sélectionnez votre dossier ici.'
                  : (
                    <>
                      Ou configurez{' '}
                      <span className="font-mono">
                        GOOGLE_CLIENT_ID / SECRET / REFRESH_TOKEN / FOLDER_ID
                      </span>{' '}
                      sur le serveur.
                    </>
                  )}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pb-3 border-b border-slate-100">
            <span>
              Connecté en tant que{' '}
              <strong className="text-slate-900">{ownerEmail ?? 'Propriétaire'}</strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const token = getOwnerAccessToken();
                  if (token) void loadFolders(token);
                }}
                disabled={busy}
                className="min-h-[36px] px-2.5 inline-flex items-center gap-1.5 rounded-lg text-slate-600 hover:bg-slate-100 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Actualiser
              </button>
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                disabled={busy}
                className="min-h-[36px] px-2.5 inline-flex items-center gap-1.5 rounded-lg text-slate-600 hover:text-red-700 hover:bg-red-50 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                Déconnecter
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label
                htmlFor="drive-folder-select"
                className="block text-sm font-semibold text-slate-800"
              >
                Choisir un dossier Drive existant
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Folder className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    id="drive-folder-select"
                    value={selectedFolderId}
                    onChange={(e) => setSelectedFolderId(e.target.value)}
                    disabled={busy || folders.length === 0}
                    className="w-full min-h-[44px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  >
                    {folders.length === 0 ? (
                      <option value="">Aucun dossier trouvé</option>
                    ) : (
                      folders.map((folder) => (
                        <option key={folder.id} value={folder.id}>
                          {folder.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={busy || !selectedFolderId}
                  onClick={() => {
                    if (!selectedFolderId) return;
                    setPendingAction({
                      type: 'connect-folder',
                      folderId: selectedFolderId,
                      folderName: selectedFolder?.name ?? selectedFolderId,
                    });
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  Connecter et tester
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="new-drive-folder"
                className="block text-sm font-semibold text-slate-800"
              >
                Ou créer un nouveau dossier
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  id="new-drive-folder"
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  maxLength={80}
                  placeholder="Bingo Live"
                  className="flex-1 min-h-[44px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
                <button
                  type="button"
                  disabled={busy || newFolderName.trim().length < 1}
                  onClick={() =>
                    setPendingAction({
                      type: 'create-folder',
                      name: newFolderName.trim(),
                    })
                  }
                  className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-800 hover:bg-slate-100 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  <FolderPlus className="w-4 h-4" />
                  Créer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400 font-medium" role="alert">
          {error}
        </p>
      )}

      {verification && (
        <div
          className={`mt-3 text-xs font-medium ${
            verification.ok
              ? 'text-emerald-700 dark:text-emerald-400'
              : 'text-red-600 dark:text-red-400'
          }`}
        >
          {verification.message}
        </div>
      )}

      <ConfirmModal
        open={pendingAction?.type === 'create-folder'}
        title="Créer ce dossier sur Google Drive ?"
        description={
          pendingAction?.type === 'create-folder'
            ? `Un nouveau dossier nommé « ${pendingAction.name} » sera créé à la racine de votre Google Drive.`
            : ''
        }
        confirmLabel="Créer le dossier"
        busy={busy}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => {
          if (pendingAction?.type === 'create-folder') {
            const name = pendingAction.name;
            setPendingAction(null);
            void executeCreateFolder(name);
          }
        }}
      />

      <ConfirmModal
        open={pendingAction?.type === 'connect-folder'}
        title="Connecter et tester ce dossier Drive ?"
        description={
          pendingAction?.type === 'connect-folder'
            ? `Le serveur enregistrera les grilles dans le dossier « ${pendingAction.folderName} » et exécutera immédiatement un test d'écriture, lecture, mise à jour (If-Match / ETag) et suppression d'un fichier temporaire.`
            : ''
        }
        confirmLabel="Autoriser et tester"
        busy={busy}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => {
          if (pendingAction?.type === 'connect-folder') {
            const id = pendingAction.folderId;
            setPendingAction(null);
            void executeConnectFolder(id);
          }
        }}
      />
    </section>
  );
}
