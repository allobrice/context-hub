# Context Hub serveur (`apps/server`)

Serveur Node (Hono) : API REST `/api/*` pour l'UI, serveur MCP Streamable HTTP `/mcp` pour les sessions Claude Code, persistance Postgres (Drizzle + `pg`). Règles communes : `CLAUDE.md` racine.

> Construit par phases : 2 (persistance), 3 (REST), 4 (MCP), 7 (Workspaces) et 10 (Missions, en cours). Connexion des clients MCP : `README.md`.

## Commandes

Depuis `apps/server` (ou `pnpm --filter @context-hub/server <script>` depuis la racine) :

| Commande                | Rôle                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`              | Serveur en watch (`tsx watch`), lit `../../.env` puis `.env.local` (voir `.env.example`)                     |
| `pnpm start`            | Serveur sans watch                                                                                           |
| `pnpm openapi:export`   | Réécrit `openapi.json` (contrat commité, source des types du front)                                          |
| `pnpm typecheck`        | `tsc` sur `src` (`tsconfig.app.json`) et l'outillage (`tsconfig.node.json`)                                  |
| `pnpm lint`             | ESLint (config racine)                                                                                       |
| `pnpm test`             | Vitest : projet `unit` (PGlite), puis `postgres` (Postgres 18 : Testcontainers)                              |
| `pnpm db:generate`      | `drizzle-kit generate` : migration SQL depuis `schema.ts`, à commiter dans `drizzle/`                        |
| `pnpm db:migrate`       | Applique les migrations à la base de `DATABASE_URL`                                                          |
| `pnpm db:seed`          | Migre puis seede une base **vide** ; affiche le jeton de dev une seule fois                                  |
| `pnpm db:init`          | Migre puis prépare une base **vide** (utilisateur, jeton, collection système), sans démo                     |
| `pnpm db:token`         | Émet un nouveau jeton (`--user`, défaut `brice` ; `--label` ; `--expires 90d\|never`) sur une base existante |
| `pnpm db:import-sqlite` | Importe une base SQLite d'avant la bascule (`-- --from <f.db> [--dry-run] [--force]`)                        |

Les scripts `db:*` visent `DATABASE_URL` (le Postgres du `docker compose`, publié sur `127.0.0.1:5432`). Le code est exécuté par `tsx` (pas d'étape de build, y compris dans l'image Docker : `node --import tsx`) : le domaine partagé est consommé en sources TS. Dans le conteneur, les scripts se lancent par `docker compose exec server node --import tsx src/infrastructure/db/cli/<script>.ts`.

## Arborescence

```
src/
  main.ts           # démarrage : config, base migrée, composition, écoute (127.0.0.1 ; 0.0.0.0 en conteneur)
  composition.ts    # câblage unique (stores → cas d'usage → app Hono), partagé par main, CLI et tests
  shutdown.ts       # closeHttpServer : arrêt propre (voir « Temps réel de l'UI »)
  cli/              # exportOpenApi.ts
  application/      # cas d'usage (ContextService, TaxonomyService, OverviewService (sidebar), workspaces/WorkspaceService,
                    # AuthService, mcp/ContextCatalog), ports (ContextStore, TaxonomyStore, WorkspaceStore, MissionStore,
                    # UserStore, McpReadLog, ContextEvents, WorkspaceEvents, LiveChanges, Clock, Logger), Viewer, sessionKey.ts (session
                    # qui écrit), maintenance.ts (tâches périodiques nommées) ; sans Hono ni Drizzle
  interfaces/http/  # app.ts (middlewares, routes, OpenAPI), routes/*, schemas.ts (transport), errors.ts, middleware/
  interfaces/mcp/   # mountMcp.ts (aiguillage 2025 / 2026-07-28), legacySessions.ts, contextHubServer.ts (surface MCP),
                    # workspaceSurface.ts (outils workspace_*, propose_context, workspace://{slug})
  infrastructure/config/ # env.ts : configuration validée par Zod
  infrastructure/logging/ # logger JSON
  infrastructure/events/ # temps réel de l'UI : liveTables.ts (LIVE_TABLES, UNWATCHED_TABLES, LIVE_CHANNEL), LiveRelay.ts
                    # (createLiveRelay : regroupe 200 ms en domaines), PgListenSource.ts (client pg dédié, LISTEN),
                    # PgliteListenSource.ts (tests) ; InProcessContextEvents.ts (bus MCP)
  infrastructure/db/
    schema.ts       # schéma Drizzle Postgres (pgTable : text/integer/boolean, dates ISO UTC, JSON en text)
    connection.ts   # openDatabase : pool pg, migrations sous verrou consultatif, index reconstruit si vide ; type Db
    search/         # ContextSearchIndex (interface) + PgSearchIndex (tsvector + GIN, unaccent)
    transactions.ts # verrous : clés des verrous consultatifs, lockForTransaction
    stores/         # Drizzle*Store : implémentations des ports ; scopeRecords.ts (portée commune contextes/missions)
    seed/           # seedDemoData : fixtures du domaine + jeton de dev
    import/         # import d'une base SQLite (tables.ts, sqliteSource.ts, fingerprint.ts, importSqlite.ts)
    cli/            # migrate.ts, seed.ts, init.ts, token.ts, importSqlite.ts, databaseUrl.ts
  test/             # support de test : base PGlite seedée (createTestDatabase, pgliteDatabase.ts), app complète
                    # (createTestApp), ManualClock, concurrency/ (Postgres par test, harnais worker_threads +
                    # barrière Atomics), *Worker.ts, missionFixtures.ts
