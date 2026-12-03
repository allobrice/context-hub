# Mises à jour en temps réel de l'UI : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** toute écriture committée en base rafraîchit d'elle-même les écrans ouverts de l'UI Context Hub.

**Architecture:** des triggers SQL font `pg_notify('context_hub_changes', <table>)` ; le serveur garde
une connexion `LISTEN`, regroupe les tables en domaines et les relaie sur `GET /api/events` (SSE) ;
un seul onglet du navigateur ouvre le flux et le partage aux autres (`navigator.locks` +
`BroadcastChannel`) ; un hook traduit chaque domaine en invalidations TanStack Query.

**Tech Stack:** Postgres 18 (plpgsql, LISTEN/NOTIFY), PGlite 0.6.1 (tests), `pg` 8, Hono 4 +
`@hono/zod-openapi` (`streamSSE`), React 19, TanStack Query 5, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-live-updates-design.md` (à lire avant chaque tâche).

## Global Constraints

- Règles de `CLAUDE.md` (racine), `apps/server/CLAUDE.md`, `apps/web/CLAUDE.md` : pas de `any`, de `!`
  ni de `as` (sauf `as const`) ; exports nommés ; imports relatifs avec extension `.ts`/`.tsx` ;
  domaine importé par `@context-hub/domain/<chemin>.ts` ; couches eslint-boundaries inchangées.
- `packages/domain` : seule dépendance externe `zod`, ni `node:*` ni DOM.
- Fin de chaque tâche : `pnpm -r typecheck && pnpm -r lint && pnpm -r test` au vert (Docker démarré
  pour les projets `postgres` et `contract`).
- Canal Postgres : `context_hub_changes`. Charge utile : nom de table seulement.
- Domaines : `contexts`, `taxonomy`, `workspaces`, `journal`, `missions`.
- Colonnes ignorées : `workspace_participants.last_seen_at`, `workspace_participants.cursor`,
  `workspace_claims.expires_at`, `missions.claim_expires_at`.
- Tables non surveillées : `users`, `api_tokens`, `mcp_reads`, et `context_search` (index plein
  texte, toujours réécrit avec `contexts`).
- Le flux ne transporte jamais de contenu ni d'identifiant.
- Verrou et canal navigateur : `context-hub-live`.
- Commits sur `feat/live-updates`, message en français, terminé par
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Pas de push sans accord.

## Review Focus

1. **Serveur relancé pendant que l'UI est ouverte** : l'UI doit se reconnecter et tout relire
   (`resync`), sans rester figée sur des données périmées. Test : Task 7, « reconnexion après erreur
   d'EventSource → resync ».
2. **Postgres redémarré, serveur vivant** : la connexion `LISTEN` doit se rouvrir et émettre `resync`.
   Test : Task 4, « pg_terminate_backend du listener → resync ».
3. **Fermeture de l'onglet meneur** : un autre onglet doit reprendre le flux. Test : Task 7,
   « libération du verrou → le suiveur ouvre l'EventSource ».
4. **Journal long déjà paginé vers le passé** : un événement ne doit pas le recharger depuis zéro.
   Test : Task 8, « journal → invalide tail, jamais journal ».
5. **Enregistrement explicite dans l'éditeur** : la relecture qui suit ne doit pas afficher le
   bandeau. Test : Task 9, « pas de bandeau après son propre enregistrement ».

---

### Task 1: Schéma des messages temps réel (domaine)

**Files:**

- Create: `packages/domain/src/live/events.ts`
- Test: `packages/domain/src/live/events.test.ts`

**Interfaces:**

- Produces :
  - `LIVE_DOMAINS = ['contexts', 'taxonomy', 'workspaces', 'journal', 'missions'] as const`
  - `type LiveDomain = (typeof LIVE_DOMAINS)[number]`, `LiveDomainSchema` (zod enum)
  - `LiveChangedSchema = z.object({ domains: z.array(LiveDomainSchema).min(1) })`,
    `type LiveChanged = z.infer<typeof LiveChangedSchema>`

- [ ] **Step 1: Write the failing test** : `LiveChangedSchema.parse({ domains: ['missions'] })`
      réussit ; `{ domains: [] }`, `{ domains: ['users'] }` et `{ domains: ['missions'], id: 'x' }`
      échouent (`.strict()`).
- [ ] **Step 2: Run** `pnpm --filter @context-hub/domain test src/live` → FAIL (module absent).
- [ ] **Step 3: Implement** `events.ts` avec les exports ci-dessus.
- [ ] **Step 4: Run** même commande → PASS.
- [ ] **Step 5: Commit** `feat(domain): schéma des événements temps réel`.

### Task 2: Migration `0003_live_events` et liste des tables surveillées

**Files:**

- Create: `apps/server/drizzle/0003_live_events.sql` (via `pnpm --filter @context-hub/server exec drizzle-kit generate --custom --name live_events`, qui met aussi à jour `drizzle/meta/_journal.json`)
- Create: `apps/server/src/infrastructure/events/liveTables.ts`
- Modify: `apps/server/src/test/pgliteDatabase.ts` (exposer `client: PGlite` dans `PgliteDatabase`)
- Test: `apps/server/tests/architecture/live-tables.test.ts`

**Interfaces:**

- Consumes : `LiveDomain` (Task 1).
- Produces :
  - `LIVE_TABLES: Readonly<Record<string, readonly LiveDomain[]>>` :
    `contexts|context_versions|context_drafts|context_tags → ['contexts']` ;
    `tags|collections → ['taxonomy', 'contexts']` ;
    `workspaces|workspace_members|workspace_linked_contexts|workspace_claims|workspace_participants → ['workspaces']` ;
    `workspace_entries → ['journal']` ; `missions|mission_tags|mission_events → ['missions']`.
  - `UNWATCHED_TABLES = ['users', 'api_tokens', 'mcp_reads', 'context_search'] as const`
  - `LIVE_CHANNEL = 'context_hub_changes'`
  - `PgliteDatabase.client: PGlite`

- [ ] **Step 1: Write the failing tests** (`live-tables.test.ts`, PGlite via `createPgliteDatabase()`,
      écoute par `client.listen(LIVE_CHANNEL, cb)`) :
  - « chaque table de `schema.ts` est surveillée ou exclue, jamais les deux » : comparer
    `Object.keys(LIVE_TABLES) ∪ UNWATCHED_TABLES` aux noms de toutes les tables de `public`
    (`pg_tables`, hors tables de Drizzle), ce qui inclut `context_search` (table de `PgSearchIndex`,
    toujours réécrite avec `contexts` : exclue).
  - « chaque table surveillée a ses triggers » : `pg_trigger` contient un trigger appelant
    `context_hub_notify_change` pour chaque clé de `LIVE_TABLES`, aucun pour `UNWATCHED_TABLES`.
  - « une notification au commit, aucune sur rollback » : insertion d'une collection dans une
    transaction annulée → 0 notification ; committée → `['collections']`.
  - « une seule notification pour un UPDATE multi-lignes » sur `tags`.
  - « présence ignorée » : `UPDATE workspace_participants SET last_seen_at = …, cursor = …, repo = repo`
    → 0 notification ; `SET repo = 'autre'` → 1. Même schéma pour `workspace_claims.expires_at`
    et `missions.claim_expires_at` (et `missions.status` → 1).
    Les lignes nécessaires viennent du seed de démo (`createTestDatabase()` ou fixture du seed).
- [ ] **Step 2: Run** `pnpm --filter @context-hub/server test tests/architecture/live-tables` → FAIL.
- [ ] **Step 3: Implement la migration** :
  - fonction `context_hub_notify_change() RETURNS trigger` : `PERFORM pg_notify('context_hub_changes', TG_TABLE_NAME); RETURN NULL;`
  - tables sans colonne ignorée : un trigger `AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE … FOR EACH STATEMENT`.
  - `workspace_participants`, `workspace_claims`, `missions` : un trigger `AFTER INSERT OR DELETE OR TRUNCATE … FOR EACH STATEMENT`, plus un trigger `AFTER UPDATE … FOR EACH ROW WHEN ((to_jsonb(OLD) - <colonnes ignorées>) IS DISTINCT FROM (to_jsonb(NEW) - <colonnes ignorées>))`.
  - Séparateurs `--> statement-breakpoint` comme `0002_immutability.sql`, commentaire d'en-tête qui renvoie à la spec.
  - Puis `liveTables.ts`, et `client` dans `PgliteDatabase`.
- [ ] **Step 4: Run** même commande → PASS ; puis `pnpm --filter @context-hub/server test` (le
      `TRUNCATE` de `pgliteDatabase.ts` doit rester sans effet de bord).
- [ ] **Step 5: Commit** `feat(server): triggers de notification des changements (0003_live_events)`.

### Task 3: Relais : port `LiveChanges` et regroupement en domaines

**Files:**

- Create: `apps/server/src/application/ports/LiveChanges.ts`
- Create: `apps/server/src/infrastructure/events/LiveRelay.ts`
- Create: `apps/server/src/infrastructure/events/PgliteListenSource.ts`
- Test: `apps/server/src/infrastructure/events/LiveRelay.test.ts`

**Interfaces:**

- Consumes : `LIVE_TABLES`, `LIVE_CHANNEL` (Task 2), `LiveDomain` (Task 1), `Logger`.
- Produces :
  - `type LiveSignal = { readonly kind: 'changed'; readonly domains: readonly LiveDomain[] } | { readonly kind: 'resync' }`
  - `interface LiveChanges { subscribe(listener: (signal: LiveSignal) => void): () => void; close(): Promise<void> }`
  - `interface ListenSource { start(handlers: { onTable(table: string): void; onReconnected(): void }): Promise<() => Promise<void>> }`
  - `createLiveRelay(source: ListenSource, options: { windowMs?: number; logger: Logger }): Promise<LiveChanges>` (défaut `windowMs = 200`)
  - `class PgliteListenSource implements ListenSource` (constructeur `(client: PGlite)`)
  - `noLiveChanges: LiveChanges` (abonnement sans effet, pour les CLI)

- [ ] **Step 1: Write the failing tests** (source factice, `vi.useFakeTimers()`) :
  - trois `onTable` (`missions`, `mission_events`, `tags`) dans la fenêtre → un seul signal
    `changed` dont `domains` vaut, trié, `['contexts', 'missions', 'taxonomy']`.
  - table inconnue → aucun signal, log `live.unknown_table` avec `{ table }`.
  - `onReconnected` → signal `resync` immédiat.
  - désabonnement : le listener retiré ne reçoit plus rien ; un listener qui lève n'empêche pas les
    autres (log `live.listener_error`).
  - `close()` appelle la fonction d'arrêt de la source.
  - bout en bout PGlite : `PgliteListenSource` sur `createPgliteDatabase()`, une insertion dans
    `collections` → signal `changed` `['contexts', 'taxonomy']`.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/server test src/infrastructure/events/LiveRelay` → FAIL.
