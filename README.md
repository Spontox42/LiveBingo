# Bingo Live

Application web mobile-first en français permettant à plusieurs joueurs de cocher en temps réel une même grille de bingo 5×5 personnalisée.

## Architecture (Étape 1)

- **Client** : React + TypeScript + Tailwind CSS, routeur SPA avec `basename = import.meta.env.BASE_URL` (compatible GitHub Pages sous un sous-chemin et futur empaquetage Capacitor/Android).
- **Serveur** : Node + Express + Socket.IO (`transports: ['websocket']` uniquement), autoritaire avec verrou asynchrone par salle, horodatage UTC ISO 8601 serveur et resynchronisation complète à la reconnexion.
- **Stockage** : interface `RoomStore` implémentée par :
  - `server/storage/drive.ts` (production) : Google Drive API v3 (`room-{code}.json` dans `GOOGLE_DRIVE_FOLDER_ID`, `appProperties { roomCode, status, lastActivityAt }`, contrôle optimiste `If-Match` / ETag). Aucun compte Google requis pour les joueurs.
  - `server/storage/memory.ts` : réservé uniquement aux tests automatisés (`npm test`).
- **Abstraction plateforme** : `src/platform/index.ts` isole Wake Lock, vibrations, partage, presse-papiers, notifications, scan QR, liens externes et bouton retour pour l'étape 7 (Capacitor).
- **Protocole** : documenté dans [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Variables d'environnement

Copiez `.env.example` vers `.env` (ne commitez jamais `.env`) :

### Serveur

| Variable | Description |
| --- | --- |
| `PORT` | Port d'écoute HTTP/WebSocket (défaut `3000`). |
| `ALLOWED_ORIGINS` | Liste d'origines supplémentaires autorisées pour Socket.IO et l'API REST, séparées par des virgules et vérifiées via l'en-tête HTTP `Origin` (en plus de l'origine propre du serveur). Exemple : `https://mon-user.github.io,capacitor://localhost,http://localhost`. |
| `GOOGLE_CLIENT_ID` | ID client OAuth2 Google du propriétaire (serveur uniquement). |
| `GOOGLE_CLIENT_SECRET` | Secret client OAuth2 Google du propriétaire (serveur uniquement). |
| `GOOGLE_REFRESH_TOKEN` | Refresh token OAuth2 du propriétaire avec accès Drive (serveur uniquement). |
| `GOOGLE_DRIVE_FOLDER_ID` | ID du dossier Google Drive où sont stockés les fichiers `room-{code}.json`. |
| `TEST_DRIVE_FOLDER_ID` | *(Optionnel)* Dossier dédié permettant d'activer le test d'intégration Google Drive réel dans `npm test`. |

> **Mode prévisualisation AI Studio** : si les 4 variables Google Drive ne sont pas encore injectées dans le serveur, le propriétaire peut connecter son compte Google Drive directement depuis le bandeau « Stockage Google Drive (Propriétaire) » sur la page d'accueil afin de sélectionner/créer un dossier et vérifier l'écriture Drive. Les joueurs continuent d'entrer sans aucun compte Google.

### Client (Vite)

| Variable | Description |
| --- | --- |
| `VITE_SERVER_URL` | Adresse du serveur Socket.IO (ex. URL Cloud Run). Si vide, utilise `window.location.origin`. |
| `VITE_PUBLIC_URL` | URL publique utilisée pour construire les liens partagés `/r/{code}` (ex. `https://mon-user.github.io/bingo-live`). Si vide, utilise `window.location.origin + import.meta.env.BASE_URL`. |

## Commandes

```bash
npm run dev          # Démarre le serveur Express + Socket.IO + Vite en mode dev (port 3000)
npm run build        # Compile le client dans dist/
npm run build:client # Alias vite build (sortie dans dist/)
npm run typecheck    # Vérification TypeScript complète (tsc --noEmit)
npm test             # Exécute les tests automatisés sur MemoryRoomStore (sans identifiants Drive)
npm start            # Démarre le serveur en production (node server.ts)
```
