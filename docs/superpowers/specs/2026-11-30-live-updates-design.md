# Mises à jour en temps réel de l'UI : conception

Date : 2026-11-30 · Base : `04ec349` (main)

## Intention

Aujourd'hui, une écriture faite depuis Claude Code (mission créée, prise, terminée ; contexte proposé,
publié, archivé ; entrée de journal, claim…) n'apparaît dans l'UI qu'après un rechargement de la page :
le front (TanStack Query, `createQueryClient.ts`) garde ses données 30 s et ne relit rien au retour sur
l'onglet. Seul le journal d'un workspace est vivant (polling `since` toutes les 3 s).

On veut que **tout écran ouvert reflète d'elle-même toute écriture**, quelle que soit son origine :
API REST, MCP, CLI (`db:*`, import SQLite), autre instance du serveur, SQL manuel.

## Objectifs

- Toute écriture committée sur une table métier rafraîchit, en moins d'une seconde environ, les écrans
  qui l'affichent, sans action de l'utilisateur.
- Aucune écriture ne passe à travers : la source des événements est la base, pas le code applicatif.
- Après une coupure (serveur relancé, veille du poste), l'UI se remet à jour seule.

## Non-objectifs

- Faire passer les notifications MCP existantes (`ContextEvents`, `WorkspaceEvents` en mémoire,
  `resources/list_changed`) sur ce mécanisme. Elles restent telles quelles.
- Pousser des données dans le flux : il ne porte que des indices d'invalidation.
- Temps réel dans le mode in-memory du front (`VITE_DATA_SOURCE=in-memory`).
- Collaboration en direct dans l'éditeur (curseurs, fusion de frappe).

## Anti-objectifs (échec même si « ça marche »)

- Un brouillon en cours d'édition écrasé, ou un formulaire réinitialisé, par une mise à jour distante.
- Le journal d'un workspace rechargé depuis zéro (perte des pages anciennes déjà chargées, saut de
  défilement) à chaque événement.
- Un événement qui révèle à un utilisateur l'existence d'un contexte ou d'une mission `personal` d'un
  autre.
- Une rafale de requêtes : une transaction qui touche 50 lignes doit coûter une relecture, pas 50.
- Un bandeau « modifié ailleurs » déclenché par les propres enregistrements de l'éditeur.

## Contraintes

- Règles du dépôt (`CLAUDE.md` racine et `apps/server/CLAUDE.md`) : couches, pas de `any` / `!` / `as`,
  exports nommés, contenu d'un contexte = donnée non fiable, `pnpm -r typecheck && lint && test` au vert.
- Tests unitaires du serveur sur **PGlite 0.6.1** (triggers et `listen()` supportés) ; tests
  d'intégration sur Postgres 18 (Testcontainers).
- Authentification par en-tête `Authorization` injecté par le proxy (Vite en dev, Caddy en Docker).
  `EventSource` ne pose pas d'en-tête : c'est le proxy qui le fait, comme pour le reste de `/api`.
- Caddy compresse les réponses (`encode zstd gzip`) : un flux `text/event-stream` compressé est mis en
  tampon et n'arrive pas.
- Portées : `personal` réservé à son propriétaire (`scopeRecords.ts`).

## Approches envisagées