- [ ] **Step 3: Implement** le port, `LiveRelay.ts` (ensemble de domaines accumulé, minuterie
      armée au premier `onTable`), `PgliteListenSource` (`client.listen(LIVE_CHANNEL, …)`, jamais de
      reconnexion).
- [ ] **Step 4: Run** même commande → PASS.
- [ ] **Step 5: Commit** `feat(server): relais des notifications Postgres en domaines`.

### Task 4: Source `pg` avec reconnexion

**Files:**

- Create: `apps/server/src/infrastructure/events/PgListenSource.ts`
- Test: `apps/server/src/infrastructure/events/PgListenSource.postgres.test.ts`

**Interfaces:**

- Consumes : `ListenSource` (Task 3), `LIVE_CHANNEL`.
- Produces : `class PgListenSource implements ListenSource`, constructeur
  `(databaseUrl: string, options: { logger: Logger; retry?: { initialMs: number; maxMs: number } })`,
  défaut `{ initialMs: 500, maxMs: 30_000 }`.

- [ ] **Step 1: Write the failing tests** (Testcontainers, `createPostgresDatabase()` puis
      `openDatabase(url)` pour migrer) :
  - écriture dans `collections` faite par **une autre connexion** (`pg.Client` séparé) →
    `onTable('collections')`.
  - « pg_terminate_backend du listener → resync » : `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query ILIKE 'LISTEN%'`
    → `onReconnected` appelé une fois la connexion rouverte, puis une nouvelle écriture est reçue.
  - la fonction d'arrêt ferme le client et stoppe toute tentative de reconnexion.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/server exec vitest run --project postgres src/infrastructure/events` → FAIL.