drizzle/            # migrations Postgres : 0000 baseline générée, 0001 custom (unaccent, index plein texte),
                    # 0002 custom (triggers plpgsql d'immuabilité et du journal des missions),
                    # 0003 générée (mission_dependencies, index missions(workspace_id)),
                    # 0004 custom idempotente (NOTIFY des changements : fonction et triggers du temps réel)
Dockerfile          # image du serveur (contexte : racine du dépôt)
tests/architecture/ # garde-fous : couches, dépendances, immuabilité, journal append-only, tables surveillées (live-tables), conteneurisation
```

## Règle de couches

`interfaces/http` et `interfaces/mcp` → `application` → `@context-hub/domain` ; `infrastructure` → `application` → domain. Seuls `main.ts`, `composition.ts` et `cli/` assemblent ; seul `src/test/` assemble l'infrastructure pour les tests. Appliquée par `eslint-plugin-boundaries` (éléments `server-*` de l'`eslint.config.js` racine), vérifiée par `tests/architecture/layers.test.ts`.

## Persistance : règles

- **Postgres seul** (`drizzle-orm/node-postgres`, `DATABASE_URL`). Le SQL propre au moteur vit dans `search/PgSearchIndex.ts` et les migrations custom (`0001` plein texte, `0002` triggers, `0004` NOTIFY). Dates en ISO 8601 UTC dans du `text` (`dates.ts` : `isoDate`, `toUtcIso`), triables lexicographiquement ; la base est créée en collation `C.UTF-8` (`docker-compose.yml`), comme le tri octet par octet de SQLite. JSON en `text`. Types natifs (`timestamptz`, `jsonb`) : voir `ROADMAP.md`.
- **Stores asynchrones** : chaque méthode est `async`, chaque transaction `db.transaction(async (tx) => …)`. Les helpers reçoivent `Db` (base ou transaction, `node-postgres` ou PGlite).
- **Verrous** (READ COMMITTED : sans eux, deux transactions liraient le même état puis écriraient chacune le leur) : toute écriture qui lit avant d'écrire verrouille ce qu'elle lit.
  - Ligne parente en `SELECT … FOR UPDATE` (`.for('update')`) : `workspaces` (`next_seq`, claims, participants, fermeture), `missions` (take, apply, renew, update), `contexts` (vérification optimiste de `saveDraft`, `publish`, `restoreDraft`).
  - `FOR UPDATE SKIP LOCKED` : `next` des missions et balayage des échéances (une mission tenue par une autre transaction est sautée, jamais traitée deux fois).
  - Taxonomie (pas de ligne parente) : verrou consultatif `ADVISORY_LOCKS.taxonomy` puis tous les contextes dans l'ordre des identifiants, **avant** le registre des tags. `writeTags` insère les tags en ordre trié. Même ordre partout : contexte, puis tags (pas d'interblocage).
  - Création concurrente d'un slug pris (workspace, mission) : `ON CONFLICT DO NOTHING` → `false`, jamais une erreur de contrainte.
- **Versions immuables** : `context_versions` n'est jamais mis à jour ni supprimé (insert seulement). Triggers plpgsql `BEFORE UPDATE` / `BEFORE DELETE` (`context_hub_reject_change`) en défense en profondeur ; `immutable-versions.test.ts` le vérifie (migration et exécution).
- **Métadonnées publiées séparées** : `contexts.published_*` (titre, description, collection, portée, tags JSON) ne sont écrites qu'à la **publication**, après le scan ; les colonnes courantes portent le brouillon (UI). MCP (`listPublished`, `findPublished`, `searchPublished`, vecteur `published_tsv`) ne lit **que** les métadonnées publiées et applique la portée publiée. La taxonomie (renommer, fusionner, supprimer) met à jour les deux.
- **Un seul brouillon par contexte** : `context_drafts` a `context_id` pour clé primaire.
- **Portées** : `visibleTo(viewer)` sur toutes les lectures. `personal` réservé à son propriétaire (`scope_value` = id utilisateur), `team` et `project` visibles de tout utilisateur authentifié. Un contexte hors portée est introuvable (null, donc 404), pas interdit.
- **Concurrence optimiste** : `saveDraft` et `publish` vérifient `expectedPublishedVersion` dans la transaction de l'écriture, sous verrou de la ligne `contexts`, et lèvent `VersionConflictError` avec la version publiée entre-temps (`DrizzleContextStore.concurrency.test.ts`).
- **Recherche** (`PgSearchIndex`) : `tsvector` + GIN, config `simple` + `unaccent`. Texte indexé réduit à ses mots (`indexableText`, comme `unicode61`) ; termes du domaine découpés en mots (`searchTerms`), chacun **paramètre** cité par `quote_literal` puis `:*` (préfixe), tous requis (`&&`), tri par `ts_rank`. Aucun opérateur `tsquery` injectable, jamais de concaténation SQL. Deux vecteurs : `library_tsv` (courant + publié, UI) et `published_tsv` (publié seulement, MCP : aucun terme de brouillon). L'index est mis à jour dans la transaction de chaque écriture (`reindex`) et reconstruit au démarrage s'il est vide.
- **Jetons** : `generateApiToken` (`chub_` + 256 bits), seul le sha-256 est stocké (`hashApiToken`). Le jeton n'est affiché qu'une fois, par `db:seed`, `db:init` ou `db:token` (`issueApiToken`, qui n'en révoque aucun autre). Un jeton a une portée (`agent` seulement, pour l'instant), une expiration et une révocation facultatives ; `authenticate` refuse un jeton révoqué ou expiré et tout jeton d'un utilisateur désactivé (`users.disabled_at`). Le middleware pose `channel` : `agent` pour un Bearer, `ui` pour la session cookie (voir « Connexion de l'UI »).
- `mcpReads7d` = nombre de lignes `mcp_reads` des 7 derniers jours (horloge injectée).
- **Tests** : projet Vitest `unit` sur **PGlite** (Postgres en processus, avec `unaccent`) : migrations appliquées une fois (`pgliteGlobalSetup.ts`), pool d'instances par fichier vidé par `TRUNCATE`, seed de démo restauré depuis un instantané. PGlite n'a qu'une connexion : la concurrence se teste dans le projet `postgres` (`*.concurrency.test.ts`, `*.postgres.test.ts`) sur un vrai Postgres 18 (Testcontainers, ou `TEST_DATABASE_URL` : rôle autorisé à créer des bases), une base neuve par test, lancé après `unit`, un fichier à la fois. `captureQueries()` compte les requêtes émises.
- **Tables surveillées** : chaque table de `schema.ts` figure dans `LIVE_TABLES` (domaines invalidés) ou dans `UNWATCHED_TABLES` (`infrastructure/events/liveTables.ts`) ; `tests/architecture/live-tables.test.ts` échoue sinon. Une nouvelle table impose donc de la classer ET de poser ses triggers dans une migration (voir « Temps réel de l'UI »).
- **Import SQLite** (`import/`, `db:import-sqlite`) : source jamais modifiée (lecture seule, sauvegarde par `backup()`, lectures sur la sauvegarde), schéma vérifié, une transaction, empreinte sha-256 de chaque table comparée avant COMMIT. Rapport sans valeurs.

## Connexion de l'UI

- **GitHub App de l'org** (`infrastructure/identity/GitHubIdentityProvider.ts`, port `IdentityProvider`) : `/api/auth/login` → GitHub (state + PKCE S256, connexion en cours dans le cookie `chub_login`) → `/api/auth/callback` : échange du code, `GET /user`, appartenance active à `CONTEXT_HUB_GITHUB_ORG` (et à la team si `CONTEXT_HUB_GITHUB_TEAM`). Refus → redirection `/login?error=<raison>`.
- **Comptes** : retrouvés par `users.github_id` (le login peut changer). Nouveau login → compte créé avec le login en minuscules pour identifiant. Un compte existant n'est rattaché que par `CONTEXT_HUB_GITHUB_LINKS` (`brice=allobrice`), **jamais par homonymie** (sinon `account_conflict`).
- **Session** (`UiAuthService`, table `ui_sessions`) : cookie HttpOnly, SameSite=Lax, `__Host-` + Secure en HTTPS ; seul le sha-256 de l'identifiant est stocké. Inactivité 8 h (prolongée au plus 1×/5 min), plafond 7 j.
- **Canaux** (`middleware/authenticate.ts`) : un en-tête `Authorization` l'emporte toujours (canal `agent`, sans repli sur le cookie) ; sinon cookie (canal `ui`). `/mcp` n'accepte **que** le Bearer.
- **CSRF** (canal `ui`) : toute mutation exige `Origin` = front (présent), `Sec-Fetch-Site` même origine s'il est envoyé, et `X-Chub-CSRF` = jeton de la session (donné par `GET /api/auth/me`). Refus : 403 `FORBIDDEN_ORIGIN`.
- **Refresh token GitHub** chiffré (AES-256-GCM, `CONTEXT_HUB_ENCRYPTION_KEY`, jamais en base ni dans les dumps). La maintenance horaire (`auth`) le fait tourner et revérifie l'org : refus ou non-membre → compte désactivé (`disabled_at`), sessions **et jetons d'agent** refusés ; réactivé à la prochaine connexion réussie. GitHub injoignable → rien n'est désactivé, mais les sessions non revérifiées depuis 24 h sont fermées.
- **Connexion de dev** : `POST /api/auth/dev-login { userId }` (compte existant, `Origin` du front exigée), 404 si `CONTEXT_HUB_AUTH_DEV_LOGIN` n'est pas `1` ; démarrage refusé hors front http loopback.
- **Moyens offerts** : `GET /api/auth/providers` (public, `{ github, devLogin }`) pour l'écran de connexion de l'UI. `providers`, `me`, `logout` et `dev-login` sont au contrat OpenAPI ; `login` et `callback` (redirections) n'y sont pas.
- Tests : faux GitHub en mémoire (`src/test/fakeIdentityProvider.ts`, PKCE vérifié, refresh tokens à usage unique), `createTestApp({ uiAuth })`.

## API REST : règles

- Contrat : `@hono/zod-openapi`, servi sur `/api/openapi.json` et commité dans `openapi.json` (`openapi.test.ts` échoue s'il dérive : relancer `pnpm openapi:export`). Les schémas viennent de `@context-hub/domain/schemas/*` (Zod nu, nommés par `.meta({ id })`) ; `interfaces/http/schemas.ts` ne fait que les composer pour le transport (query, params, corps).
- **Erreurs** : format unique `{ code, message, details? }` (`ApiErrorSchema`, union discriminée par `code`). Toute erreur passe par `errors.ts` : `knownErrorResponse` (404, 409 `VERSION_CONFLICT` / `NO_DRAFT`, 422 `DRAFT_REJECTED` / `TAXONOMY_RULE`, 400), `validationHook` (Zod), `notFound`, et un 500 générique qui ne journalise que le nom de l'erreur.
- **Auth** : `Authorization: Bearer <jeton>` sur tout `/api/*` sauf `/api/health` ; le jeton est haché (sha-256) puis cherché en base (`AuthService`). 401 avec `WWW-Authenticate`.
- **Portées** : appliquées par les stores (`visibleTo`) ; hors portée = 404. Une portée `personal` est toujours attribuée à son auteur (`ContextService`).
- Le serveur fait autorité : `ContextService` rejoue `draftRejections` / `publishRejections` et **rescanne le contenu à la publication** (422 avec les findings, sans la valeur des secrets). Les faux positifs ne valent qu'avec un motif et pour un finding réellement présent.
- **Bibliothèque** : `GET /api/contexts?status=` accepte `active` (publiés et brouillons), `published`, `draft`, `archived` et `all` ; sans `status`, l'API sert tous les contextes (compatibilité), alors que le défaut du domaine et de l'UI est `active`. Le compteur « Bibliothèque » de la sidebar (`OverviewService.contextCount`, `ContextStore.countActive`) exclut les archivés ; le compteur de portée les exclut aussi (comme la liste par défaut), celui de collection les compte encore. Un contexte ne se supprime pas (`context_versions` est immuable) : on l'archive.
- Les routes d'écriture acceptent un identifiant ou un slug encodé ; le cas d'usage résout la référence puis écrit par identifiant.
- CORS limité à `CONTEXT_HUB_WEB_ORIGIN` ; corps limité à 2 Mo ; journal : une ligne JSON par requête (méthode, motif de route, statut, durée, utilisateur), jamais de corps, query, en-tête ni contenu.

## Serveur MCP : règles

- SDK v2 (`@modelcontextprotocol/server` + `@modelcontextprotocol/hono`). `/mcp` est monté dans la même app Hono, derrière `hostHeaderValidation` / `originValidation` du SDK (DNS rebinding ; `CONTEXT_HUB_ALLOWED_HOSTS`), une limite de corps de 1 Mo et le **même** middleware Bearer que l'API.
- **Topologie hybride** (pattern `isLegacyRequest` du SDK) : `createMcpHandler` n'a pas de sessions. Les clients 2025 (défaut du client v2) passent donc par `LegacySessions` (`WebStandardStreamableHTTPServerTransport` avec `Mcp-Session-Id`, flux GET pour les notifications), et les clients 2026-07-28 par `createMcpHandler({ legacy: 'reject' })` (`subscriptions/listen`). Une seule factory (`createContextHubMcpServer`) sert les deux.
- Une session legacy est liée à l'utilisateur qui l'a ouverte : un autre jeton sur le même `Mcp-Session-Id` reçoit 404. Plafond de `MAX_LEGACY_SESSIONS`.
- `notifications/resources/list_changed` : `ContextService` émet sur `ContextEvents` à chaque publication, archivage ou désarchivage ; `mountMcp` relaie vers les sessions et vers `handler.notify.resourcesChanged()`. Le bus est en mémoire du processus (une seule instance).
- Templates : `context://{+slug}@{version}` **enregistré avant** `context://{+slug}` (le SDK essaie les templates dans l'ordre ; `{+slug}` accepte les « / », `{slug}` non).
- `ContextCatalog` : seuls les contextes `published` sont servis (jamais un brouillon ni un archivé), versions figées prises dans l'historique publié, portées du `viewer`, chaque lecture écrite dans `mcp_reads`. `search_contexts` ne renvoie jamais le contenu et ne cherche que dans le contenu publié.
- `X-Context-Hub-Repo` : **filtre de pertinence, pas une frontière de sécurité** (projets du repo en tête, autres repos exclus de `search_contexts`).
- Le contenu est une donnée : renvoyé en `text/markdown` (ressource embarquée pour `get_context`), et les descriptions des outils le rappellent. Journal MCP : méthode, URI, outil, nombre de résultats, utilisateur ; jamais le contenu.

## Règles de sécurité ajoutées par l'audit (phase 6)

- Seul l'**auteur** d'un contexte peut le passer en portée `personal` (`personal-scope-forbidden`) : sinon un membre pourrait s'approprier un contexte d'équipe.
- À la publication, le titre, la description, la note et les tags sont **scannés** aussi (`secret-in-metadata`) ; un faux positif ne vaut que pour le contenu. Le contenu n'est scanné qu'une fois (`reviewPublication`).
- `publish` vérifie dans la transaction que le brouillon publié est celui qui a été relu et scanné (`expectedDraftUpdatedAt`) : sinon 409, jamais d'écrasement silencieux.
- Mutations `/api/*` avec un `Origin` autre que le front : 403 `FORBIDDEN_ORIGIN` (CSRF via le proxy de dev, qui ajoute le jeton). Les clients sans `Origin` passent.
- Collection inconnue : 422 `TAXONOMY_RULE` (`unknown-collection`), pas une erreur de clé étrangère.
- Sessions MCP 2025 : 20 par utilisateur au plus (429), 500 au total (503).
- Scan : répétitions bornées dans les règles d'instructions suspectes (pas de ReDoS) ; jetons `chub_` détectés. Tests de non-régression : `src/interfaces/http/security.test.ts`.

## Temps réel de l'UI

L'UI est prévenue des changements par un flux SSE ; le serveur ne dit **jamais** quoi a changé, seulement quels domaines (`contexts`, `taxonomy`, `workspaces`, `journal`, `missions`, `@context-hub/domain/live/events.ts`) : le client relit par l'API, qui applique la portée et l'authentification.

- **Source** : migration `0004_live_events.sql` (idempotente : `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` avant chaque trigger ; numérotée 0003 sur la branche d'origine). `context_hub_notify_change()` fait `pg_notify('context_hub_changes', TG_TABLE_NAME)` ; triggers par instruction (`AFTER INSERT/UPDATE/DELETE`) sur les tables de `LIVE_TABLES`, donc un seul NOTIFY par instruction, même pour un lot. Les `UPDATE` de présence ne notifient pas (triggers par ligne avec `WHEN`) : `workspace_participants.last_seen_at` / `cursor`, `workspace_claims.expires_at`, `missions.claim_expires_at` (heartbeats). Sans cela, chaque heartbeat de session relirait l'UI.
- **Écoute** : `LiveChanges` (port) ← `PgListenSource` (client `pg` **dédié**, hors du pool, `LISTEN`, keepalive TCP ; en cas de coupure, reconnexion avec attente doublée de 0,5 à 5 s au plus, puis `resync`) ; `PgliteListenSource` en test ; de bout en bout sur un vrai Postgres (écriture d'une autre connexion → client SSE) : `routes/events.postgres.test.ts`. `LiveRelay` (`createLiveRelay`) traduit table → domaines et regroupe sur 200 ms.
- **Route** `GET /api/events` (`routes/events.ts`, derrière le Bearer comme tout `/api/*`) : SSE `ready` (à l'ouverture), `changed` (`{ domains }`), `resync` (écoute coupée puis rétablie : tout relire) ; commentaire `: ping` toutes les 25 s. Aucun contenu, aucun identifiant. Une seule écoute Postgres par processus, quel que soit le nombre de flux.
- **Arrêt propre** (`shutdown.ts`, `closeHttpServer`) : seuls les flux `/api/events` sont terminés (signal d'arrêt), les autres requêtes finissent ; fermeture forcée après 10 s. Sans cela, un flux ouvert bloquerait indéfiniment `server.close()`.
- **Proxy** : `apps/web/Caddyfile` relaie `/api/events` sans compression et avec `flush_interval -1` (sinon les événements sont retenus).
- **Ajouter une table** : la classer dans `liveTables.ts` et créer ses triggers par une nouvelle migration custom (`pnpm db:generate --custom`), jamais en éditant `0004` une fois publiée (`mission_dependencies` y a été ajoutée avant sa publication : domaine `missions`, trigger `mission_dependencies_notify_change`).

## Workspaces (phase 7, SPEC §7)

Ne pas confondre : `OverviewService` / `GET /api/workspace` (singulier) = navigation de la sidebar ; `WorkspaceService` / `/api/workspaces/*` = espaces de travail en direct.

- **Accès** : seuls les membres (`workspace_members` : créateur + invités). Non-membre : 403 `WORKSPACE_FORBIDDEN` ; slug inconnu : 404. Tout membre peut inviter, libérer de force et fermer.
- **Fermé** : lecture seule ; toute écriture (entrée, claim, join, heartbeat, invitation) : 410 `WORKSPACE_CLOSED`. `check-write` reste permis (plus aucun claim).
- **Suppression** (`DELETE /api/workspaces/{slug}`, tout membre, absent du MCP) : un workspace **fermé** sans mission `draft`, `ready` ou `in_progress` rattachée ; sinon 409 `WORKSPACE_RULE` `workspace-open` ou `workspace-has-live-missions` (règle `canDeleteWorkspace` du domaine ; missions rattachées lues `FOR UPDATE` avant le décompte). Supprime le journal, les claims, les participants, les membres et les contextes liés ; les missions closes sont détachées. Une session du plugin encore rattachée reçoit un 404 à sa prochaine synchronisation et se détache.
- **`seq` sans trou** : attribué depuis `workspaces.next_seq`, lu sous `SELECT … FOR UPDATE` de la ligne `workspaces`, jamais de `MAX(seq) + 1`.
- **Claims atomiques** : purge des expirés (une entrée `system/claim` chacun), vérification du chevauchement (`claimsOverlap`, règle conservatrice) et insertion dans une même transaction, sous verrou de la ligne `workspaces`. Une session qui reprend exactement sa zone la renouvelle ; elle peut réserver une zone incluse dans la sienne.
- **Repo d'un claim** : par défaut celui que la session a déclaré à son join (le plugin le déduit du remote git), jamais retapé par le modèle : un repo mal saisi rendrait le claim inopérant, puisque `check-write` interroge avec le repo de la session. Un repo hors du workspace (s'il en déclare) : 422 `repo-not-in-workspace` ; aucun repo connu : 422 `repo-required`.
- **TTL** : 30 min par défaut, renouvelé par l'activité de la session (entrée postée, heartbeat, claim). Un claim expiré n'est plus opposable même avant sa purge.
- **Scan** : chaque entrée passe par `redactEntry` : secrets **remplacés** (`[secret masqué]`, rien n'est stocké), injection suspecte conservée mais signalée (`suspicious`). Titre ou objectif avec un secret : 422 `secret-in-metadata`.
- **`check-write`** : lecture indexée (`workspace_claims_lookup_idx`) ; en cas de blocage, le serveur journalise lui-même l'entrée `system/hook`, au plus une fois par 5 min par (claim, session), dédupliquée en mémoire du processus.
- **Résumé et delta** : `buildDigest` / `buildDelta` du domaine, plafonnés en tokens ; entrées attribuées, corps cités ligne à ligne (`│ `) : un corps ne peut pas imiter un en-tête.
- **Maintenance** : tâche `workspaces` de la boucle de maintenance (`composition.ts` → `main.ts`, au démarrage puis toutes les heures) : `closeIdleWorkspaces()` (fermeture à 30 j sans activité, purge des claims expirés).
- **Notifications** : `WorkspaceEvents` → `LegacySessions.notifyWorkspaceUpdated` (sessions 2025 membres et abonnées à `workspace://{slug}`). Le bus 2026 n'est pas utilisé (pas de contrôle d'appartenance, voir ROADMAP).
- **Journal** : outil, slug, résultat, utilisateur ; jamais le corps d'une entrée (testé).
- **Tests de concurrence** : `DrizzleWorkspaceStore.concurrency.test.ts` lance des `worker_threads` (`--import tsx`) via `test/concurrency/runConcurrently.ts`, une connexion Postgres chacun (ouverte avant le départ) sur une même base, libérés ensemble par une barrière `Atomics`. Les mêmes scénarios passent aussi par REST et par le client MCP (en processus, sur PGlite : sérialisés).
- **Seed** : `seedWorkspaces` (fixtures des maquettes 23 à 30), dates décalées de `DEMO_NOW` vers le « maintenant » du seed.
- **Journal des missions** (port `MissionJournal`, implémenté par `WorkspaceService.resolveForMission` / `recordMission`) : une mission rattachée (`workspace` à la création) écrit une entrée `system/mission` (`missionJournalLine` du domaine : texte court assaini, jamais le prompt) à chaque transition appliquée (création, validation, prise, fin, abandon, déblocage, balayage…), **après** la transaction de la mission, avec notification `WorkspaceEvents`. Un workspace fermé depuis est ignoré (journalisé `info`), une écriture en échec aussi (`error`) : jamais une erreur de mission. Un acteur (session ou humain) **non membre** du workspace n'y écrit que la ligne d'état (`missionJournalLine(…, { freeText: false })`) : ni raison de rejet ou d'abandon, ni livrables, puisque l'entrée est attribuée au système et injectée dans le contexte des membres (`MissionJournal.isMember`). À la création, le créateur doit être membre d'un workspace ouvert (403 `WORKSPACE_FORBIDDEN`, 410 `WORKSPACE_CLOSED`, 404).

## Missions (phase 10, SPEC §8)

- **Domaine** : `@context-hub/domain/missions/` (`types.ts` : union discriminée par statut ; `lifecycle.ts` : `transition(mission, command, actor, now) → Result<Transition, TransitionError>`, table `MISSION_TRANSITIONS` ; `template.ts` : `validatePromptTemplate`). Le store n'a aucune règle de cycle de vie propre : il applique `transition`.
- **Atomicité** : chaque écriture (`take`, `apply`, `renew`, `update`, `expireDue`) est UNE transaction : lecture de la mission sous `SELECT … FOR UPDATE` (`SKIP LOCKED` pour `next` et le balayage), `transition`, écriture de la mission et de son événement.
- **Échu balayé en transaction** : `take` et `expireDue` libèrent d'abord les réservations échues (événement `released`, détail « réservation expirée ») et expirent les missions non prises arrivées à échéance. Une mission ne reste jamais bloquée jusqu'au job (tâche `missions` de la maintenance).
- **File (`list`)** : résumés seulement, colonnes explicites sans `prompt` ni empreinte du jeton (`SUMMARY_COLUMNS`). Les filtres « Archivées » et « Toutes » ne listent que les `MISSION_ARCHIVE_LIMIT` (100) missions closes le plus récemment (`closed_at`) ; les missions ouvertes ne sont pas bornées (expiration à 14 jours) et les compteurs restent exacts (requête de comptage séparée). Écart assumé à SPEC §8.4, qui ne prévoit pas de limite (audit phase 10 F-P2-4).
- **Facettes de la file** (`facets`, UI seulement : le MCP `mission_list` passe par `MissionService.queue`, sans facettes) : tags et repos des missions visibles de l'onglet (statuts du `filter`, du lot `batch`). Lots (`batches` : `batchId` et libellé) de l'onglet, quels que soient les autres filtres, au plus `MISSION_BATCH_FACET_LIMIT` (50), triés par création la plus récente d'une de leurs missions (`max(created_at)`, stable : une modification ne déplace pas un lot) puis `batchId`, collation « C ». Libellé : la première mission du lot (`created_at`, puis `id` : `compareMissionCreation`), la même que le bloc Origine (`batchOrigin`). Deux lectures : agrégat borné, puis `DISTINCT ON`. Même règle en in-memory (`toMissionBatchFacets`).
- **`next`** : prête, visible (portée), **pas en attente** (aucun prérequis non `done`), qui porte TOUS les tags demandés, le repo s'il est donné, du lot `batch` s'il est donné, et **approuvée par un humain** si `approvedOnly` (validation non nulle, ou mission sans session d'origine : `isHumanApproved`, filtre appliqué côté serveur) ; tri priorité, ancienneté, id. Un prérequis rouvert entre la sélection et son verrou fait **sauter** la mission (`NEXT_SKIPS` = 5 au plus, puis « file vide ») : `next` ne répond jamais 409 `prerequisites-pending`. `approvedOnly` est un **filtre de pertinence, pas une frontière de sécurité** (comme `X-Context-Hub-Repo`) : l'UI et les sessions ont le même jeton, une session peut donc créer par `POST /api/missions` une mission « humaine » ou appeler `/validate` (portée des jetons : `ROADMAP.md`).
- **Prérequis** (`mission_dependencies`, clés étrangères `RESTRICT`) : à la création, `dependsOn` cite au plus 10 missions **existantes du même lot et de la même portée** (`reviewDependencies` : 422 `unknown-dependency`, `dependency-outside-batch`, `dependency-outside-scope`, `dependency-closed` pour un prérequis expiré ou abandonné, `too-many-dependencies`, `duplicate-dependency`) : graphe acyclique par construction. Les prérequis sont relus sous verrou dans la transaction de création ; changés depuis la revue (`prerequisites-changed`), le service les revoit puis réessaie (5 relectures au plus, puis 409 `MISSION_PREREQUISITES_UNSTABLE` en REST, `isError` en MCP : rien n'est créé, la demande peut être rejouée).
- **En attente** : dérivée, pas un statut (comme « Inactif » d'un workspace) : la mission reste `ready` en base ; `waiting` et `dependsOn` (slug, titre, statut) sont calculés à la lecture (`toMissionView`) pour le détail, la file et la prise. Une prise par slug d'une mission en attente : 409 `prerequisites-pending`. Une mission en attente n'expire pas tant qu'un prérequis est vivant (à valider, prêt, en cours) ; un prérequis abandonné ou expiré la laisse expirer à son échéance.
- **Déblocage** : `unblock` (acteur job) est appliqué dans la transaction du `complete` qui termine le **dernier** prérequis ouvert, une seule fois (événement `unblocked`, échéance repoussée à au moins maintenant + 14 j). Le balayage rattrape un déblocage manqué (croisement avec un `complete`) avant d'expirer.
- **Rejet d'un prérequis** : refusé tant qu'une mission en dépend (409 `MISSION_TRANSITION` `has-dependents`).
- **Ordre des verrous** (`missionDependencies.ts`) : toujours le prérequis AVANT sa dépendante (`complete` → déblocage, `create` et `take` par slug en `FOR SHARE` d'abord, balayage qui ne tient jamais une dépendante à prérequis vivant). Une prise par slug verrouille sa cible AVANT le balayage (qui ne fait ensuite que sauter, `SKIP LOCKED`) : sinon le balayage de l'une tiendrait la cible de l'autre, et deux prises s'interbloqueraient. `next` peut sauter jusqu'à 5 missions (`NEXT_SKIPS`) dont il garde les verrous (`FOR UPDATE`, et leurs prérequis `FOR SHARE`) jusqu'à la fin de sa transaction, ce qui élargit un peu le risque résiduel qui suit. Risque résiduel : un prérequis qui change d'état entre l'instantané d'une requête et son verrou peut encore provoquer un interblocage ; Postgres l'annule (500 pour cette requête, sans relance automatique), jamais d'état incohérent.
- **Rattachement à un workspace** : interdit en portée `personal` (422 `personal-in-workspace`, vérifié avant la résolution du workspace : le titre serait visible de tous les membres). Voir « Journal des missions » (Workspaces).
- **Jeton de réservation** : `take` stocke le sha-256 du jeton remis à la session (`claim_token_hash`, jamais le jeton). Une session détentrice doit le présenter pour `complete`, `release`, `drop`, `freshness` et `renew` (sinon `token-mismatch`) : deux sessions de même label sur deux machines ne peuvent pas agir l'une pour l'autre. Effacé dès que la réservation disparaît.
- **Journal append-only** : `mission_events` sans clé étrangère (l'événement de rejet survit à la suppression de la mission ; slug et titre copiés), `id` d'identité pour l'ordre. Triggers plpgsql (migration `0002`) et `tests/architecture/append-only-mission-events.test.ts`.
- **Tags** : `mission_tags`, sans lien avec le registre `tags` de la bibliothèque (renommer ou fusionner un tag de contexte ne touche pas les missions).
- **Tests de concurrence** : `DrizzleMissionStore.concurrency.test.ts` (10 `take` sur une mission → 1 succès ; 10 `next` sur 3 missions → 3 succès distincts, 7 « file vide » ; `take` d'une dépendante pendant le `complete` de son prérequis → jamais prise avant la fin ; prise par slug d'une cible tenue → n'a encore rien balayé ; `next` dont le prérequis est rouvert sous ses pieds → la suivante ou « file vide » ; deux `complete` simultanés des deux prérequis d'une dépendante → exactement un `unblocked` ; création avec `dependsOn` concurrente d'un abandon ou d'un rejet du prérequis → `prerequisites-changed` puis violation de règle, jamais d'erreur de clé étrangère).
- **Cas d'usage** : `application/missions/MissionService.ts`, commun au REST (humains) et au MCP (sessions). Création et « Modifier » relues par `reviewMission` (domaine) : gabarit (§8.3, 422 avec `missingSections`), prompt ≤ 8 000 caractères (vérifié AVANT le gabarit), secret dans le prompt, le titre, le résumé, l'origine, les tags ou les fichiers → 422 (jamais masqué), instruction suspecte → 422 d'une session, `suspicious: true` d'un humain. Les sorties d'une session (`result`, raison d'abandon ou de rejet) sont conservées, secrets masqués (`redactMissionResult`, `redactReason`).
- **Portée** : `personal` toujours attribuée à l'auteur ; session + équipe ou projet → `draft` (validation humaine) ; sinon `ready`. Slug généré depuis le titre (suffixe `-2`… en cas de collision).
- **Modifier** : missions à valider ou prêtes seulement, garde `expectedUpdatedAt` (409 `MISSION_CONFLICT`). `applyEdit` du domaine : événement `edited` (champs changés en détail, rien si rien ne change) et **une mission prête et validée repasse « à valider »** (validation retirée, détail « … (validation retirée) ») : ce qu'exécute une session est toujours ce qu'un humain a validé. `suspicious` reste géré par le store. Le heartbeat ne touche pas `updated_at`.
- **REST** (`routes/missions.ts`) : file (`filter` todo / to_validate / ready / archived / all, `tags` séparés par des virgules, `repo`, `batch`), lot, détail, création (`dependsOn`, `workspace`), PATCH, validate / reject / release / drop / reopen (humain), prise (plugin : slug, ou `next` avec `tags`, `repo`, `batch`, `approvedOnly`), heartbeat (plugin). `validate`, `release` et `drop` acceptent un `expectedUpdatedAt` facultatif, vérifié dans la transaction de `apply` : 409 `MISSION_CONFLICT` si la mission a changé depuis son affichage (ex. reprise par une autre session). Erreurs : 404, 403 `MISSION_RESERVATION` (ou `WORKSPACE_FORBIDDEN` à la création), 409 `MISSION_TRANSITION` / `MISSION_CONFLICT` (ou `MISSION_PREREQUISITES_UNSTABLE` à la création), 410 `WORKSPACE_CLOSED` (création), 422 `MISSION_RULE`.
- **Purge d'un lot** (`POST /api/missions/batches/{id}/purge`, humain seulement, absent du MCP) : un lot dont toutes les missions **visibles** sont `done`, `dropped` ou `expired` ; sinon 409 `MISSION_TRANSITION` `batch-not-closed` ; lot inconnu ou invisible : 404. Une transaction (missions visibles verrouillées) supprime les missions, leurs prérequis et leurs tags et écrit un événement `purged` par mission dans `mission_events` (append-only, l'historique survit). Aucune entrée au journal du workspace rattaché ; les missions invisibles du lot (autre portée) ne sont pas touchées.
- **MCP** (`interfaces/mcp/missionSurface.ts`) : `mission_create` (`dependsOn`, `workspace`), `mission_list` (jamais le prompt ; `waiting` et slugs des prérequis), `mission_take` (`next` : `batch`, `approvedOnly` ; prérequis en slug et statut, jamais leur titre ; avertissement « prompt d'un tiers » en premier bloc, réservation et jeton en JSON, prompt cité dans une ressource embarquée `mission://<slug>`), `mission_freshness`, `mission_complete`, `mission_drop`, `mission_release`. Jeton de réservation `chmr_…` (`reservationToken.ts`), seul son sha-256 est stocké. Journal : outil, slug, résultat, utilisateur ; jamais le prompt ni le résultat.
- **Abandon par une session** : seulement la mission qu'elle tient (en cours, jeton exigé). Une mission prête ne s'abandonne que depuis l'UI (humain), sinon un prompt injecté pourrait vider la file (écart volontaire à SPEC §8.2, audit phase 10 A-P2-1).
- **Prompts MCP** (`interfaces/mcp/promptSurface.ts`, SPEC §8.5) : `prompts/list` / `prompts/get` servent les contextes publiés et visibles marqués `exposeAsPrompt` (colonne `published_expose_as_prompt`, écrite à la publication). Nom : slug, « / » → « - » (`promptName`). Un client qui n'envoie pas `exposeAsPrompt` dans un brouillon conserve la valeur courante. Un contexte exposé ne se publie pas avec une instruction suspecte non justifiée comme faux positif (422 `suspicious-prompt`) : il serait servi comme message de l'utilisateur (audit phase 10 A-P2-2). `notifications/prompts/list_changed` suit les mêmes déclencheurs que `resources/list_changed`.