1. **Émission applicative** : chaque cas d'usage appelle `events.emit(...)` après son écriture.
   Précis (identifiants, type d'action), mais un oubli est silencieux (les missions n'émettent rien
   aujourd'hui), et les écritures hors du processus (CLI, autre instance) sont invisibles.
2. **Triggers SQL + `LISTEN/NOTIFY`** (retenue) : la base notifie au commit, quelle que soit l'origine.
   Exhaustif par construction et multi-instance ; coût : une migration plpgsql et une connexion
   dédiée au `LISTEN`.
3. **Polling seul** (`refetchInterval` + `refetchOnWindowFocus`) : trivial, mais latence de plusieurs
   secondes et requêtes permanentes ; pas du « vrai temps réel ».

Retenue par l'utilisateur : **2**, pour qu'aucune écriture ne passe à travers. Côté transport, SSE
plutôt que WebSocket : flux à sens unique, natif dans Hono (`streamSSE`) et le navigateur
(`EventSource`, reconnexion automatique), passe par les proxys HTTP existants.

## Conception

### 1. Base : migration `drizzle/0004_live_events.sql` (custom ; `0003_live_events` avant la fusion sur main, renumérotée après `0003_dependencies`)

- Fonction `context_hub_notify_change()` (plpgsql, `RETURNS trigger`) :
  `PERFORM pg_notify('context_hub_changes', TG_TABLE_NAME); RETURN NULL;`
- Trigger **`AFTER INSERT OR UPDATE OR DELETE … FOR EACH STATEMENT`** sur chaque table surveillée
  (plus `AFTER TRUNCATE` si utile). Niveau instruction : une seule notification par instruction ;
  Postgres fusionne en plus les notifications identiques d'une même transaction et ne les délivre
  qu'au commit (rien pour une transaction annulée).
- **Écritures de présence et de heartbeat ignorées** (décision utilisateur, 1a). Elles sont très
  fréquentes et ne changent presque rien à l'écran :
  - `workspace_participants.last_seen_at` et `cursor`, écrits par `WorkspaceService.sync` à chaque
    prompt de chaque session (hook `UserPromptSubmit`) ; `sync` réécrit aussi `repo` à l'identique ;
  - `workspace_claims.expires_at`, prolongé par le même `sync` (`extendSessionClaimsIn`) ;
  - `missions.claim_expires_at`, prolongé par le heartbeat de mission (`DrizzleMissionStore.renew`).

  Pour ces trois tables, l'`UPDATE` passe par un trigger **`FOR EACH ROW`** avec une clause `WHEN`
  qui compare la ligne **sans** les colonnes ignorées, par exemple
  `WHEN ((to_jsonb(OLD) - 'last_seen_at' - 'cursor') IS DISTINCT FROM (to_jsonb(NEW) - 'last_seen_at' - 'cursor'))`.
  Un `UPDATE OF <colonnes>` ne suffit pas : il se déclenche dès qu'une colonne figure dans le `SET`,
  même inchangée (cas de `repo`). Les `INSERT` / `DELETE` de ces tables (session qui rejoint ou part,
  claim posé ou libéré, mission prise ou rendue) restent notifiés. Les notifications identiques d'une
  même transaction étant fusionnées, le niveau ligne ne crée pas de rafale.
  Conséquence acceptée : « vu il y a… » et les échéances affichées se rafraîchissent comme
  aujourd'hui (polling de 30 s du détail d'un workspace, `DETAIL_REFRESH_MS`, conservé) ou à la
  prochaine relecture.

- Charge utile = **nom de table seulement**. Aucun identifiant, donc aucune fuite de portée.
- Tables surveillées : `contexts`, `context_versions`, `context_drafts`, `context_tags`, `tags`,
  `collections`, `workspaces`, `workspace_members`, `workspace_linked_contexts`, `workspace_entries`,
  `workspace_claims`, `workspace_participants`, `missions`, `mission_tags`, `mission_events`.
- Tables exclues : `users`, `api_tokens` (jamais affichées en direct), `mcp_reads` (une ligne par
  lecture MCP : trop bavarde ; le compteur `mcpReads7d` se met à jour à la prochaine relecture du
  contexte, ce qui suffit).
- Un garde-fou d'architecture (à côté de `immutable-versions.test.ts`) vérifie que chaque table de
  `schema.ts` est soit surveillée, soit dans la liste d'exclusion explicite : une nouvelle table ne
  peut pas être oubliée.

### 2. Serveur : relais `LISTEN` → SSE

- **Port** `application/ports/LiveChanges.ts` : `subscribe(listener: (domains: ReadonlySet<LiveDomain>) => void): () => void`
  plus un signal « relais reconnecté » (voir plus bas).
- **Domaines** (`LiveDomain`, type partagé dans `packages/domain`, schéma zod) :
  `contexts`, `taxonomy`, `workspaces`, `journal`, `missions`. Correspondance table → domaine dans
  l'infrastructure :
  - `contexts`, `context_versions`, `context_drafts`, `context_tags` → `contexts`
  - `tags`, `collections` → `taxonomy` (et `contexts` : les listes affichent tags et collections)
  - `workspaces`, `workspace_members`, `workspace_linked_contexts`, `workspace_claims`,
    `workspace_participants` → `workspaces`
  - `workspace_entries` → `journal`
  - `missions`, `mission_tags`, `mission_events` → `missions`
  - nom inconnu → ignoré et journalisé (`live.unknown_table`).
