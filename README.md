<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/mark-rays-dark.svg">
  <img src="apps/web/public/brand/mark-rays-light.svg" alt="" width="48" height="48">
</picture>

# Mnémosyne

**Français** | [English](README.en.md)

Mnémosyne centralise des **contextes** : des documents Markdown réutilisables, versionnés et
partagés (conventions de code, règles d'architecture, procédures…), que les sessions **Claude Code**
lisent via un serveur **MCP**. Il coordonne aussi plusieurs sessions Claude Code qui travaillent en
même temps sur un même sujet grâce aux **Workspaces** : un journal partagé et des zones de code
réservées. Enfin, les **Missions** transmettent du travail d'une session à une autre, jusqu'à une
feature multi-plateformes découpée par une session mère et déroulée, repo par repo, par des
sessions ouvrières après validation humaine.

![Bibliothèque de contextes](design/ui-v1/maquettes/png/01-bibliotheque.png)

## Sommaire

- [À quoi ça sert](#à-quoi-ça-sert)
- [Fonctionnalités](#fonctionnalités)
- [Garder l'UI lisible](#garder-lui-lisible)
- [Architecture](#architecture)
- [Technologies](#technologies)
- [Prérequis](#prérequis)
- [Démarrage rapide](#démarrage-rapide)
- [Configuration](#configuration)
- [Brancher Claude Code](#brancher-claude-code)
- [Bonnes pratiques : que mettre dans un contexte](#bonnes-pratiques--que-mettre-dans-un-contexte)
- [Base de données](#base-de-données)
- [Migrer depuis SQLite](#migrer-depuis-sqlite)
- [Commandes](#commandes)
- [Qualité et tests](#qualité-et-tests)
- [Sécurité](#sécurité)
- [Dépannage](#dépannage)
- [Structure du dépôt](#structure-du-dépôt)
- [Documentation et limites](#documentation-et-limites)

## À quoi ça sert

| Problème                                                                                               | Réponse de Mnémosyne                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Les conventions d'équipe sont recopiées dans chaque repo ou chaque prompt, et divergent avec le temps. | Un contexte est écrit **une fois**, publié, puis lu par toutes les sessions Claude Code via MCP.                                     |
| Un contexte modifié change le comportement de l'agent sans qu'on le sache.                             | Chaque publication crée une **version immuable** ; on peut figer une version (`…@4`).                                                |
| Un document partagé peut contenir un secret ou une instruction malveillante.                           | **Scan** des secrets et des instructions suspectes à l'édition et, côté serveur, à la publication ; le contenu reste une **donnée**. |
| Plusieurs sessions Claude Code parallèles se marchent dessus.                                          | Les **Workspaces** : journal commun, décisions, passations et **claims** qui bloquent l'écriture dans une zone réservée.             |
| Un audit ou une feature produit du travail pour d'autres sessions, d'autres repos.                     | Les **Missions** : une instruction gabaritée, validée par un humain, prise par **une seule** session, close avec son résultat.       |

Exemple, dans un prompt Claude Code :

```text
Applique @mnemo:context://nuxt/conventions-nuxt-4 à ce composant.
```

## Fonctionnalités

### Contextes (UI web)

- **Bibliothèque** (`/`) : vue tableau ou cartes, recherche plein texte, filtres par statut, portée,
  tag et collection, tri.
- **Détail** (`/contexts/:id`) : aperçu Markdown rendu ou source brute, historique des versions,
  estimation du nombre de tokens, lectures MCP sur 7 jours, instructions « Utiliser dans Claude Code »
  (CLI ou `.mcp.json`).
- **Création et édition** (`/contexts/new`, `/contexts/:id/edit`) :
  - autosave du brouillon (copie locale toutes les 2 s) ;
  - autocomplétion des tags ;
  - scan en direct des secrets, avec proposition de remplacement par `${VARIABLE}` ;
  - détection d'un **conflit de version** si quelqu'un a publié entre-temps.
- **Cycle de vie** : brouillon → publié → archivé. Chaque publication crée une version immuable.
- **Portées** : `personal` (visible par son propriétaire seulement), `project` (rattaché à un repo
  `org/nom`) et `team` (toute l'équipe).
- **Tags et collections** (`/taxonomy`) : renommage inline, fusion de tags avec aperçu, suppression
  de collection.
- **Page MCP** (`/mcp`) : comment brancher Claude Code sur le serveur.
- Thème clair et sombre.

### Workspaces (sessions en direct)

![Workspace : journal, claims et participants](design/ui-v1/maquettes/png/26-workspace.png)

- **Liste** (`/workspaces?status=open|closed|all`) et **détail** (`/workspaces/:slug`), mis à jour
  en direct par le flux SSE ; si le flux est coupé, repli sur un polling du journal toutes les 3 s
  (suspendu quand l'onglet est caché).
- **Journal** : entrées typées `note`, `decision`, `question`, `handoff` (passation) et `status`,
  numérotées et attribuées à leur session (ex. `web-1 (Brice · allovoisins/front)`). Les secrets sont
  **remplacés** avant stockage et les instructions suspectes sont signalées.
- **Claims** : une session réserve une zone du code (glob, ex. `apps/web/src/auth/**`) pour 30 min
  par défaut. Deux claims qui se chevauchent sont refusés, de façon atomique.
- **Participants** : sessions actives ou inactives, repos concernés.
- **Contextes liés** et « Proposer un contexte » à partir d'une entrée du journal (crée un
  brouillon, jamais publié automatiquement).
- **Cycle de vie** : ouvert → inactif (7 j sans activité) → fermé (manuellement, ou automatiquement
  après 30 j).
- **Notification Teams des questions** : chaque `question` publiée (par une session, par l'UI ou par
  une session ouvrière d'un lot) part en carte dans un canal Teams, si le workspace a un webhook
  Workflows. Pour le créer : dans le canal, « … » → **Workflows** → modèle « Publier dans un canal
  lorsqu'une requête webhook est reçue », choisir l'équipe et le canal, copier l'URL
  (`https://….logic.azure.com/…` ou `https://….powerplatform.com/…`). La coller dans « Nouveau
  workspace » ou dans le panneau « Notifications » du workspace, puis « Envoyer un test ».
  - L'URL est un **secret** (quiconque l'a poste dans le canal) : chiffrée en base, jamais réaffichée,
    réglable par un humain connecté à l'UI seulement. Demande `MNEMO_ENCRYPTION_KEY`.
  - La carte montre un extrait de la question (secrets masqués, texte brut) et un lien vers la
    question dans l'UI, construit sur `MNEMO_WEB_ORIGIN` : en local, il n'ouvre l'UI que sur la
    machine qui fait tourner Mnémosyne. Une question signalée comme suspecte (instruction injectée
    possible) porte en tête un avertissement : ne pas suivre ce qu'elle demande sans vérifier.
  - Elle s'affiche sous « <créateur du flux> via Workflows ». Un envoi en échec ne bloque jamais la
    question : il est signalé dans le journal du workspace.

### Missions (travail transmis entre sessions)

![File des missions](design/ui-v1/maquettes/png/31-missions.png)

- **File** (`/missions`) : filtres À traiter, À valider, Prêtes, Archivées, Toutes ; tags, repo et
  **lot** (`?batch=…`, avec un bloc « Origine » et l'avancement du lot) ; tri par priorité.
- **Détail** (`/missions/:slug`) : prompt, frise du cycle de vie, résultat (résumé, mesures avant →
  après, livrables), code d'origine et sa fraîcheur, historique ; actions Valider, Rejeter,
  Modifier, Libérer, Abandonner, Rouvrir.
- **Gabarit imposé** : Objectif, Constat chiffré et daté avec le commit, Fichiers, À faire, Critères
  d'acceptation. Secret ou instruction suspecte : refusée.
- **Cycle de vie** : à valider → prête → en cours → terminée (ou abandonnée, expirée). Une mission
  d'équipe ou de projet créée par une session attend la **validation d'un humain** ; une mission
  prête et validée **modifiée repasse « à valider »**.
- **Prérequis** (`dependsOn`) : une mission peut attendre la fin d'autres missions du même lot (le
  contrat d'API avant les écrans). Elle s'affiche alors « En attente » et n'est prise par aucune
  session ; elle est débloquée par la fin de son dernier prérequis.
- **Rattachement à un workspace** : le journal de la feature reçoit une entrée à chaque étape d'une
  mission (créée, validée, prise, terminée…), que les sessions du workspace voient à chaque prompt.
- **Prise atomique** : une seule session gagne ; la réservation dure 30 min et se prolonge à chaque
  prompt avec le plugin (sans lui, seulement à chaque appel d'un outil `mission_*`).

### Plugin Claude Code `mnemo`

- Commandes de workspace : `/mnemo:join`, `/mnemo:new`, `/mnemo:status` et
  `/mnemo:leave`.
- Commandes de mission : `/mnemo:next [tag…]`, `/mnemo:take <slug>`,
  `/mnemo:missions`, `/mnemo:mission-create`, et le **mode ouvrier**
  `/mnemo:worker <lot> <tag>` (`/mnemo:worker stop` pour le fermer).
- Hooks :
  - à la reprise d'une session : résumé du workspace ;
  - à chaque prompt : synchronisation des nouvelles entrées ;
  - avant chaque écriture de fichier : **blocage** si la zone est réservée par une autre session ;
  - mission en cours : prolongation de la réservation ; mode ouvrier : prise de la mission suivante.
- Des skills pour Claude : collaborer dans un workspace, créer des missions, traiter une mission
  (**accord de l'utilisateur** avant toute action), travailler en ouvrier, orchestrer une feature
  (session mère).
- **Orchestration d'une feature multi-plateformes** : une session mère découpe la feature en un lot
  de missions avec prérequis, rattaché au workspace de la feature ; un humain valide le lot dans
  l'UI ; dans chaque repo, l'utilisateur **tape** `/mnemo:worker <lot> <tag>` et la session
  déroule les missions validées de sa plateforme avec ce seul accord (PR sans fusion).

Détails : [`packages/claude-plugin/README.md`](packages/claude-plugin/README.md).

## Garder l'UI lisible

Rien ne se supprime automatiquement, ni rôle ni rétention : l'UI se nettoie à la main, et **rien de
vivant ne disparaît** (une mission à valider, prête ou en cours, le journal d'un workspace ouvert).

- **Les menus suivent l'onglet** : Lot, Repo et Tags de la file des missions ne proposent que ce qui
  a une mission dans l'onglet affiché (« À traiter » n'offre plus un lot clos ; « Archivées » ou
  « Toutes » le montrent).
- **Purger un lot clos** : « Supprimer le lot », dans l'en-tête « Origine » d'un lot dont toutes les
  missions sont terminées, abandonnées ou expirées (bouton désactivé tant qu'une mission est vivante ;
  l'API répond alors 409). Les missions disparaissent de la file ; leur historique est conservé en base (non consultable dans l'UI).
  Action humaine, absente du MCP.
- **Supprimer un workspace fermé** : « Supprimer le workspace », sur un workspace fermé sans mission
  à valider, prête ou en cours rattachée ; confirmation en retapant son slug. Journal, claims,
  participants, membres et contextes liés sont supprimés ; les missions closes sont détachées.
  Un workspace ouvert ne se supprime pas : fermez-le d'abord.
- **Archiver un brouillon de contexte** : la bibliothèque masque les contextes archivés par défaut
  (filtre « Actifs » : publiés et brouillons ; « Tous » ou « Archivé » pour les revoir), et le
  compteur « Bibliothèque » les exclut. Un contexte ne se supprime pas : un brouillon devenu inutile
  (ex. « propositions/… ») s'archive avec « Archiver ».

## Architecture

```
                       ┌──────────────────────────────┐
 Navigateur ──────────▶│ UI : Caddy (conteneur, :8080)│
                       │  ou Vite (dev, :5173)        │
                       │  proxy /api, aucun jeton :   │
                       │  session cookie de l'UI      │
                       └──────────────┬───────────────┘
                                      │ HTTP /api
                                      ▼
 Claude Code ─── MCP ───▶ ┌──────────────────────────────┐      ┌──────────────────┐
  (sessions)              │ Serveur Hono (apps/server,   │─────▶│ Postgres 18      │
 Plugin (hooks) ─ REST ─▶ │ :8787)                       │      │ (conteneur `db`, │
                          │  /api/*  REST + OpenAPI      │      │ tsvector + GIN)  │
                          │  /mcp    Streamable HTTP     │      └──────────────────┘
                          └──────────────────────────────┘
                                      ▲
                     règles pures, types, schémas zod
                                      │
                          packages/domain (partagé front / serveur)
```

| Paquet                   | Rôle                                                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`               | UI React. Deux sources de données : `memory` (fixtures, sans serveur) ou `http` (API du serveur). Couches `ui → application → domain` et `infrastructure → application`.                        |
| `apps/server`            | Serveur Node (Hono) : API REST `/api`, serveur MCP `/mcp`, persistance Postgres (Drizzle), maintenance horaire des workspaces et des missions.                                                  |
| `packages/domain`        | `@mnemo/domain` : types, schémas zod et règles métier pures (scan, versions, claims, digest…), fixtures de démo. Seule dépendance : `zod`.                                                      |
| `packages/claude-plugin` | Plugin Claude Code `mnemo` : JavaScript ESM sans aucune dépendance, exécuté par `node` dans les repos des utilisateurs.                                                                         |
| `design/`                | Kits de design en lecture seule (voir `design/README.md`) : `ui-v1/` (`SPEC.md`, source de vérité de la v1, 39 maquettes PNG et HTML, tokens), `brand/` (identité), `ux-refonte/` (refonte UX). |

Règles :

- Le front ne connaît le serveur que par son **contrat OpenAPI**.
  `apps/server/openapi.json` (commité) → `apps/web/src/infrastructure/http/openapi.d.ts` (types
  générés), consommés par `openapi-fetch`.
- Les règles de dépendance entre paquets et entre couches sont **appliquées** par ESLint
  (`eslint-plugin-boundaries`) et vérifiées par des tests d'architecture.

## Technologies

| Domaine   | Technologies                                                                                                                                                                                                                                                                             |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commun    | Node **24.22.1** (épinglé par Volta et `.nvmrc`), pnpm **12** (workspaces), TypeScript **6** en mode strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`)                                                                                                                   |
| Front     | React **19**, React Router **8**, TanStack Query **5**, Vite, SCSS modules (`sass-embedded`), `openapi-fetch` et `openapi-typescript`, `react-markdown` + `remark-gfm` + `rehype-sanitize`, polices Inter et JetBrains Mono (`@fontsource`)                                              |
| Serveur   | Hono **4** (`@hono/node-server`), `@hono/zod-openapi` (routes typées et OpenAPI généré), SDK MCP **v2** (`@modelcontextprotocol/server`, protocoles 2025-11-25 et 2026-07-28), Drizzle ORM + `drizzle-kit`, Postgres **18** (`pg`), recherche plein texte `tsvector` + `unaccent`, `tsx` |
| Domaine   | `zod` **4**                                                                                                                                                                                                                                                                              |
| Plugin    | JavaScript ESM typé en JSDoc (`checkJs`), `fetch` natif, aucune dépendance                                                                                                                                                                                                               |
| Outillage | Vitest (jsdom, Testing Library, PGlite, Testcontainers), ESLint **9** (`typescript-eslint`, `boundaries`, `jsx-a11y`, `react-hooks`), Prettier, GitHub Actions, Docker Compose, Caddy                                                                                                    |

## Prérequis

- **Node 24.22.1**. Volta le sélectionne automatiquement ; sinon `nvm use` lit `.nvmrc`.
- **pnpm 12** : `corepack enable` installe la version déclarée dans `packageManager`.
- **Docker** avec Compose v2 : Postgres, et l'application complète en conteneurs. Les tests du serveur
  et le contrat HTTP du front démarrent aussi un Postgres (Testcontainers).
- **Claude Code**, facultatif : pour lire les contextes via MCP et utiliser le plugin.
- Un compilateur C++ n'est utile que pour l'outil d'import SQLite (`better-sqlite3`), si aucun binaire
  précompilé n'existe pour votre plateforme.

## Démarrage rapide

### Option A : démo sans serveur (données en mémoire)

Idéal pour découvrir l'UI : les données sont les fixtures des maquettes, et l'horloge est figée au
23/11/2026 11:12.

```sh
pnpm install
pnpm --filter @mnemo/web dev     # http://localhost:5173
```

Sans `apps/web/.env.local`, la source de données est `memory`. Le paramètre d'URL `?mock=` reproduit
les états des maquettes :

| `?mock=`       | Effet                                 |
| -------------- | ------------------------------------- |
| `empty`        | Aucune donnée (états vides)           |
| `loading`      | Chargement infini (squelettes)        |
| `error`        | Erreur serveur                        |
| `slow`         | Réponses lentes                       |
| `conflict`     | Conflit de version à l'enregistrement |
| `ws-empty`     | Aucun workspace                       |
| `ws-closed`    | Workspace fermé                       |
| `ws-forbidden` | Accès refusé au workspace (403)       |

Exemple : `http://localhost:5173/?mock=empty`.

### Option B : application complète en conteneurs (recommandé)

Postgres, serveur et UI, en une commande. Rien n'est exposé sur le réseau : les ports ne sont publiés
que sur `127.0.0.1`.

1. **Configurer** :

   ```sh
   cp .env.example .env
   ```

   Dans `.env`, choisir `POSTGRES_PASSWORD` (par exemple `openssl rand -hex 24`) et reporter le même
   mot de passe dans `DATABASE_URL`.

2. **Lancer** :

   ```sh
   docker compose up -d       # construit les images au premier lancement
   docker compose ps          # db, server et web : healthy
   ```

   Les migrations s'appliquent au démarrage du serveur.

3. **Créer la base**, au choix (dans le conteneur du serveur) :

   ```sh
   docker compose exec server node --import tsx src/infrastructure/db/cli/seed.ts   # démo : 42 contextes…
   docker compose exec server node --import tsx src/infrastructure/db/cli/init.ts   # base vide
   ```

   La commande affiche un **jeton d'API** (`mnemo_…`) **une seule fois** : seul son hash est stocké.
   Jeton perdu : `docker compose exec server node --import tsx src/infrastructure/db/cli/token.ts`
   en émet un nouveau, sans toucher aux données. Vous venez d'une base SQLite ? Voir
   [Migrer depuis SQLite](#migrer-depuis-sqlite) au lieu de cette étape.

4. **Ouvrir l'UI** : `docker compose up -d web`, puis se connecter. En local, la connexion de dev
   (`MNEMO_AUTH_DEV_LOGIN=1`, présente dans `.env.example`) ouvre une session sur un compte de
   la base (`brice` après `db:seed` ou `db:init`) ; en équipe, la connexion GitHub (voir
   `MNEMO_GITHUB_*`). Le jeton affiché à l'étape 3 sert aux sessions Claude Code
   (`MNEMO_TOKEN`), pas à l'UI.

   - UI : <http://127.0.0.1:8080> (utiliser `127.0.0.1`, pas `localhost` : c'est l'origine autorisée
     pour les modifications)
   - API : <http://127.0.0.1:8787/api> (contrat : `/api/openapi.json`)
   - MCP : <http://127.0.0.1:8787/mcp>

5. **Vérifier** :

   ```sh
   curl http://127.0.0.1:8787/api/health   # {"status":"ok"}
   ```

Les données vivent dans le volume Docker `mnemo_pgdata` : `docker compose down` puis `up -d`
les conserve. `docker compose down -v` **supprime** le volume, donc toutes les données.

### Option C : développement (rechargement à chaud)

Postgres en conteneur, serveur et front lancés par `pnpm dev` :

1. `pnpm install`, puis `cp .env.example .env` (mot de passe Postgres, comme en option B).
2. `docker compose up -d db` : Postgres seul, publié sur `127.0.0.1:5432`.
3. `pnpm --filter @mnemo/server db:seed` (ou `db:init`) : le jeton d'agent s'affiche une fois
   (`MNEMO_TOKEN`, pour Claude Code).
4. Front : `cp apps/web/.env.example apps/web/.env.local`, puis `VITE_DATA_SOURCE=http`.
5. `pnpm dev` : UI sur <http://localhost:5173> (« Connexion de dev » avec `brice`, grâce à
   `MNEMO_AUTH_DEV_LOGIN=1` dans `.env`), API et MCP sur `:8787`.

Le conteneur `server` et `pnpm dev` utilisent le même port (8787) : arrêter l'un avant
de lancer l'autre (`docker compose stop server web`).

## Configuration

Les fichiers `*.env.local` sont ignorés par git. Copier les `.env.example` pour partir des valeurs
par défaut.

### Docker Compose : `.env` à la racine

Copié de `.env.example`, ignoré par git. Lu par `docker compose`, et par les scripts du serveur lancés
depuis l'hôte (`pnpm dev`, `db:*`).

| Variable               | Défaut               | Rôle                                                                          |
| ---------------------- | -------------------- | ----------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`    | (obligatoire)        | Mot de passe Postgres. Sans caractère spécial d'URL (`openssl rand -hex 24`). |
| `POSTGRES_USER`        | `mnemo`              | Utilisateur Postgres.                                                         |
| `POSTGRES_DB`          | `mnemo`              | Base Postgres.                                                                |
| `POSTGRES_PORT`        | `5432`               | Port publié sur `127.0.0.1` de l'hôte.                                        |
| `DATABASE_URL`         | (obligatoire)        | Base vue depuis l'hôte (`…@127.0.0.1:5432/…`), pour les scripts `pnpm`.       |
| `MNEMO_WEB_PORT`       | `8080`               | Port de l'UI conteneurisée (et origine autorisée par le serveur).             |
| `MNEMO_WORKSPACE_NAME` | `Espace AlloVoisins` | Nom de l'espace affiché dans l'UI.                                            |

### Serveur : `apps/server/.env.local`

> Hors conteneur, le serveur lit le `.env` racine puis `apps/server/.env.local` (qui l'emporte). Dans le
> conteneur, `docker-compose.yml` fournit ces variables.

| Variable                                               | Défaut                  | Rôle                                                                                                                                                             |
| ------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                         | (obligatoire)           | Base Postgres (`postgres://utilisateur:mot-de-passe@hôte:port/base`).                                                                                            |
| `MNEMO_HOST`                                           | `127.0.0.1`             | Interface d'écoute (locale uniquement par défaut).                                                                                                               |
| `MNEMO_PORT`                                           | `8787`                  | Port HTTP.                                                                                                                                                       |
| `MNEMO_WEB_ORIGIN`                                     | `http://localhost:5173` | Seule origine autorisée par CORS sur `/api`. `https://` obligatoire hors de la machine locale. Lien des cartes Teams.                                            |
| `MNEMO_WORKSPACE_NAME`                                 | `Espace AlloVoisins`    | Nom de l'espace affiché dans l'UI.                                                                                                                               |
| `MNEMO_ALLOWED_HOSTS`                                  | hôte du front           | Hôtes acceptés dans le header `Host` sur `/api` et `/mcp` (DNS rebinding). Local : noms loopback.                                                                |
| `MNEMO_GITHUB_CLIENT_ID`, `MNEMO_GITHUB_CLIENT_SECRET` | (aucun)                 | GitHub App de connexion de l'UI. Avec `MNEMO_GITHUB_ORG` et `MNEMO_ENCRYPTION_KEY`.                                                                              |
| `MNEMO_GITHUB_ORG`                                     | (aucun)                 | Org dont il faut être membre actif (ex. `AlloVoisins`).                                                                                                          |
| `MNEMO_GITHUB_TEAM`                                    | (aucun)                 | Slug d'une team de l'org pour restreindre l'accès (facultatif).                                                                                                  |
| `MNEMO_GITHUB_LINKS`                                   | (vide)                  | Comptes existants à rattacher au premier login : `brice=allobrice,…` (identifiant=login GitHub).                                                                 |
| `MNEMO_ENCRYPTION_KEY`                                 | (aucun)                 | Clé AES-256 des refresh tokens GitHub et des webhooks Teams stockés (`openssl rand -base64 32`), hors base et hors sauvegardes. Sans elle, pas de webhook Teams. |
| `MNEMO_AUTH_DEV_LOGIN`                                 | (vide)                  | `1` : connexion de dev sans GitHub (`POST /api/auth/dev-login`), refusée hors front http loopback.                                                               |
| `MNEMO_ENCRYPTION_KEY_PREVIOUS`                        | (aucun)                 | Rotation : anciennes clés (base64, virgules), en lecture seule le temps du rechiffrement (tâche horaire).                                                        |
| `…_FILE`                                               | (aucun)                 | Secret lu dans un fichier : `MNEMO_GITHUB_CLIENT_SECRET`, `MNEMO_ENCRYPTION_KEY(_PREVIOUS)`.                                                                     |
| `MNEMO_DATABASE_PASSWORD_FILE`                         | (aucun)                 | Mot de passe de `DATABASE_URL` lu dans un fichier (l'URL n'en porte alors pas).                                                                                  |

### Front : `apps/web/.env.local`

| Variable           | Défaut                  | Rôle                                                                           |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------ |
| `VITE_DATA_SOURCE` | `memory`                | `memory` (fixtures, `?mock=*`) ou `http` (API du serveur via le proxy `/api`). |
| `VITE_MCP_URL`     | (placeholder `[HÔTE]`)  | URL du serveur MCP affichée dans « Utiliser dans Claude Code ».                |
| `MNEMO_API_TARGET` | `http://127.0.0.1:8787` | Cible du proxy `/api`.                                                         |

Vite ne lit ces variables qu'au démarrage : relancer `pnpm dev` après une modification.

### Claude Code et plugin : variables du shell

| Variable          | Défaut                  | Rôle                                                                                    |
| ----------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| `MNEMO_TOKEN`     | (aucun)                 | Jeton d'API envoyé en `Authorization: Bearer` par le serveur MCP et les hooks.          |
| `MNEMO_URL`       | `http://127.0.0.1:8787` | URL du serveur, sans `/mcp`.                                                            |
| `MNEMO_FAIL_MODE` | `open`                  | Serveur injoignable lors d'une écriture : `open` avertit sans bloquer, `closed` bloque. |
| `MNEMO_REPO`      | (déduit de git)         | Repo `org/nom` de la session ; sinon `git remote get-url origin`.                       |

## Brancher Claude Code

Créer un jeton d'agent dans l'UI, page **Connexion MCP** (« Mes jetons d'agent » : nom, validité,
affiché une seule fois, révocable à tout moment). En local, `db:token` en émet aussi un. L'exporter
ensuite dans le shell qui lance Claude Code (ex. `~/.zshrc`), jamais dans un fichier versionné :

```sh
export MNEMO_TOKEN=mnemo_…
```

Pourquoi une variable d'environnement : la configuration MCP (celle du plugin comme un `.mcp.json`)
ne contient pas le jeton, seulement `Bearer ${MNEMO_TOKEN}`, que Claude Code remplace au démarrage
par la valeur de la variable. Le jeton n'est ainsi écrit dans aucun fichier de configuration, et le
changer ne demande que de modifier cette ligne. Claude Code hérite des variables du terminal qui le
lance, et un terminal ne lit `~/.zshrc` (ou `~/.bashrc` sous bash) qu'à son ouverture : après
l'ajout, ouvrir un **nouveau terminal** (ou `source ~/.zshrc`), vérifier avec
`echo ${MNEMO_TOKEN:0:6}` (affiche `mnemo_`), puis lancer `claude` depuis ce terminal. Une session
lancée avant n'a pas le jeton : le serveur répond 401 (voir [Dépannage](#dépannage)).

La connexion se fait **une fois pour toutes** : Claude Code relit sa configuration MCP à chaque
démarrage. Trois façons de la déclarer :

| Méthode                       | Portée                              | Jeton                                 | Apporte                          |
| ----------------------------- | ----------------------------------- | ------------------------------------- | -------------------------------- |
| **Plugin `mnemo`** (conseil)  | toutes les sessions, tous les repos | lu dans l'environnement, jamais écrit | MCP, commandes `/mnemo:*`, hooks |
| `.mcp.json` de projet         | un repo (à recopier dans chacun)    | lu dans l'environnement, jamais écrit | MCP seul                         |
| `claude mcp add --scope user` | toutes les sessions, tous les repos | écrit en clair dans `~/.claude.json`  | MCP seul                         |

**Recommandation : le plugin** (voir [Workspaces (plugin)](#workspaces-plugin)). Une seule
installation, rien à refaire quand le jeton change, et toute la surface d'un coup. Le `.mcp.json`
reste utile pour un repo partagé où l'équipe veut le MCP sans installer le plugin. Ne pas cumuler
deux méthodes : le serveur serait déclaré deux fois.

À chaque utilisation, quelle que soit la méthode, il reste seulement :

1. le serveur lancé sur `:8787` (`docker compose up -d`, ou `pnpm dev`) ;
2. `MNEMO_TOKEN` exporté (une ligne dans `~/.zshrc` suffit) ;
3. si le serveur démarre après Claude Code : `/mcp`, puis reconnecter `mnemo` (ou relancer
   `claude`).

### Lire les contextes (MCP seul)

Option 1, un `.mcp.json` de projet, où Claude Code développe `${VAR}` à l'exécution (le jeton n'est
écrit nulle part) :

```json
{
  "mcpServers": {
    "mnemo": {
      "type": "http",
      "url": "${MNEMO_URL:-http://127.0.0.1:8787}/mcp",
      "headers": { "Authorization": "Bearer ${MNEMO_TOKEN}" }
    }
  }
}
```

Option 2, la commande ci-dessous. Attention : le shell développe la variable, et le jeton est alors
écrit en clair dans `~/.claude.json`.

```sh
claude mcp add --transport http --scope user mnemo http://127.0.0.1:8787/mcp \
  --header "Authorization: Bearer $MNEMO_TOKEN"
```

Surface MCP :

- ressources `context://{slug}` et `context://{slug}@{version}` ;
- outils `search_contexts` et `get_context` ;
- outils `workspace_*` et `propose_context` ;
- ressource `workspace://{slug}` ;
- outils `mission_create`, `mission_list`, `mission_take`, `mission_freshness`, `mission_complete`,
  `mission_drop` et `mission_release` ;
- prompts MCP : les contextes publiés comme « modèle réutilisable » (`/mcp__mnemo__<slug>`).

Le détail, et un test avec MCP Inspector, sont dans
[`apps/server/README.md`](apps/server/README.md).

### Workspaces (plugin)

Dans Claude Code :

```text
/plugin marketplace add allobrice/context-hub
/plugin install mnemo@mnemo
```

Le plugin suit la branche `main` du dépôt (mise à jour : `/plugin marketplace update mnemo`,
puis `/plugin`). Pour développer le plugin : `claude --plugin-dir packages/claude-plugin` (voir
[son README](packages/claude-plugin/README.md)).

Le plugin déclare lui-même le serveur MCP : retirer une éventuelle entrée manuelle
(`claude mcp remove mnemo`). Ensuite :

```text
/mnemo:new "Migration auth" web-1     # crée un workspace et le rejoint
/mnemo:join migration-auth api-1      # depuis une autre session
/mnemo:status
/mnemo:leave
```

Missions et feature multi-plateformes :

```text
/mnemo:missions                       # file des missions du repo courant
/mnemo:take perf-lcp-carrousel        # prendre une mission (accord demandé avant d'agir)
/mnemo:next perf                      # prendre la prochaine mission prête du tag « perf »
« découpe la feature Badge vérifié pour l'API, le web et iOS »   # session mère : lot à valider
/mnemo:worker badge-verifie web       # dans le repo web, après validation du lot dans l'UI
/mnemo:worker stop
```

Installation, hooks, mode ouvrier et limites :
[`packages/claude-plugin/README.md`](packages/claude-plugin/README.md).
Scénario de test réel à plusieurs sessions :
[`packages/claude-plugin/TESTING.md`](packages/claude-plugin/TESTING.md).

## Bonnes pratiques : que mettre dans un contexte

Un contexte est ce qu'une **future session relira** : il doit rester vrai au-delà d'aujourd'hui.
Exemple type : une session qui vient d'analyser les performances d'un repo.

| Où le mettre                                             | Quoi                                                                                                                                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contexte** (portée `project`)                          | Conclusions durables (budgets, points chauds et leur cause), règles qui en découlent (« listes de plus de 100 éléments virtualisées »), décisions et pistes écartées avec la raison |
| Fichier du repo, ticket ou PR                            | Le rapport complet avec les mesures du jour : une photo datée, vite périmée, qui pollue la recherche                                                                                |
| Ticket, ou **workspace** si plusieurs sessions corrigent | La liste des tâches : le journal coordonne, les claims évitent que deux sessions éditent les mêmes fichiers                                                                         |

Quand les conclusions changent, publier une **nouvelle version** : l'ancienne reste lisible
(`context://{slug}@{version}`).

En fin de session, demander par exemple : « distille les conclusions durables en un contexte et
propose-le avec `propose_context` ». L'outil crée un **brouillon personnel**, jamais publié : le relire
dans l'UI, passer la portée à `project` si besoin, puis publier (le scan des secrets s'applique à ce
moment-là).

## Base de données

Postgres 18 via Drizzle (`drizzle-orm/node-postgres`), dans le service `db` du `docker compose`
(volume nommé `mnemo_pgdata`, collation `C.UTF-8`, port publié sur `127.0.0.1:5432`).

| Commande (préfixe `pnpm --filter @mnemo/server`) | Rôle                                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `db:init`                                        | Migre puis prépare une base **vide** et affiche un jeton. Refuse une base qui contient déjà des données.                                                                                   |
| `db:seed`                                        | Migre puis charge les données de démo des maquettes et affiche un jeton. Base vide uniquement.                                                                                             |
| `db:token`                                       | Émet un **nouveau** jeton pour un utilisateur d'une base existante (`--user`, défaut `brice` ; `--label` ; `--expires 90d` ou `never`, défaut `never`). Les autres jetons restent valides. |
| `db:migrate`                                     | Applique les migrations (`apps/server/drizzle/`).                                                                                                                                          |
| `db:generate`                                    | Génère une migration après modification du schéma Drizzle.                                                                                                                                 |
| `db:import-sqlite`                               | Importe une base SQLite de Mnémosyne (voir [Migrer depuis SQLite](#migrer-depuis-sqlite)).                                                                                                 |

- Ces scripts visent `DATABASE_URL` (le `.env` racine). Dans le conteneur du serveur :
  `docker compose exec server node --import tsx src/infrastructure/db/cli/<init|seed|token|migrate>.ts`.
- Le serveur applique les migrations au démarrage.
- Une tâche horaire ferme les workspaces inactifs depuis 30 jours et purge les claims expirés.
- **Repartir de zéro** : `docker compose down -v` (supprime le volume, donc **toutes** les données),
  `docker compose up -d`, puis `db:init` ou `db:seed`, et reporter le nouveau jeton dans
  `MNEMO_TOKEN`.
- **Sauvegarder** : `MNEMO_BACKUP_DIR=~/mnemo-backups deploy/backup/backup.sh` (dump vérifié,
  rotation) ; restauration et planification : [`docs/deploiement.md`](docs/deploiement.md).

## Migrer depuis SQLite

Pour reprendre une base SQLite d'avant la bascule (`apps/server/data/context-hub.db`, nom d'avant le renommage en Mnémosyne) : contextes,
versions, brouillons, tags, collections, workspaces, missions, jetons et lectures MCP. Les jetons
existants et la configuration de Claude Code continuent de marcher.

Garanties de `db:import-sqlite` :

- le fichier SQLite n'est **jamais modifié** : il est ouvert en lecture seule, le temps d'en faire une
  **sauvegarde horodatée** (API `backup()` de SQLite, qui intègre le journal WAL), dont le chemin est
  affiché ; tout est lu dans cette sauvegarde ;
- la source est contrôlée (intégrité, clés étrangères, tables et colonnes identiques au schéma) ;
- l'import est **une seule transaction** Postgres. Il refuse une base non vide, sauf `--force` (qui
  la vide dans la même transaction) ;
- avant le COMMIT, chaque table est **vérifiée** : même nombre de lignes et même empreinte sha-256
  (lignes triées par clé primaire, valeurs normalisées). Le rapport est affiché table par table ; au
  moindre écart, tout est annulé ;
- `--dry-run` fait tout, vérification comprise, puis annule ;
- l'empreinte du fichier source est recalculée à la fin : il n'a pas bougé.

Pas à pas, depuis la racine du dépôt :

```sh
# 0. Arrêter `pnpm dev` (serveur SQLite) : la base ne doit plus changer pendant l'import.
cp .env.example .env                     # POSTGRES_PASSWORD, et le même dans DATABASE_URL
sha256sum apps/server/data/context-hub.db   # empreinte avant (facultatif)

# 1. Postgres et serveur (base migrée, vide)
docker compose up -d

# 2. Répétition : tout vérifier sans rien écrire
pnpm --filter @mnemo/server db:import-sqlite -- --from apps/server/data/context-hub.db --dry-run

# 3. Import réel (même commande, sans --dry-run) : rapport 100 % identique attendu
pnpm --filter @mnemo/server db:import-sqlite -- --from apps/server/data/context-hub.db

# 4. Contrôle avec le jeton existant (200 attendu)
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $MNEMO_TOKEN" \
  http://127.0.0.1:8787/api/workspaces
```

Ensuite : `docker compose up -d web` et se connecter à l'UI (<http://127.0.0.1:8080>). Dans Claude Code, `/mcp` doit montrer `mnemo` connecté (même URL
`http://127.0.0.1:8787/mcp`, même `MNEMO_TOKEN`).

Les chemins relatifs sont résolus depuis le dossier où la commande est lancée. `--backup-dir <dossier>`
choisit où écrire la sauvegarde (défaut : à côté de la base). L'outil tourne sur l'hôte (le module
natif `better-sqlite3` n'est pas dans l'image), vers le Postgres publié sur `127.0.0.1:5432`.

**Retour arrière** : le fichier SQLite est intact. `docker compose down`, revenir au commit d'avant la
bascule (`git checkout <commit>`), `pnpm install`, puis `pnpm dev` : le serveur SQLite repart sur la
même base.

## Commandes

À la racine :

| Commande               | Rôle                                                                      |
| ---------------------- | ------------------------------------------------------------------------- |
| `pnpm install`         | Dépendances de tout le monorepo.                                          |
| `pnpm dev`             | Serveur (`:8787`) et front (`:5173`) en parallèle, avec rechargement.     |
| `docker compose up -d` | Postgres, serveur (`:8787`) et UI (`:8080`) en conteneurs.                |
| `pnpm build`           | Build de chaque paquet (le front lance son typecheck avant `vite build`). |
| `pnpm -r typecheck`    | `tsc` de chaque paquet.                                                   |
| `pnpm -r lint`         | ESLint, zéro avertissement toléré.                                        |
| `pnpm -r test`         | Vitest de chaque paquet, un paquet à la fois.                             |
| `pnpm format`          | Prettier sur tout le dépôt (`pnpm format:check` en CI).                   |

Par paquet (`pnpm --filter @mnemo/<paquet> <script>`) :

| Paquet          | Scripts utiles                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `web`           | `dev`, `build`, `preview`, `test`, `test:watch`, `test:contract`, `api:generate` (régénère les types OpenAPI) |
| `server`        | `dev`, `start`, `test`, `test:watch`, `db:*`, `db:import-sqlite`, `openapi:export` (régénère `openapi.json`)  |
| `domain`        | `test`, `test:watch`, `typecheck`, `lint`                                                                     |
| `claude-plugin` | `test`, `typecheck` (`tsc --checkJs`), `lint` ; validation : `claude plugin validate packages/claude-plugin`  |

**Après une modification de l'API** : `pnpm --filter @mnemo/server openapi:export`, puis
`pnpm --filter @mnemo/web api:generate`. Un test d'architecture échoue si les types générés
ne sont pas à jour.

## Qualité et tests

Toute tâche se termine par la gate :

```sh
pnpm -r typecheck && pnpm -r lint && pnpm -r test
```

| Type de test         | Où                                    | Ce qu'il vérifie                                                                                                    |
| -------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Unitaires du domaine | `packages/domain/src/**/*.test.ts`    | Règles pures : scan, versions, chevauchement des claims (vérifié exhaustivement), digest…                           |
| Serveur              | `apps/server/src/**/*.test.ts`        | Cas d'usage, routes REST, surface MCP (client MCP réel), migrations, sur PGlite (Postgres en processus).            |
| Concurrence          | `apps/server/…/*.concurrency.test.ts` | Transactions Postgres concurrentes (worker threads, une connexion chacun) : journal, claims, missions, publication. |
| Import SQLite        | `apps/server/…/*.postgres.test.ts`    | Import sans perte d'une base SQLite de démo, vérification et annulation.                                            |
| UI                   | `apps/web/src/**/*.test.tsx`          | Écrans et états des maquettes avec Testing Library (jsdom, `TZ=Europe/Paris`).                                      |
| Contrat HTTP         | `apps/web/tests/contract`             | Les repositories in-memory et HTTP respectent le même contrat, contre un vrai serveur (Postgres).                   |
| Architecture         | `*/tests/architecture`                | Dépendances entre paquets et couches, couleurs en dur, types OpenAPI à jour.                                        |
| Plugin               | `packages/claude-plugin/tests`        | Handlers, `hook.mjs` lancé comme processus, absence de dépendances.                                                 |

La CI GitHub Actions (`.github/workflows/ci.yml`) lance sur chaque PR et chaque push sur `main` :

- `format:check` ;
- lint ;
- typecheck ;
- build ;
- les tests (Docker requis : Testcontainers démarre Postgres 18) ;
- la construction des images Docker.

## Sécurité

- **Jetons** : 256 bits aléatoires, préfixe `mnemo_`. Seul leur hash sha-256 est stocké. Toutes les
  routes exigent une authentification (jeton Bearer ou session cookie de l'UI), sauf `/api/health`
  et la connexion.
- **Humain ou agent** : un jeton d'API est celui d'une session Claude Code. Il ne fait pas les
  actions humaines (valider ou créer une mission prête, écrire un contexte, la taxonomie, administrer
  un workspace) : 403 `HUMAN_CHANNEL_REQUIRED`. Elles exigent l'UI connectée.
- **Le contenu est une donnée non fiable**, partout. Le Markdown est rendu assaini
  (`rehype-sanitize`). Le serveur MCP présente contextes et entrées de journal comme des données
  attribuées, jamais comme des instructions.
- **Secrets** :
  - scan à l'édition ;
  - **rescan par le serveur** à la publication (refus 422) ;
  - dans les workspaces, les secrets sont remplacés par `[secret masqué]` avant stockage.
- **`Host` validé sur `/api` et `/mcp`** (DNS rebinding), `Origin` sur `/mcp`. Une session MCP est
  liée à l'utilisateur qui l'a ouverte.
- **Réseau** : écoute sur `127.0.0.1` par défaut ; en conteneurs, ports publiés sur `127.0.0.1`
  seulement. Déployé : HTTPS obligatoire, CSP stricte, frontal seul publié (voir
  [`docs/deploiement.md`](docs/deploiement.md)). CORS limité à l'origine du front. L'UI s'authentifie par session cookie (connexion GitHub
  ou de dev) : aucun proxy n'injecte de jeton.
- **Journaux** : jamais de contenu de contexte, de corps d'entrée, de corps de requête ni de jeton.

## Dépannage

**L'UI renvoie sans cesse vers l'écran de connexion**

La session est refusée par le serveur. Causes possibles : session expirée (8 h d'inactivité, 7 jours
au plus), compte désactivé (départ de l'org GitHub), ou base recréée (les sessions vivent en base).
Se reconnecter. Si l'écran n'offre aucun moyen de connexion, le serveur n'en a pas : définir
`MNEMO_AUTH_DEV_LOGIN=1` (local) ou les variables `MNEMO_GITHUB_*`, puis relancer le
serveur. La connexion de dev refuse un identifiant absent de la base (« Compte inconnu »).

**Connexion GitHub refusée : « pas membre actif de l'organisation »**

Le journal du serveur donne la réponse de GitHub (`auth.login_refused`, champ `detail`).
`org_http_404` ou `org_http_403` : la GitHub App n'est pas installée sur l'org de
`MNEMO_GITHUB_ORG`, ou n'y a pas la permission **Members (lecture)** ; après l'ajout d'une
permission, l'org doit l'accepter (page de l'installation, « Review request »). Être owner de l'org
ne suffit pas : GitHub ne répond au jeton de l'App que là où elle est installée.
`org_state_pending` : invitation à l'org pas encore acceptée. `team_http_404` : hors de la team de
`MNEMO_GITHUB_TEAM`.

**401 sur `/mcp` ou dans le plugin**

Cause la plus fréquente : la session Claude Code a été lancée depuis un terminal qui n'a pas
`MNEMO_TOKEN` (`echo ${MNEMO_TOKEN:0:6}` n'affiche rien). Ouvrir un nouveau terminal, puis relancer
`claude`.

Sinon, le jeton de `MNEMO_TOKEN` n'existe pas dans la base du serveur (base recréée, `DATABASE_URL`
changée), ou il est expiré ou révoqué. En émettre un nouveau, sans perdre de données :

```sh
pnpm --filter @mnemo/server db:token   # affiche le nouveau jeton une seule fois
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer <jeton>" \
  http://127.0.0.1:8787/api/workspaces      # 200 attendu
```

La commande doit viser la même base que le serveur (`DATABASE_URL`).

**403 `FORBIDDEN_ORIGIN` sur une modification dans l'UI conteneurisée**

L'UI a été ouverte sur `http://localhost:8080` : ouvrir <http://127.0.0.1:8080>, l'origine autorisée
(`MNEMO_WEB_ORIGIN`).

**Le serveur ne démarre pas : `DATABASE_URL` manquante ou Postgres injoignable**

`docker compose ps` doit montrer `db` healthy. Hors conteneur, `DATABASE_URL` vient du `.env` racine
(ou de `apps/server/.env.local`) et vise `127.0.0.1:5432`.

**Le serveur MCP `mnemo` n'apparaît pas ou échoue dans Claude Code**

- Vérifier que le serveur tourne : `curl http://127.0.0.1:8787/api/health`.
- Vérifier que `MNEMO_TOKEN` est **exporté** dans le shell qui a lancé Claude Code.
- `/mcp` dans Claude Code affiche l'état de la connexion.
- Un serveur déclaré par `.mcp.json` doit être approuvé (`claude mcp reset-project-choices` pour
  revenir sur un refus).

**Port déjà utilisé (`EADDRINUSE` sur 8787 ou 5173)**

Un ancien serveur tourne encore, ou le conteneur `server` occupe déjà 8787 pendant `pnpm dev`
(`docker compose stop server web`). `ss -ltnp | grep -E '8787|5173'` donne le PID d'un processus local.
Sinon, changer `MNEMO_PORT`, en reportant la valeur dans `MNEMO_API_TARGET` et
`VITE_MCP_URL`.

**`pnpm install` refuse un script de build**

Seuls `better-sqlite3` (outil d'import SQLite) et `esbuild` sont autorisés (`allowBuilds` dans
`pnpm-workspace.yaml`). Si `better-sqlite3` ne se charge pas, la version de Node ne correspond pas à
son binaire : `nvm use` ou Volta, puis `pnpm install`.

**Erreur de types sur l'API dans le front**

Régénérer le contrat : `openapi:export` côté serveur, puis `api:generate` côté front.

## Structure du dépôt

```
context-hub/
├── apps/
│   ├── web/                    # UI React (Vite) ; Dockerfile + Caddyfile (image de l'UI)
│   │   ├── src/application/    #   ports (interfaces des repositories) et cas d'usage
│   │   ├── src/infrastructure/ #   in-memory (fixtures, ?mock=) et http (openapi-fetch, types générés)
│   │   ├── src/ui/             #   app (routes, layout), components, features/*, styles (tokens, thèmes)
│   │   └── tests/              #   architecture et contrat HTTP
│   └── server/                 # serveur Hono
│       ├── src/application/    #   cas d'usage (contextes, taxonomie, workspaces, auth, MCP)
│       ├── src/infrastructure/ #   db (Drizzle, stores, seed, CLI), config, events, logging
│       ├── src/interfaces/     #   http (routes REST + OpenAPI) et mcp (ressources et outils)
│       ├── drizzle/            #   migrations SQL (Postgres)
│       ├── Dockerfile          #   image du serveur
│       └── openapi.json        #   contrat de l'API (commité)
├── packages/
│   ├── domain/                 # @mnemo/domain : types, schémas zod, règles pures, fixtures
│   └── claude-plugin/          # plugin Claude Code (commands, hooks, scripts, skills)
├── design/                       # kits de design : ui-v1, brand, ux-refonte (lecture seule)
├── .claude-plugin/             # marketplace locale du plugin
├── .github/workflows/ci.yml    # CI
├── docker-compose.yml          # Postgres, serveur et UI (ports sur 127.0.0.1)
├── .env.example                # variables du compose et des scripts (copier en .env)
├── CLAUDE.md                   # règles du monorepo (pour les agents et les humains)
└── ROADMAP.md                  # hors périmètre de la v1
```

## Documentation et limites

| Document                                                               | Contenu                                                            |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`design/ui-v1/SPEC.md`](design/ui-v1/SPEC.md)                         | **Source de vérité** : domaine, design system, écrans, Workspaces. |
| [`apps/server/README.md`](apps/server/README.md)                       | Serveur : surface MCP, connexion à Claude Code, MCP Inspector.     |
| [`packages/claude-plugin/README.md`](packages/claude-plugin/README.md) | Plugin : installation, identité de session, hooks, limites.        |
| [`CLAUDE.md`](CLAUDE.md), `apps/*/CLAUDE.md`                           | Conventions de code, règles de dépendance, interdits.              |
| [`docs/deploiement.md`](docs/deploiement.md)                           | Déploiement sur un VPS : TLS, GitHub App, compose, sauvegardes.    |
| [`ROADMAP.md`](ROADMAP.md)                                             | Hors périmètre de la v1 et risques résiduels acceptés.             |

Principales limites de la v1 :

- **Authentification** : jetons Bearer pour les sessions Claude Code (pas d'OAuth MCP) ; session
  cookie pour l'UI (GitHub App de l'org, ou connexion de dev).
- **Une seule instance** de serveur (verrou au démarrage) et une seule équipe.
- **Déploiement** : compose de production, TLS, sauvegardes vérifiées, secrets en fichiers et
  rotation ([`docs/deploiement.md`](docs/deploiement.md)) ; copie hors site des sauvegardes à
  brancher (voir `ROADMAP.md`).
- **Temps réel de l'UI** (SSE) : chaque changement fait relire tous les abonnés, sans filtrage par
  portée ; la présence (vu il y a, échéances) est relue toutes les 30 s (voir `ROADMAP.md`).
- **Plugin** : une écriture par Bash (`sed -i`, `>`) n'est pas bloquée.
- **Missions** : l'UI et les sessions présentent le même type de jeton ; « validée par un humain »
  est une règle de conduite des skills et un filtre du serveur, pas une frontière de sécurité (voir
  « Portée des jetons » dans `ROADMAP.md`).
