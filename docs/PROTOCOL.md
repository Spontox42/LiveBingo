# Protocole Socket.IO — Bingo Live

Ce document décrit de façon exhaustive les événements temps réel échangés entre le client et le serveur **Bingo Live**. Il est mis à jour à chaque étape du projet.

## Version du protocole

- Constante partagée (`shared/protocol.ts`) : `PROTOCOL_VERSION = 5`
- Version minimale acceptée par le serveur : `MIN_PROTOCOL_VERSION = 5`
- Transport autorisé : **`transports: ['websocket']` uniquement** (aucun repli HTTP long-polling).

### Handshake de connexion

À la connexion, le client transmet obligatoirement la version dans `auth` :

```ts
io(SERVER_URL, {
  transports: ['websocket'],
  auth: {
    protocolVersion: PROTOCOL_VERSION,
  },
});
```

- **Origine** : le serveur vérifie l'en-tête HTTP `Origin` (origine propre du serveur ou liste `ALLOWED_ORIGINS`). Toute origine non autorisée est rejetée avant l'établissement de la connexion.
- **Compatibilité** : si `auth.protocolVersion` est absent, invalide ou `< MIN_PROTOCOL_VERSION`, le serveur refuse la connexion avec l'erreur exacte :
  > `"Mettez l'application à jour"`

---

## Format des réponses (Acknowledgements)

Chaque événement `Client -> Serveur` accepte un callback d'accusé de réception respectant l'union discriminée suivante :

```ts
// Succès
{ ok: true, ...data }

// Erreur
{
  ok: false,
  code: ProtocolErrorCode,
  error: string,
  meta?: Record<string, string>
}
```

### Codes d'erreur (`ProtocolErrorCode`)

| Code | Signification |
| --- | --- |
| `OUTDATED_CLIENT` | Version de protocole client inférieure à `MIN_PROTOCOL_VERSION` |
| `STORAGE_NOT_CONFIGURED` | Google Drive non configuré sur le serveur |
| `STORAGE_ERROR` | Erreur d'accès à l'API Google Drive |
| `STORAGE_CONFLICT` | Conflit optimiste ETag (HTTP 412) persistant après réessai |
| `ROOM_NOT_FOUND` | Aucune salle trouvée pour le code demandé |
| `INVALID_PAYLOAD` | Charge utile invalide (code, titre, description, taille 3–6, cases, pseudo, couleur, règles, chrono) |
| `PSEUDO_TAKEN` | Pseudo déjà utilisé dans la salle (insensible à la casse) |
| `PLAYER_NOT_FOUND` | Joueur non inscrit dans cette salle |
| `UNAUTHORIZED_PLAYER` | `playerSecret` ne correspond pas au `secretHash` enregistré |
| `UNAUTHORIZED_ADMIN` | `adminKey` absente ou ne correspondant pas à `adminKeyHash` |
| `PLAYER_EXCLUDED` | Joueur exclu de la salle par l'administrateur |
| `ROOM_FULL` | Capacité maximale `maxPlayers` atteinte |
| `INVALID_PASSWORD` | Mot de passe de salle incorrect |
| `CELL_FREE_CENTER` | Tentative de cocher/annuler la case centrale libre |
| `CELL_ALREADY_CLAIMED` | Case déjà cochée en mode exclusif (`"Trop tard, {pseudo} a été plus rapide"`) |
| `CELL_PENDING_APPROVAL` | Case en attente d'accord admin en mode exclusif |
| `CELL_NOT_CLAIMED_BY_YOU` | Validation ciblée introuvable sur cette case |
| `CANCEL_NOT_ALLOWED` | Annulation interdite par la politique `cancelPolicy` de la salle |
| `COOLDOWN_ACTIVE` | Délai minimal `claimCooldownSeconds` entre deux validations non écoulé (`meta.remainingSeconds`) |
| `CLAIM_NOT_FOUND` | Aucune validation (ou demande en attente) correspondante |
| `CONFIRMATION_REQUIRED` | Modification de texte sur une case déjà validée sans `confirmClearClaims: true` |
| `ROOM_NOT_ACTIVE` | La salle n'est pas dans l'état `active` (`waiting`, `paused` ou `finished`) |
| `RATE_LIMITED` | Fréquence maximale dépassée (ex. réactions emoji limitées à 1 par seconde par joueur) |

