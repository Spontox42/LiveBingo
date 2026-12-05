import type { CapacitorConfig } from '@capacitor/cli';

// Wraps the web build (dist/) into the Android app. The Android project itself
// is generated in CI (`npx cap add android`) and patched by scripts/patch-android.py.
const config: CapacitorConfig = {
  appId: 'app.bingolive.android',
  appName: 'Bingo Live',
  webDir: 'dist',
  server: {
    // Page origin becomes https://localhost: it must be listed in the server's ALLOWED_ORIGINS.
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    SplashScreen: { launchShowDuration: 800, backgroundColor: '#111827' },
  },
};

export default config;
