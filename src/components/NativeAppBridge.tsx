import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { notifyDriveAuthHandoffReturn } from '../auth/googleDriveAuth.ts';
import { useDevicePreferences } from '../context/PreferencesContext.tsx';
import { useSocketConnection } from '../hooks/useSocketConnection.ts';
import { parseBingoLink, parseDriveAuthDeepLink } from '../lib/deepLinks.ts';
import { platform } from '../platform/index.ts';
import { ServerConfigErrorScreen, UpdateRequiredScreen } from './UpdateRequiredScreen.tsx';

const DOUBLE_BACK_EXIT_MS = 2_000;

/**
 * Pont natif global monté sous <BrowserRouter> :
 * - Masque le splash screen au premier rendu
 * - Synchronise la couleur de la barre d'état Android avec le thème actif
 * - Écoute les liens profonds (démarrage à froid getLaunchUrl + appUrlOpen)
 * - Gère le bouton retour matériel Android (navigation arrière, double appui sous 2 s sur l'accueil)
 * - Affiche l'écran bloquant "Mettez l'application à jour" ou l'erreur VITE_SERVER_URL manquant
 */
export function NativeAppBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  const { resolvedTheme } = useDevicePreferences();
  const { outdatedClient, serverConfigError } = useSocketConnection();

  const [exitToastVisible, setExitToastVisible] = useState(false);
  const lastBackPressRef = useRef<number>(0);
  const exitToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locationPathRef = useRef<string>(location.pathname);

  locationPathRef.current = location.pathname;

  // 1. Masque le SplashScreen natif dès le montage React
  useEffect(() => {
    void platform.hideSplashScreen();
  }, []);

  // 2. Synchronise la barre d'état Android avec le thème clair / sombre actif
  useEffect(() => {
    void platform.setStatusBarTheme(resolvedTheme);
  }, [resolvedTheme]);

  // 3. Liens profonds Android : démarrage à froid (getLaunchUrl) + à chaud (appUrlOpen)
  useEffect(() => {
    if (!platform.isNative) return;

    const handleDeepLink = (rawUrl: string) => {
      const driveAuth = parseDriveAuthDeepLink(rawUrl);
      if (driveAuth) {
        notifyDriveAuthHandoffReturn(driveAuth.handoffId);
        if (locationPathRef.current !== '/') {
          navigate('/', { replace: true });
        }
        return;
      }

      const parsed = parseBingoLink(rawUrl);
      if (!parsed) return;
      navigate(parsed.targetPath);
    };

    let cancelled = false;
    void platform.getLaunchUrl().then((url) => {
      if (!cancelled && url) {
        handleDeepLink(url);
      }
    });

    const unsubscribe = platform.onAppUrlOpen((url) => {
      if (!cancelled) {
        handleDeepLink(url);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [navigate]);

  // 4. Bouton retour matériel Android
  useEffect(() => {
    if (!platform.isNative) return;

    const unsubscribe = platform.onBackButton(({ canGoBack }) => {
      const currentPath = locationPathRef.current;
      const isHome = currentPath === '/' || currentPath === '';

      if (!isHome) {
        if (canGoBack && window.history.length > 1) {
          navigate(-1);
        } else {
          navigate('/', { replace: true });
        }
        return;
      }

      // Sur l'accueil : un second appui sous 2 s quitte proprement l'application
      const now = Date.now();
      if (now - lastBackPressRef.current <= DOUBLE_BACK_EXIT_MS) {
        lastBackPressRef.current = 0;
        setExitToastVisible(false);
        platform.exitApp();
        return;
      }

      lastBackPressRef.current = now;
      setExitToastVisible(true);
      if (exitToastTimerRef.current) {
        clearTimeout(exitToastTimerRef.current);
      }
      exitToastTimerRef.current = setTimeout(() => {
        setExitToastVisible(false);
        lastBackPressRef.current = 0;
      }, DOUBLE_BACK_EXIT_MS);
    });

    return () => {
      unsubscribe();
      if (exitToastTimerRef.current) {
        clearTimeout(exitToastTimerRef.current);
      }
    };
  }, [navigate]);

  return (
    <>
      {outdatedClient && <UpdateRequiredScreen />}
      {!outdatedClient && serverConfigError && (
        <ServerConfigErrorScreen message={serverConfigError} />
      )}
      {exitToastVisible && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[90] px-4 py-2.5 rounded-xl bg-slate-900/95 text-white text-sm font-medium shadow-lg pointer-events-none whitespace-nowrap"
        >
          Appuyez encore pour quitter
        </div>
      )}
    </>
  );
}