---

## Événements Client -> Serveur (Étapes 1, 2 & 3)

### 1. `room:create`
Crée une nouvelle salle (3×3 à 6×6), génère un code à 6 caractères et une clé administrateur aléatoire (seul `adminKeyHash` est persisté). Le mot de passe facultatif n'est stocké que sous forme hachée (`passwordHash`).

- **Charge utile** :
  ```ts
  {
    title: string;                                  // 1 à 80 caractères
    description?: string;                           // 0 à 280 caractères
    size?: 3 | 4 | 5 | 6;                           // défaut 5
    freeCenter?: boolean;                           // tailles impaires uniquement (3, 5)
    cells: Array<{ text: string; emoji?: string }>; // exactement size * size entrées
    pool?: Array<{ text: string; emoji?: string }>; // réserve de propositions (jusqu'à 250)
    maxPlayers?: number | null;                     // null (illimité) ou 2..200
    password?: string | null;                       // facultatif, 1..64 caractères
    initialStatus?: 'waiting' | 'active' | 'paused' | 'finished'; // défaut 'active'
  }
  ```
- **Réponse (succès)** : `{ ok: true, code: string, adminKey: string, room: PublicRoomState }`
- **Erreurs possibles** : `STORAGE_NOT_CONFIGURED`, `INVALID_PAYLOAD`, `STORAGE_ERROR`

### 2. `room:inspect`
Charge l'état public d'une salle (avec `settings`, `timer`, `hasPassword`, `description`, `pool`, sans aucun hash) et vérifie si l'appareil courant est connu et/ou administrateur.

- **Charge utile** : `{ code: string; playerId?: string; playerSecret?: string; adminKey?: string }`
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState, knownPlayer: PublicPlayer | null, isAdmin: boolean }`
- **Erreurs possibles** : `STORAGE_NOT_CONFIGURED`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `STORAGE_ERROR`

### 3. `room:join`
Inscrit un nouveau joueur (vérification mot de passe si `hasPassword`, capacité `maxPlayers`, unicité insensible à la casse du pseudo) ou connecte directement un appareil déjà connu non exclu.

- **Charge utile** :
  ```ts
  {
    code: string;
    playerId: string;
    playerSecret: string;
    pseudo?: string;
    color?: string;
    adminKey?: string;
    password?: string; // requis pour un nouveau joueur non admin si hasPassword = true
  }
  ```
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState, self: PublicPlayer, isAdmin: boolean }`
- **Effets de bord** : diffuse `player:updated` aux autres membres et `room:presence` à toute la salle.
- **Erreurs possibles** : `STORAGE_NOT_CONFIGURED`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `PLAYER_EXCLUDED`, `INVALID_PASSWORD`, `ROOM_FULL`, `UNAUTHORIZED_PLAYER`, `PSEUDO_TAKEN`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 4. `player:update`
Modifie le pseudo et/ou la couleur du joueur courant.