- **Adaptateur** `infrastructure/events/PgLiveChanges.ts` : un `pg.Client` dédié (hors pool), `LISTEN
context_hub_changes`, regroupement des notifications sur une fenêtre courte (~200 ms) en un ensemble
  de domaines. Sur perte de connexion : reconnexion avec attente exponentielle bornée, puis émission
  d'un événement `resync` (des notifications ont pu être perdues pendant la coupure). Une variante
  PGlite (`pglite.listen`) pour les tests unitaires.
- **Route** `GET /api/events` (`interfaces/http/routes/events.ts`), authentifiée comme le reste de
  `/api` :
  - `streamSSE` ; premier message `event: ready` ;
  - `event: changed`, `data: {"domains":["missions","contexts"]}` ;
  - `event: resync` quand le relais vient de se reconnecter ;
  - commentaire de battement de cœur toutes les ~25 s (garde la connexion ouverte à travers les proxys) ;
  - désabonnement à la fermeture du client.
  - Documentée dans le contrat OpenAPI (`openapi.json`) comme `text/event-stream`, schéma des
    messages décrit à partir du schéma zod du domaine.
- **Câblage** dans `composition.ts` ; arrêt propre du client `LISTEN` à l'arrêt du serveur.

### 3. Proxys

- **Caddy** (`apps/web/Caddyfile`) : pas de compression pour `/api/events` (matcher dédié ou exclusion
  du type `text/event-stream`) et `flush_interval -1` sur le `reverse_proxy` de ce chemin.
- **Vite** : le proxy `/api` relaie déjà l'en-tête ; vérifier qu'il ne tamponne pas le flux (sinon,
  entrée de proxy dédiée).

### 4. Front

- **Port** `application/ports/LiveUpdates.ts` : `connect(handlers): () => void` ; adaptateur HTTP sur
  `EventSource('/api/events')` ; adaptateur in-memory qui ne fait rien.
- **Un seul flux pour tous les onglets** (décision utilisateur, 2a). En HTTP/1.1 (Caddy et proxy Vite),
  le navigateur limite à 6 connexions par origine : un `EventSource` par onglet figerait l'UI vers le
  6ᵉ onglet. L'adaptateur HTTP élit donc un **onglet meneur** (Web Locks API :
  `navigator.locks.request('context-hub-live', …)`, libéré automatiquement à la fermeture de
  l'onglet) qui seul ouvre l'`EventSource` et relaie `ready`, `changed`, `resync` et l'état de
  connexion aux autres onglets par `BroadcastChannel('context-hub-live')`. Quand le meneur se ferme,
  un autre prend le verrou, ouvre le flux et émet `resync`. Repli si `navigator.locks` ou
  `BroadcastChannel` sont absents : un `EventSource` par onglet. HTTP/2 écarté : il impose HTTPS en
  local (certificat à faire approuver, y compris côté Windows sous WSL) et ne couvre pas le proxy Vite.
