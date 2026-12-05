import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

/**
 * Portée minimale Google Drive (principe du moindre privilège) :
 * accès strictement limité aux fichiers et dossiers créés par Bingo Live.
 */
export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
] as const;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_DRIVE_SCOPES) {
  provider.addScope(scope);
}

let isSigningIn = false;
// Jeton OAuth web conservé strictement en mémoire vive (jamais en localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
// Jeton de session de configuration serveur (Android) conservé strictement en mémoire vive
let cachedSetupToken: string | null = null;
let cachedSetupEmail: string | null = null;

type HandoffReturnListener = (handoffId: string) => void;
const handoffReturnListeners = new Set<HandoffReturnListener>();
let lastReturnedHandoff: { id: string; at: number } | null = null;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Génère une paire PKCE S256 (verifier conservé en mémoire vive, challenge envoyé au serveur).
 */
export async function createDriveAuthPkcePair(): Promise<{
  verifier: string;
  challenge: string;
}> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const verifier = bytesToBase64Url(randomBytes);
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const challenge = bytesToBase64Url(new Uint8Array(digest));
  return { verifier, challenge };
}

export function notifyDriveAuthHandoffReturn(handoffId: string): void {
  lastReturnedHandoff = { id: handoffId, at: Date.now() };
  for (const listener of handoffReturnListeners) {
    listener(handoffId);
  }
}

export function onDriveAuthHandoffReturn(listener: HandoffReturnListener): () => void {
  handoffReturnListeners.add(listener);
  if (lastReturnedHandoff && Date.now() - lastReturnedHandoff.at <= 30_000) {
    const id = lastReturnedHandoff.id;
    lastReturnedHandoff = null;
    queueMicrotask(() => listener(id));
  }
  return () => {
    handoffReturnListeners.delete(listener);
  };
}

export function initOwnerGoogleAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthCleared?: () => void
): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn && !cachedSetupToken) {
        cachedAccessToken = null;
        onAuthCleared?.();
      }
    } else if (!cachedSetupToken) {
      cachedAccessToken = null;
      onAuthCleared?.();
    }
  });
}

export async function signInOwnerWithGoogle(): Promise<{ user: User; accessToken: string }> {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Impossible de récupérer le jeton Google Drive.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function signInOwnerWithGoogleRedirect(): Promise<void> {
  isSigningIn = true;
  try {
    await signInWithRedirect(auth, provider);
  } finally {
    isSigningIn = false;
  }
}

export async function consumeOwnerGoogleRedirectResult(): Promise<{
  user: User;
  accessToken: string;
} | null> {
  const result = await getRedirectResult(auth);
  if (!result) return null;
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    return null;
  }
  cachedAccessToken = credential.accessToken;
  return { user: result.user, accessToken: cachedAccessToken };
}

export function setOwnerSetupSession(setupToken: string, email: string | null): void {
  cachedSetupToken = setupToken;
  cachedSetupEmail = email;
}

export function getOwnerSetupEmail(): string | null {
  return cachedSetupEmail;
}

export function clearOwnerSetupSession(): void {
  cachedSetupToken = null;
  cachedSetupEmail = null;
}

export function getOwnerAccessToken(): string | null {
  return cachedAccessToken ?? cachedSetupToken;
}

export async function signOutOwnerGoogle(): Promise<void> {
  cachedAccessToken = null;
  cachedSetupToken = null;
  cachedSetupEmail = null;
  try {
    await auth.signOut();
  } catch {
    // ignore if auth session wasn't initialized locally (e.g. Android setup token only)
  }
}