- **Charge utile** : `{ code: string; playerId: string; playerSecret: string; pseudo: string; color: string }`
- **Réponse (succès)** : `{ ok: true, player: PublicPlayer }`
- **Erreurs possibles** : `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `PLAYER_NOT_FOUND`, `PLAYER_EXCLUDED`, `UNAUTHORIZED_PLAYER`, `PSEUDO_TAKEN`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 5. `cell:claim`
Valide une case selon les règles serveur de la salle :
- Refuse si `status !== 'active'`.
- Applique le délai minimal `claimCooldownSeconds`.
- En mode `exclusive` (défaut) : refuse si un autre joueur a déjà validé (`CELL_ALREADY_CLAIMED`) ou est en attente (`CELL_PENDING_APPROVAL`).
- En mode `shared` : autorise plusieurs joueurs sur la même case avec horodatage serveur individuel.
- Si `requireAdminApproval: true` : enregistre `status: 'pending'` et renvoie `pendingApproval: true`.
- Sérialisé par verrou asynchrone par salle + contrôle optimiste `If-Match`.

- **Charge utile** : `{ code: string; playerId: string; playerSecret: string; round: number; cellIndex: number }`
- **Réponse (succès)** : `{ ok: true, cellIndex: number, claim: { playerId: string, at: string, status?: 'approved' | 'pending' }, pendingApproval: boolean }`
- **Effets de bord** : diffuse `cell:updated` à toute la salle.
- **Erreurs possibles** : `CELL_ALREADY_CLAIMED`, `CELL_PENDING_APPROVAL`, `COOLDOWN_ACTIVE`, `CELL_FREE_CENTER`, `PLAYER_EXCLUDED`, `ROOM_NOT_ACTIVE`, `ROOM_NOT_FOUND`, `PLAYER_NOT_FOUND`, `UNAUTHORIZED_PLAYER`, `INVALID_PAYLOAD`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 6. `cell:unclaim`
Annule une validation selon `settings.cancelPolicy` (`author_and_admin`, `admin_only` ou `everyone`). Les points et motifs sont recalculés côté client et serveur.

- **Charge utile** :
  ```ts
  {
    code: string;
    playerId: string;
    playerSecret: string;
    round: number;
    cellIndex: number;
    targetPlayerId?: string; // optionnel : joueur dont on retire la validation
    adminKey?: string;       // requis si admin_only ou retrait d'un tiers en mode author_and_admin
  }
  ```
- **Réponse (succès)** : `{ ok: true, cellIndex: number, removedPlayerId: string }`
- **Effets de bord** : diffuse `cell:updated` à toute la salle.
- **Erreurs possibles** : `CANCEL_NOT_ALLOWED`, `CLAIM_NOT_FOUND`, `CELL_NOT_CLAIMED_BY_YOU`, `CELL_FREE_CENTER`, `PLAYER_EXCLUDED`, `ROOM_NOT_ACTIVE`, `ROOM_NOT_FOUND`, `PLAYER_NOT_FOUND`, `UNAUTHORIZED_PLAYER`, `INVALID_PAYLOAD`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 7. `presence:ping`
Battement de présence éphémère envoyé toutes les **60 secondes** (`PRESENCE_PING_INTERVAL_MS = 60_000`, mémoire serveur uniquement, **aucune écriture Drive immédiate**). Un joueur est considéré actif s'il est connecté ou si son dernier signal date de moins de **2 minutes** (`PRESENCE_ACTIVE_WINDOW_MS = 120_000`).

- **Charge utile** : `{ code: string; playerId: string }`
- **Réponse (succès)** : `{ ok: true, serverTime: string }`
- **Effets de bord** : met à jour `lastSeenAt` en mémoire et diffuse `room:presence` avec `lastSeenByPlayerId`.

### 8. `room:resync`
Resynchronisation complète après reconnexion automatique.

- **Charge utile** : `{ code: string; playerId: string; playerSecret: string }`
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }`
- **Erreurs possibles** : `STORAGE_NOT_CONFIGURED`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `PLAYER_EXCLUDED`, `UNAUTHORIZED_PLAYER`, `STORAGE_ERROR`

### 9. `reaction:send` *(Étape 4)*
Envoie une réaction emoji éphémère à tous les membres de la salle (**aucune écriture Drive**, limite stricte de **1 réaction par seconde** par joueur via `REACTION_COOLDOWN_MS = 1_000`).

- **Charge utile** :
  ```ts
  {
    code: string;
    playerId: string;
    playerSecret: string;
    emoji: '👏' | '🔥' | '😂' | '😱' | '🎉' | '👀';
  }
  ```