- **Hook** `useLiveUpdates()` monté une fois dans les providers de l'app. Il traduit chaque domaine en
  invalidations TanStack Query :
  - `contexts` → `['contexts']` (listes, recherche, détail) et `queryKeys.overview`
  - `taxonomy` → `['taxonomy']` et `queryKeys.overview`
  - `workspaces` → `['workspaces', 'list']`, `['workspaces', 'detail']`, `queryKeys.overview`
  - `journal` → `['workspaces', 'tail']` (relecture incrémentale `since`), **jamais**
    `['workspaces', 'journal']` (qui rechargerait tout le journal : anti-objectif)
  - `missions` → `['missions']` et `queryKeys.overview` (la sidebar affiche `missionTodoCount`)
  - `resync` (et chaque reconnexion d'`EventSource` après un `ready`) → toutes les requêtes **sauf**
    `['workspaces', 'journal']`, qui se rattrape par son `tail`.
- **Journal** : l'événement `journal` déclenche la relecture `tail` tout de suite. Le polling 3 s
  existant ne sert plus que de repli quand le flux est coupé (même hook, `refetchInterval` actif
  seulement si `EventSource` n'est pas ouvert).
- **Éditeur** : le formulaire est initialisé une fois (`key={context.id}`) et ne se réinitialise donc
  pas sur relecture. On ajoute un **bandeau** « Ce contexte a été modifié ailleurs » avec « Recharger »
  (abandonne les modifications locales après confirmation) et « Comparer » (réutilise le diff
  existant). Il s'affiche quand **une donnée affichée par l'éditeur** a changé côté serveur
  (décision utilisateur, 3a) : contenu, titre, description, collection, portée, tags, version publiée,
  date du brouillon. Cas visé : un tag ou une collection renommés, fusionnés ou supprimés ailleurs
  réécrivent les métadonnées du contexte ouvert sans changer sa version publiée ; sans bandeau,
  l'enregistrement suivant recréerait l'ancien tag en silence ou échouerait (`unknown-collection`),
  et `VersionConflictError` ne le verrait pas. La comparaison se fait **contre le dernier état que
  cet éditeur a lui-même chargé ou enregistré** (référence mise à jour après chaque enregistrement
  réussi), pour ne pas réagir aux propres
  enregistrements explicites de l'éditeur (l'autosave n'écrit qu'une copie locale, jamais le
  serveur). La concurrence optimiste existante (`VersionConflictError`) reste la garantie finale à
  l'enregistrement.
- **Éditeur, erreur de relecture** (choix du concepteur) : `ExistingContextEditor` démonte aujourd'hui
  le formulaire dès que `query.isError`. Avec des relectures plus fréquentes, un échec en arrière-plan
  ferait disparaître l'édition en cours : l'état d'erreur ne s'affiche que s'il n'y a pas encore de
  données.
- **Listes** : une ligne nouvelle ou modifiée est mise en évidence brièvement (animation CSS courte,
  désactivée sous `prefers-reduced-motion`), sans déplacer la sélection ni le focus.
- **Indicateur discret** (optionnel, au choix du builder) : état de la connexion temps réel dans la
  barre latérale (« En direct » / « Reconnexion… »).
- Garder `staleTime: 30_000` ; passer `refetchOnWindowFocus` à `true` en filet de sécurité.

### 5. Tests

- Serveur, PGlite : chaque table surveillée produit une notification au commit, aucune sur rollback,
  une seule par instruction multi-lignes ; **aucune** pour un `sync` de présence, une prolongation de
  claim ou un heartbeat de mission, mais une pour un changement réel sur ces mêmes tables ;
  regroupement en domaines ; `resync` après reconnexion
  simulée ; la route envoie `ready`, `changed` et le battement de cœur, et se désabonne à la fermeture.
- Serveur, Postgres (Testcontainers) : bout en bout avec le vrai `pg`, y compris une écriture faite
  par une **autre connexion** (simule la CLI) qui atteint un client SSE.
- Architecture : couverture tables surveillées / exclues (section 1).
- Front : correspondance domaine → clés invalidées (dont l'exclusion du journal) ; bandeau de
  l'éditeur affiché sur modification distante et **pas** après un enregistrement de l'éditeur ;
  repli du polling du journal quand le flux est coupé ; partage du flux : un seul `EventSource`
  ouvert pour plusieurs onglets, reprise par un autre onglet à la fermeture du meneur ; bandeau
  affiché après un renommage de tag distant.

## Décisions prises par l'utilisateur

- Vrai temps réel sur tous les écrans.
- Source des événements : triggers SQL + `LISTEN/NOTIFY`.
- Indices d'invalidation sans contenu, bandeau dans l'éditeur plutôt que rechargement, invalidation
  globale à la reconnexion.
- 1a : présence et heartbeats ignorés par les triggers.
- 2a : un seul flux partagé entre les onglets (onglet meneur + `BroadcastChannel`), pas de HTTP/2.
- 3a : le bandeau de l'éditeur surveille toutes les données affichées, métadonnées comprises.

## Choix du concepteur (à vérifier)

- Tables exclues : `users`, `api_tokens`, `mcp_reads`.
- Correspondance table → domaine et domaine → clés de cache (section 4), dont l'exclusion de
  `['workspaces', 'journal']` des invalidations.
- Polling du journal conservé en repli seulement quand le flux est coupé ; polling de 30 s du détail
  d'un workspace conservé pour la présence.
- `refetchOnWindowFocus` passé à `true`.
- Erreur de relecture de l'éditeur affichée seulement sans données.

## Laissé au builder

- Fenêtre de regroupement, intervalle du battement de cœur, paramètres de reconnexion.
- Forme exacte du schéma zod des messages et emplacement dans `packages/domain`.
- Présence et forme de l'indicateur de connexion, style de la mise en évidence des lignes.
- Découpage en lots et en commits.