- [ ] **Step 3: Implement** : `pg.Client` dédié (hors pool), `LISTEN context_hub_changes`, sur
      `error`/`end` non demandés : log `live.listener_lost`, nouvelle tentative avec attente doublée et
      bornée, `onReconnected` après chaque reconnexion réussie (pas après la première connexion).
- [ ] **Step 4: Run** même commande → PASS.
- [ ] **Step 5: Commit** `feat(server): écoute LISTEN dédiée avec reconnexion`.

### Task 5: Route `GET /api/events` et câblage

**Files:**

- Create: `apps/server/src/interfaces/http/routes/events.ts`
- Test: `apps/server/src/interfaces/http/routes/events.test.ts`
- Modify: `apps/server/src/interfaces/http/app.ts` (dépendance `live: LiveChanges`, option `heartbeatMs`)
- Modify: `apps/server/src/composition.ts` (option `live?: LiveChanges`, défaut `noLiveChanges`)
- Modify: `apps/server/src/main.ts` (`createLiveRelay(new PgListenSource(config.databaseUrl, …))`, fermé dans `shutdown` avant `database.close()`)
- Modify: `apps/server/src/test/testApp.ts` (relais sur `PgliteListenSource`, `windowMs: 0` ; `heartbeatMs` court en option)
- Modify: `apps/server/openapi.json` (`pnpm --filter @context-hub/server openapi:export`), `apps/web/src/infrastructure/http/openapi.d.ts` (`pnpm --filter @context-hub/web api:generate`)