- **Réponse (succès)** : `{ ok: true }`
- **Effets de bord** : diffuse `reaction:received` à toute la salle.
- **Erreurs possibles** : `RATE_LIMITED`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `PLAYER_NOT_FOUND`, `PLAYER_EXCLUDED`, `UNAUTHORIZED_PLAYER`

### 10. `room:watch` *(Étape 5 — Mode TV lecture seule)*
Abonne un écran TV (`/r/{code}/tv`) aux mises à jour temps réel d'une salle (`room:state`, `cell:updated`, `player:updated`, `room:presence`, `reaction:received`) **sans jamais s'inscrire ni être compté comme joueur**, et **sans aucune écriture Google Drive**.

- **Charge utile** : `{ code: string }`
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }`
- **Erreurs possibles** : `STORAGE_NOT_CONFIGURED`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `STORAGE_ERROR`

### 11. `room:leave` *(Étape 5)*
Quitte explicitement le canal temps réel `room:{code}` (utilisé lors de « Quitter la salle et effacer mes données » ou en quittant le mode TV). Si le socket appartenait à un joueur connecté, met immédiatement à jour sa présence hors ligne et diffuse `room:presence` (aucune écriture Drive).

- **Charge utile** : `{ code: string }`
- **Réponse (succès)** : `{ ok: true, left: true }`

---

## Événements Admin Client -> Serveur (Étapes 2 & 3)

> **Sécurité** : toutes les actions ci-dessous vérifient obligatoirement `adminKey` contre `room.adminKeyHash` côté serveur (rejet immédiat `UNAUTHORIZED_ADMIN` en cas d'échec).

### 9. `room:update_meta`
Modifie le titre, la description, la capacité maximale (`maxPlayers`) et/ou le mot de passe facultatif de la salle.
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }` · **Diffusion** : `room:state`.

### 10. `room:update_cell`
Modifie le texte et/ou l'emoji d'une case. Si le texte change sur une case déjà validée, exige `confirmClearClaims: true` et efface les validations de cette case.
- **Réponse (succès)** : `{ ok: true, cellIndex: number, cell: RoomCell, clearedClaims: boolean }` · **Diffusion** : `cell:updated`.

### 11. `room:update_grid`
Met à jour la grille complète (taille 3–6, `freeCenter`, `cells`, `pool`). Changer la taille démarre une nouvelle manche et archive la précédente.
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState, startedNewRound: boolean }` · **Diffusion** : `room:state`.

### 12. `room:shuffle`
Mélange les cases (ou tire depuis la réserve `pool`) et démarre une nouvelle manche en archivant la précédente.
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }` · **Diffusion** : `room:state`.

### 13. `room:duplicate`
Duplique la grille dans une nouvelle salle vierge (nouveau code, nouvelle `adminKey`).
- **Réponse (succès)** : `{ ok: true, code: string, adminKey: string, room: PublicRoomState }`.

### 14. `admin:rename_player`
Renomme un joueur de la salle (unicité vérifiée).
- **Réponse (succès)** : `{ ok: true, player: PublicPlayer }` · **Diffusion** : `player:updated`.

### 15. `admin:kick_player`
Exclut un joueur en gardant ou retirant ses cases (`removeClaims`).
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState, kickedPlayerId: string }` · **Diffusion** : `room:kicked`, `room:presence`, `room:state`.

### 16. `admin:update_rules` *(Étape 3)*
Met à jour tout ou partie des règles de jeu appliquées par le serveur.

- **Charge utile** :
  ```ts
  {
    code: string;
    adminKey: string;
    cellMode?: 'exclusive' | 'shared';                             // défaut 'exclusive'
    cancelPolicy?: 'author_and_admin' | 'admin_only' | 'everyone'; // défaut 'author_and_admin'
    confirmBeforeClaim?: boolean;                                  // défaut false
    requireAdminApproval?: boolean;                                // défaut false
    claimCooldownSeconds?: number;                                 // 0..3600, défaut 0
    patterns?: {
      lines?: boolean;       // défaut true
      columns?: boolean;     // défaut true
      diagonals?: boolean;   // défaut true
      fourCorners?: boolean; // défaut false
      fullCard?: boolean;    // défaut true
    };
    victoryMode?: 'collective' | 'individual';                     // défaut 'collective'
    pointsPerCell?: number;                                        // 0..100, défaut 1
    pointsPerPattern?: number;                                     // 0..100, défaut 3
    timeDisplayMode?: 'clock' | 'relative' | 'since_start';        // défaut 'clock'
    oneCellLeftAlert?: boolean;                                    // défaut true (Étape 4)
  }
  ```
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }`
- **Effets de bord** : persiste sur Drive puis diffuse `room:state`.
- **Erreurs possibles** : `UNAUTHORIZED_ADMIN`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 17. `admin:review_claim` *(Étape 3)*
Accepte ou refuse une validation en attente d'accord administrateur (`status: 'pending'`).

