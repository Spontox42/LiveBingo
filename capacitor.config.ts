import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.bingolive.android',
  appName: 'Bingo Live',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
