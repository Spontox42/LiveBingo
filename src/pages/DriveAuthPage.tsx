import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, ExternalLink, HardDrive, ShieldCheck } from 'lucide-react';
import {
  consumeOwnerGoogleRedirectResult,
  signInOwnerWithGoogle,
  signInOwnerWithGoogleRedirect,
  signOutOwnerGoogle,
} from '../auth/googleDriveAuth.ts';
import { getServerUrl } from '../lib/urls.ts';

const HANDOFF_ID_RE = /^[A-Za-z0-9_-]{24,64}$/;
const REDIRECT_HANDOFF_KEY = 'bingo_drive_handoff_pending_id';

function readInitialHandoffId(): string {
  if (typeof window === 'undefined') return '';
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const queryParams = new URLSearchParams(window.location.search);
  const fromUrl = (hashParams.get('handoff') || queryParams.get('handoff') || '').trim();
  if (HANDOFF_ID_RE.test(fromUrl)) {
    return fromUrl;
  }
  try {
    const saved = sessionStorage.getItem(REDIRECT_HANDOFF_KEY)?.trim() ?? '';
    if (HANDOFF_ID_RE.test(saved)) {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return '';
}

function clearSavedRedirectHandoffId(): void {
  try {
    sessionStorage.removeItem(REDIRECT_HANDOFF_KEY);
  } catch {
    // ignore
  }
}

export function DriveAuthPage() {
  const [handoffId] = useState<string>(() => readInitialHandoffId());
  const [busy, setBusy] = useState(false);
  const [completedEmail, setCompletedEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apiBase = getServerUrl();

  const returnAppUrl = useMemo(() => {
    if (!handoffId) return 'bingolive://drive-auth';
    return `bingolive://drive-auth?handoff=${encodeURIComponent(handoffId)}`;
  }, [handoffId]);

  const completeHandoff = useCallback(
    async (accessToken: string, fallbackEmail: string | null) => {
      if (!handoffId) {
        setError(
          'Session de connexion absente ou invalide. Relancez la connexion depuis l’application Bingo Live.'
        );
        return;
      }

      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`${apiBase}/api/owner/drive/handoff/complete`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ handoffId }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          owner?: { email?: string | null };
          error?: string;
        };
        if (!res.ok || !data.ok) {
          throw new Error(
            data.error || 'Impossible de transmettre la connexion Google Drive à l’application.'
          );
        }

        clearSavedRedirectHandoffId();
        // Nettoie immédiatement la session locale du navigateur une fois le relais validé côté serveur
        await signOutOwnerGoogle();
        setCompletedEmail(data.owner?.email ?? fallbackEmail ?? 'Compte Google connecté');

        // Tente un retour automatique vers l'application Android via le lien profond bingolive://
        window.setTimeout(() => {
          window.location.href = returnAppUrl;
        }, 250);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Erreur lors de la validation Google Drive.'
        );
      } finally {
        setBusy(false);
      }
    },
    [apiBase, handoffId, returnAppUrl]
  );

  // Gère le retour éventuel d'un flux signInWithRedirect sur navigateur mobile
  useEffect(() => {
    if (!handoffId) return;
    let active = true;
    setBusy(true);
    void consumeOwnerGoogleRedirectResult()
      .then(async (result) => {
        if (!active || !result) return;
        await completeHandoff(result.accessToken, result.user.email);
      })
      .catch((err) => {
        if (!active) return;
        clearSavedRedirectHandoffId();
        setError(
          err instanceof Error
            ? err.message
            : 'La connexion Google a été annulée ou refusée.'
        );
      })
      .finally(() => {
        if (active) setBusy(false);
      });

    return () => {
      active = false;
    };
  }, [handoffId, completeHandoff]);

  const handleSignIn = async () => {
    if (!handoffId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { user, accessToken } = await signInOwnerWithGoogle();
      await completeHandoff(accessToken, user.email);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          // Conserve uniquement l'identifiant de relais non secret le temps de la redirection Google
          sessionStorage.setItem(REDIRECT_HANDOFF_KEY, handoffId);
        } catch {
          // ignore
        }
        await signInOwnerWithGoogleRedirect();
        return;
      }

      setError(
        err instanceof Error
          ? err.message
          : 'La connexion Google a été annulée ou refusée.'
      );
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900 safe-top safe-bottom">
      <header className="bg-white/95 border-b border-slate-200 px-4 py-3">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" />
            Bingo Live
          </Link>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400">
            <HardDrive className="w-3.5 h-3.5" />
            Google Drive
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8">
        <section className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 space-y-5 shadow-sm">
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-slate-900">
              Connexion Google Drive pour l’application Android
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Connectez-vous avec votre compte Google dans votre navigateur, puis revenez dans
              Bingo Live pour choisir ou créer votre dossier de stockage.
            </p>
          </div>

          {!handoffId ? (
            <div
              role="alert"
              className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900 space-y-2"
            >
              <p className="font-semibold">Lien de connexion incomplet ou expiré.</p>
              <p className="text-xs leading-relaxed">
                Ouvrez l’application Android Bingo Live et appuyez sur « Connecter Google Drive »
                pour démarrer une nouvelle session sécurisée.
              </p>
            </div>
          ) : completedEmail ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-emerald-50 border border-emerald-300 px-4 py-3.5 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-emerald-950">Compte Google autorisé</p>
                  <p className="text-xs text-emerald-900">
                    Connecté en tant que <strong>{completedEmail}</strong>. Vous pouvez maintenant
                    choisir votre dossier Drive dans Bingo Live.
                  </p>
                </div>
              </div>

              <a
                href={returnAppUrl}
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] transition-colors inline-flex items-center justify-center gap-2"
              >
                <span>Retourner dans Bingo Live</span>
                <ExternalLink className="w-4 h-4" />
              </a>

              <p className="text-xs text-slate-500 text-center leading-relaxed">
                Si l’application ne s’ouvre pas automatiquement, appuyez sur le bouton ci-dessus ou
                basculez manuellement sur Bingo Live.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <button
                type="button"
                className="gsi-material-button w-full"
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
                    {busy ? 'Connexion en cours…' : 'Sign in with Google'}
                  </span>
                </div>
              </button>

              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-slate-600">
                <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Accès limité aux seuls fichiers et dossiers créés par Bingo Live (portée minimale{' '}
                  <span className="font-mono">drive.file</span>).
                </span>
              </div>
            </div>
          )}

          {error && (
            <p className="text-sm text-red-600 dark:text-red-400 font-medium" role="alert">
              {error}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