- **Charge utile** :
  ```ts
  {
    code: string;
    adminKey: string;
    round: number;
    cellIndex: number;
    targetPlayerId: string;
    decision: 'approve' | 'reject';
  }
  ```
- **Réponse (succès)** : `{ ok: true, cellIndex: number, cell: RoomCell, decision: 'approve' | 'reject' }`
- **Effets de bord** : si `approve`, passe la validation à `status: 'approved'` (horodatée à l'approbation) ; si `reject`, la supprime. Persiste sur Drive puis diffuse `cell:updated`.
- **Erreurs possibles** : `UNAUTHORIZED_ADMIN`, `CLAIM_NOT_FOUND`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 18. `admin:update_status` *(Étape 3)*
Change l'état de la partie (`waiting`, `active`, `paused`, `finished`) et/ou règle le chronomètre facultatif (activation, durée limite, remise à zéro).

- **Charge utile** :
  ```ts
  {
    code: string;
    adminKey: string;
    status?: 'waiting' | 'active' | 'paused' | 'finished';
    timerEnabled?: boolean;
    timerDurationSeconds?: number | null; // null = chrono croissant, 1..86400 = compte à rebours
    resetTimer?: boolean;
  }
  ```
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }`
- **Effets de bord** : met à jour `timer.elapsedMs` et `timer.runningSince` de manière exacte lors des transitions pause/reprise, persiste sur Drive puis diffuse `room:state`.
- **Erreurs possibles** : `UNAUTHORIZED_ADMIN`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

### 19. `room:new_round` *(Étape 3)*
Archive la manche courante (`endedAt` horodaté), démarre une nouvelle manche vierge (`currentRound + 1`, `status: 'active'`, chronomètre réinitialisé) et **conserve tous les joueurs**.

- **Charge utile** : `{ code: string; adminKey: string; shuffle?: boolean }`
- **Réponse (succès)** : `{ ok: true, room: PublicRoomState }`
- **Effets de bord** : persiste sur Drive puis diffuse `room:state`.
- **Erreurs possibles** : `UNAUTHORIZED_ADMIN`, `INVALID_PAYLOAD`, `ROOM_NOT_FOUND`, `STORAGE_CONFLICT`, `STORAGE_ERROR`

---

## Événements Serveur -> Client

### `room:state`
Instantané complet de l'état public d'une salle (`PublicRoomState`, sans `adminKeyHash`, `passwordHash` ni `secretHash`).
```ts
{ room: PublicRoomState }
```

### `cell:updated`
Diffusé après `cell:claim`, `cell:unclaim`, `room:update_cell` ou `admin:review_claim`.
```ts
{
  code: string;
  round: number;
  cellIndex: number;
  claims: Array<{ playerId: string; at: string; status?: 'approved' | 'pending' }>;
  cell?: RoomCell;
  event: RoomEvent;
  lastActivityAt: string;
}
```

### `player:updated`
Diffusé lorsqu'un joueur rejoint, modifie son profil ou est renommé par l'admin.
```ts
{
  code: string;
  player: PublicPlayer;
  lastActivityAt: string;
}
```

### `room:presence`
Diffusé de façon éphémère lors des connexions, déconnexions, battements `presence:ping` (60 s) et exclusions (aucune écriture Drive).
```ts
{
  code: string;
  onlinePlayerIds: string[];
  lastSeenByPlayerId?: Record<string, string>;
}
```

### `reaction:received` *(Étape 4)*
Diffusé de façon éphémère à toute la salle après un `reaction:send` valide (aucune écriture Drive).
```ts
{
  id: string;
  code: string;
  playerId: string;
  pseudo: string;
  color: string;
  emoji: '👏' | '🔥' | '😂' | '😱' | '🎉' | '👀';
  at: string; // UTC ISO 8601
}
```

### `room:kicked`
Envoyé directement aux sockets d'un joueur exclu par l'administrateur.
```ts
{
  code: string;
  reason: string;
  removedClaims: boolean;
}
```

---

## Sécurité, quotas et durcissement *(Étape 6)*

- **Validation stricte côté serveur** : tous les événements Socket.IO valident le type de la charge utile (objet simple), les longueurs (titre, description, cases, réserve `pool`, identifiants, pseudos), les formats (`#RRGGBB`, codes 6 caractères, entiers bornés) et les droits (`adminKey` / `playerSecret`). L'historique `events` d'une salle est plafonné à 1 000 entrées pour éviter la croissance non bornée des fichiers Drive. Les mots de passe de salle sont hachés avec `scrypt` et vérifiés en temps constant.
- **Échappement des requêtes Google Drive (`q`)** : les valeurs insérées dans les filtres `files.list` sont validées par format strict (`code`, `folderId`, date ISO) et échappées (`\`, `'`, suppression des caractères de contrôle) pour empêcher toute injection de filtre.
- **Portée minimale et isolation client** :
  - Portée OAuth Google Drive strictement limitée à `https://www.googleapis.com/auth/drive.file`.
  - `/api/health` n'expose jamais d'identifiant de dossier (`folderId`), d'adresse e-mail propriétaire ni de jeton OAuth2.
  - Les joueurs n'accèdent jamais directement à Google Drive (ni sur le web ni dans l'application Android).