**Interfaces:**

- Consumes : `LiveChanges`, `LiveSignal` (Task 3), `LiveChangedSchema` (Task 1).
- Produces : flux SSE `/api/events` :
  - `event: ready` (data `{}`) à l'ouverture ;
  - `event: changed`, data `LiveChanged` en JSON ;
  - `event: resync` (data `{}`) ;
  - commentaire `: ping` toutes les `heartbeatMs` (défaut `25_000`).
  - En-têtes : `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`,
    `X-Accel-Buffering: no`.

- [ ] **Step 1: Write the failing tests** (`createTestApp()`, lecture du corps par `getReader()`
      jusqu'au message attendu) :
  - sans jeton → 401 ; avec jeton → 200 `text/event-stream`, premier message `ready`.
  - après `POST` d'une mission par l'API (même app) → message `changed` dont `domains` contient
    `missions`, et rien d'autre que des noms de domaine (aucun slug, aucun identifiant dans le texte
    brut du message).
  - `heartbeatMs: 20` → `: ping` reçu.
  - après `reader.cancel()`, le relais n'a plus d'abonné (relais factice qui compte les
    abonnements actifs, passé à `createHttpApp` dans ce test).
  - `GET /api/openapi.json` contient `/api/events` avec la réponse `text/event-stream`.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/server test src/interfaces/http/routes/events` → FAIL.
- [ ] **Step 3: Implement** : `streamSSE` de `hono/streaming` ; abonnement au relais, file de
      messages écrite par la boucle du flux, `stream.onAbort` → désabonnement. Documentation OpenAPI par
      `app.openAPIRegistry.registerPath` (réponse 200 `text/event-stream`, schéma chaîne, description des
      trois événements) et handler `app.get`, car `app.openapi` impose une réponse JSON typée.
- [ ] **Step 4: Run** même commande, puis `openapi:export` et `api:generate` → PASS, et
      `pnpm --filter @context-hub/web test tests/architecture/openapi-types` → PASS.
- [ ] **Step 5: Commit** `feat(server): flux SSE /api/events`.

### Task 6: Proxys Caddy et Vite

**Files:**

- Modify: `apps/web/Caddyfile`
- Modify: `apps/web/vite.config.ts` (seulement si la vérification ci-dessous échoue)
- Test: `apps/server/tests/architecture/docker.test.ts`

**Interfaces:** aucune.

- [ ] **Step 1: Write the failing test** dans `docker.test.ts` : le Caddyfile a un `handle /api/events`
      placé **avant** `handle /api/*`, avec `reverse_proxy server:8787` qui pose le même
      `header_up Authorization` et `flush_interval -1`, et `encode` ne s'applique pas à ce chemin
      (bloc `encode` déplacé dans les autres `handle`, ou matcher qui exclut `/api/events`).
- [ ] **Step 2: Run** `pnpm --filter @context-hub/server test tests/architecture/docker` → FAIL.
- [ ] **Step 3: Implement** le Caddyfile.
- [ ] **Step 4: Run** même commande → PASS. Vérification manuelle :
      `docker compose up -d --build` puis `curl -N http://127.0.0.1:8080/api/events` affiche `event: ready`
      immédiatement, et une mission créée depuis l'UI ou par MCP fait apparaître
      `event: changed` avec `missions`. Même vérification sur `http://127.0.0.1:5173/api/events` avec `pnpm dev` ;
      si le flux arrive en bloc, ajouter au proxy Vite un `proxyRes` qui pose `Cache-Control: no-transform`.
- [ ] **Step 5: Commit** `chore(web): Caddy relaie /api/events sans compression ni tampon`.

### Task 7: Port front `LiveUpdates` et flux partagé entre onglets

**Files:**

- Create: `apps/web/src/application/ports/LiveUpdates.ts`
- Create: `apps/web/src/infrastructure/live/SharedLiveUpdates.ts`
- Create: `apps/web/src/infrastructure/live/InMemoryLiveUpdates.ts`
- Modify: `apps/web/src/application/services.ts` (`readonly live: LiveUpdates`)
- Modify: `apps/web/src/infrastructure/createHttpServices.ts`, `createInMemoryServices.ts`
- Modify: `apps/web/src/test/renderApp.tsx` (exposer le `InMemoryLiveUpdates` des services de test)
- Test: `apps/web/src/infrastructure/live/SharedLiveUpdates.test.ts`

**Interfaces:**

- Consumes : `LiveDomain`, `LiveChangedSchema` (Task 1) ; protocole de Task 5.
- Produces :
  - `type LiveEvent = { readonly kind: 'changed'; readonly domains: readonly LiveDomain[] } | { readonly kind: 'resync' }`
  - `interface LiveUpdates { subscribe(listener: (event: LiveEvent) => void): () => void; readonly connected: boolean; onConnectedChange(listener: () => void): () => void }`
  - `createSharedLiveUpdates(options: { url: string; deps?: { eventSource?: (url: string) => EventSource; channel?: (name: string) => BroadcastChannel; locks?: LockManager | undefined } }): LiveUpdates`
  - `class InMemoryLiveUpdates implements LiveUpdates` avec `emit(event: LiveEvent): void` et
    `setConnected(value: boolean): void` (tests et mode in-memory ; `connected` vaut `true` par défaut).

- [ ] **Step 1: Write the failing tests** (faux `EventSource`, faux `BroadcastChannel` reliés en
      mémoire, faux `LockManager` dont on contrôle la libération) :
  - deux instances (deux « onglets ») : une seule ouvre un `EventSource` sur `/api/events`.
  - `changed` reçu par le meneur → les listeners des **deux** instances reçoivent le même `LiveEvent`.
  - « libération du verrou → le suiveur ouvre l'EventSource » et émet `resync` aux deux côtés.
  - « reconnexion après erreur d'EventSource → resync » : `error` puis `open` → `connected` passe à
    `false` puis `true`, et `resync` est émis après le `ready` qui suit.
  - message `changed` invalide (domaine inconnu, JSON cassé) → ignoré, aucun listener appelé.
  - `locks` absent → chaque instance ouvre son propre `EventSource` (repli).
  - désabonnement du dernier listener → `EventSource` fermé et verrou rendu.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/web test src/infrastructure/live` → FAIL.
- [ ] **Step 3: Implement** : le verrou `context-hub-live` est tenu par une promesse qui ne se résout
      qu'à l'arrêt ; le meneur publie `{ type: 'event', event }` et `{ type: 'connected', value }` sur le
      canal `context-hub-live` ; un suiveur demande l'état courant à son arrivée (`{ type: 'hello' }`).
      URL : `${baseUrl}/api/events` (`readApiBaseUrl()`).
- [ ] **Step 4: Run** même commande, puis `pnpm --filter @context-hub/web test` → PASS.
- [ ] **Step 5: Commit** `feat(web): flux temps réel partagé entre onglets`.

### Task 8: Invalidations TanStack Query et journal

**Files:**

- Create: `apps/web/src/ui/app/live/liveInvalidation.ts`
- Create: `apps/web/src/ui/app/live/useLiveUpdates.ts`
- Modify: `apps/web/src/ui/app/providers/AppProviders.tsx` (monte `useLiveUpdates()` une fois)
- Modify: `apps/web/src/ui/app/providers/createQueryClient.ts` (`refetchOnWindowFocus: true`)
- Modify: `apps/web/src/ui/features/workspaces/useWorkspaces.ts` (polling du `tail` seulement si déconnecté)
- Test: `apps/web/src/ui/app/live/liveInvalidation.test.ts`, `apps/web/src/ui/features/workspaces/WorkspaceDetailPage.test.tsx`

**Interfaces:**

- Consumes : `LiveUpdates`, `LiveEvent` (Task 7) ; `queryKeys` (`ui/app/queries.ts`),
  `missionKeys`, `workspaceKeys`.
- Produces :
  - `invalidationFilters(event: LiveEvent): readonly InvalidateQueryFilters[]`
  - `useLiveUpdates(): void`, `useLiveConnected(): boolean` (`useSyncExternalStore` sur
    `live.connected` / `live.onConnectedChange`)

- [ ] **Step 1: Write the failing tests** :
  - `liveInvalidation.test.ts`, en appliquant chaque filtre à des clés d'exemple
    (`matchQuery` de TanStack) :
    - `contexts` → `['contexts', …]` et `['workspace', 'overview']` ;
    - `taxonomy` → `['taxonomy', …]` et `['workspace', 'overview']` ;
    - `workspaces` → `['workspaces', 'list', …]`, `['workspaces', 'detail', …]`, overview ; **pas**
      `['workspaces', 'journal', …]` ni `['workspaces', 'tail', …]` ;
    - « journal → invalide tail, jamais journal » ;
    - `missions` → `['missions', …]` et overview ;
    - `resync` → toutes les clés sauf `['workspaces', 'journal', …]`.
  - `WorkspaceDetailPage.test.tsx` : avec `workspacePollMs` long, `live.emit({ kind: 'changed', domains: ['journal'] })`
    après ajout d'une entrée dans le store in-memory → l'entrée apparaît sans attendre le polling ;
    les entrées anciennes déjà chargées par « plus ancien » restent affichées. Avec
    `setConnected(false)`, le polling reprend.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/web test src/ui/app/live src/ui/features/workspaces` → FAIL.
- [ ] **Step 3: Implement** ; dans `useJournal`, `refetchInterval: connected ? false : pollMs`.
      Garder `DETAIL_REFRESH_MS` (présence).
- [ ] **Step 4: Run** même commande, puis `pnpm --filter @context-hub/web test` → PASS.
- [ ] **Step 5: Commit** `feat(web): invalidation des requêtes sur événement temps réel`.

### Task 9: Bandeau « modifié ailleurs » dans l'éditeur

**Files:**

- Modify: `apps/web/src/ui/features/context-editor/editorForm.ts` (`editorSnapshot`)
- Modify: `apps/web/src/ui/features/context-editor/ContextEditor.tsx` (référence, bandeau, actions)
- Modify: `apps/web/src/ui/features/context-editor/EditorPage.tsx` (`isError` sans données seulement ; clé de remontage pour « Recharger »)
- Modify: `apps/web/src/ui/features/context-editor/editorMessages.ts` (libellés)
- Test: `apps/web/src/ui/features/context-editor/editorForm.test.ts`, `EditorPage.test.tsx`

**Interfaces:**

- Consumes : `InMemoryLiveUpdates.emit` (Task 7), invalidations (Task 8), `stateFromDetail`.
- Produces : `editorSnapshot(detail: ContextDetail): string` : JSON stable de
  `stateFromDetail(detail).values` et `baseVersion` (contenu, titre, slug, description, collection,
  tags, portée, note, exposition comme prompt, version publiée).

- [ ] **Step 1: Write the failing tests** :
  - `editorForm.test.ts` : snapshot identique pour deux détails égaux ; différent si un tag est
    renommé, si la collection change, si `publishedVersion.number` change.
  - `EditorPage.test.tsx` (in-memory, `/contexts/<id>/edit`) :
    - renommer un tag du contexte par `services.taxonomy` puis `live.emit({ kind: 'changed', domains: ['taxonomy'] })`
      → bandeau `role="status"` « Ce contexte a été modifié ailleurs » avec « Recharger » et « Comparer » ;
      la saisie en cours dans l'éditeur est intacte.
    - « Recharger » → confirmation, puis le formulaire montre le tag renommé, la copie locale est
      effacée (`drafts.load` renvoie null), plus de bandeau.
    - « Comparer » → `DiffDialog` avec le contenu distant en `before` et le contenu local en `after`.
    - « pas de bandeau après son propre enregistrement » : modifier, enregistrer, émettre
      `changed` `['contexts']` → aucun bandeau.
    - relecture en échec après chargement (`?mock` ou repository qui lève à la 2ᵉ lecture) →
      l'éditeur reste affiché.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/web test src/ui/features/context-editor` → FAIL.
- [ ] **Step 3: Implement** : état `reference` (snapshot initial, remplacé par
      `editorSnapshot(saved)` dans `onSuccess` de l'enregistrement) ; bandeau quand
      `editorSnapshot(detail) !== reference` ; « Recharger » efface la copie locale et remonte l'éditeur
      (`EditorPage` : `key={\`${id}:${revision}\`}`) ; dans `EditorPage`, n'afficher l'erreur que si
`!query.data`. Bandeau avec `EditorAlert tone="info"`.
- [ ] **Step 4: Run** même commande, puis `pnpm --filter @context-hub/web test` → PASS.
- [ ] **Step 5: Commit** `feat(web): bandeau de l'éditeur sur modification distante`.

### Task 10: Mise en évidence des lignes nouvelles ou modifiées

**Files:**

- Create: `apps/web/src/ui/lib/useRecentlyChanged.ts`
- Modify: `apps/web/src/ui/features/library/ContextTable.tsx`, `ContextCards.tsx`,
  `apps/web/src/ui/features/missions/list/MissionTable.tsx`, `apps/web/src/ui/features/workspaces/WorkspacesPage.tsx` et leurs `.module.scss`
- Test: `apps/web/src/ui/lib/useRecentlyChanged.test.ts`, `LibraryPage.test.tsx`

**Interfaces:**

- Produces : `useRecentlyChanged<T>(items: readonly T[] | undefined, id: (item: T) => string, version: (item: T) => string, durationMs?: number): ReadonlySet<string>`
  (défaut `1_500` ms). Rien n'est marqué au premier rendu ni au changement de page / filtre (les
  identifiants comparés sont ceux de la même liste précédente).

- [ ] **Step 1: Write the failing tests** (`renderHook`, faux minuteurs) : premier rendu → ensemble
      vide ; un nouvel id → marqué, puis retiré après `durationMs` ; `version` changée → marqué ; ordre
      changé seul → rien. `LibraryPage.test.tsx` : ajout d'un contexte en in-memory + `live.emit` →
      la ligne a la classe de mise en évidence.
- [ ] **Step 2: Run** `pnpm --filter @context-hub/web test src/ui/lib/useRecentlyChanged src/ui/features/library` → FAIL.
- [ ] **Step 3: Implement** le hook ; versions : `updatedAt` (contextes, missions, workspaces, ou le
      champ de date de dernière activité qu'expose chaque type). Animation : fond qui s'estompe, tokens de
      couleur existants (pas de couleur en dur : `no-hardcoded-colors.test.ts`), aucune animation sous
      `prefers-reduced-motion: reduce`. La ligne ne prend ni le focus ni ne se déplace.
- [ ] **Step 4: Run** même commande, puis `pnpm -r typecheck && pnpm -r lint && pnpm -r test` → PASS.
- [ ] **Step 5: Commit** `feat(web): mise en évidence des lignes changées en direct`.

### Task 11: Documentation et vérification de bout en bout

**Files:**

- Modify: `apps/server/CLAUDE.md` (migration `0003`, `infrastructure/events/`, route `/api/events`),
  `apps/web/CLAUDE.md` (port `LiveUpdates`, `ui/app/live/`, polling du journal en repli)

- [ ] **Step 1: Mettre à jour** les deux `CLAUDE.md` (arborescence, règles de persistance : liste des
      tables surveillées dans `liveTables.ts`, garde-fou `live-tables.test.ts`).
- [ ] **Step 2: Vérifier en vrai** avec `pnpm dev` : deux onglets ouverts sur `/missions` ; une
      mission créée depuis une session Claude Code (`mission_create`) apparaît dans les deux en moins
      d'une seconde, avec mise en évidence ; `Network` ne montre qu'un `/api/events` pour les deux
      onglets ; un message envoyé dans une session membre d'un workspace ne déclenche **aucune**
      relecture ; serveur relancé → l'UI se remet à jour seule.
- [ ] **Step 3: Gate** `pnpm -r typecheck && pnpm -r lint && pnpm -r test` → vert.
- [ ] **Step 4: Commit** `docs: temps réel de l'UI (serveur et front)`.
