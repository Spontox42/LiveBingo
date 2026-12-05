import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createBingoServer } from './server/createApp.ts';
import { DriveRoomStore } from './server/storage/drive.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  // Production et développement utilisent toujours DriveRoomStore (jamais MemoryRoomStore)
  const store = new DriveRoomStore();

  const { app, httpServer } = createBingoServer({
    store,
    allowedOrigins: process.env.ALLOWED_ORIGINS,
    appUrl: process.env.APP_URL,
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Client build introuvable. Lancez npm run build:client.');
      }
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    const status = store.getStatus();
    console.log(`[Bingo Live] Serveur démarré sur http://0.0.0.0:${port} (mode=${status.mode})`);
    if (status.mode === 'drive-env') {
      void store.testRoundTrip().then((check) => {
        if (check.ok) {
          console.log('[Bingo Live] Vérification Google Drive au démarrage : OK');
        } else {
          console.error(`[Bingo Live] Échec vérification Google Drive : ${check.message}`);
        }
      });
    }
  });
}

startServer().catch((err) => {
  console.error('[Bingo Live] Erreur fatale au démarrage :', err);
  process.exit(1);
});