- **Contrôle d'origine (`ALLOWED_ORIGINS`)** : appliqué sur le handshake WebSocket Socket.IO et sur les routes `POST /api/*`. Refuse toute origine inconnue ; accepte par défaut l'origine propre du serveur, `https://localhost` et `capacitor://localhost` (application Android), ainsi que les origines explicitement configurées dans `ALLOWED_ORIGINS` (ex. GitHub Pages).
- **Limitation de débit & backoff Google Drive** :
  - Par connexion Socket.IO (40 événements / 10 s par défaut) -> `RATE_LIMITED`.
  - Création / duplication de salle (6 / 10 min par IP) -> `RATE_LIMITED`.
  - Écritures vers l'API Google Drive (plafond glissant par minute + backoff exponentiel avec gigue sur erreurs HTTP 429 / 503).
- **Économie d'appels Google Drive** :
  - Cache mémoire borné des salles actives (250 salles max avec éviction des salles inactives).
  - Recherche paginée par `files.list` sur `appProperties` avant lecture du JSON.
  - Aucune écriture Drive pour les réactions éphémères (`reaction:send`), le mode TV (`room:watch`) ou les battements `presence:ping`.
- **Suppression des salles inactives > 30 jours** : déclenchée de manière non bloquante à la création d'une salle, limitée à **au plus une fois par heure**. Recherche paginée par `appProperties` et `modifiedTime < now - 30j` dans `GOOGLE_DRIVE_FOLDER_ID`, puis mise à la corbeille (`trashed: true`) par défaut ou suppression définitive si `DRIVE_DELETE_PERMANENTLY=true`.
- **Page « Confidentialité et règles »** : accessible sur `/confidentialite` depuis la barre de navigation/pied de page d'accueil et depuis les Réglages de chaque salle (web et application Android).

