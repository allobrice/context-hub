# Mnémosyne UI (`apps/web`)

UI de gestion de Mnémosyne : des « contextes » Markdown réutilisables, versionnés et partagés, que les sessions Claude Code lisent via un serveur MCP. Règles communes au monorepo (paquets, gate de fin de tâche) : `CLAUDE.md` racine. Deux sources de données, choisies au build par `VITE_DATA_SOURCE` : `memory` (défaut : fixtures, `?mock=*`) ou `http` (API `apps/server`).

## Commandes

Depuis `apps/web` (ou depuis la racine avec `pnpm --filter @mnemo/web <script>`) :

| Commande             | Rôle                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------- |
| `pnpm dev`           | Serveur Vite                                                                          |
| `pnpm build`         | Typecheck puis build de production                                                    |
| `pnpm typecheck`     | `tsc` sur l'app (`tsconfig.app.json`) et l'outillage (`tsconfig.node.json`)           |
| `pnpm lint`          | ESLint (config racine), zéro avertissement toléré                                     |
| `pnpm test`          | Vitest : projet `unit` (jsdom) puis projet `contract` (serveur réel)                  |
| `pnpm test:contract` | Suite de contrat HTTP seule (démarre des serveurs `apps/server` en processus enfants) |
| `pnpm api:generate`  | Régénère `src/infrastructure/http/openapi.d.ts` depuis `apps/server/openapi.json`     |

Formatage : `pnpm format` à la racine. Fin de chaque tâche : la gate du `CLAUDE.md` racine.

## Référence de design : `design/` à la racine (lecture seule)

Trois kits, décrits dans `design/README.md` : `design/ui-v1/` (v1), `design/brand/` (identité), `design/ux-refonte/` (refonte UX en cours).

- `design/ui-v1/SPEC.md` est la **source de vérité** (domaine, design system, écrans, états). En cas d'écart avec une maquette, la SPEC fait foi.
- `design/ux-refonte/SPEC-UX.md` prime sur `design/ui-v1/SPEC.md` pour l'accueil, Missions et le détail d'un workspace.
- `design/ui-v1/maquettes/png/` : rendu attendu à 1440 px ; `maquettes/html/` : markup, espacements, libellés et tracés SVG exacts ; `manifest.json` : maquette ↔ écran ↔ état.
- `design/ui-v1/tokens/` : tokens à transcrire dans `src/ui/styles/`.
- Ne jamais modifier `design/`, ni l'importer dans le bundle. Il est exclu d'ESLint (ignoré, import interdit), de Prettier et de l'image Docker, et le serveur Vite refuse de le servir (`server.fs.deny`).

## Arborescence

```
src/
  main.tsx         # point d'assemblage : instancie l'infrastructure et l'injecte dans l'UI
  application/     # ports (interfaces) + cas d'usage
  infrastructure/  # live/ (SharedLiveUpdates, InMemoryLiveUpdates), in-memory/ (InMemory*Repository, ?mock=*), http/ (Http*Repository, client openapi-fetch,
                   # types générés), config/env.ts, createInMemoryServices / createHttpServices
  ui/
    app/           # router (lazy), providers, layout, live/ (liveInvalidation, useLiveUpdates, LiveUpdatesBridge)
    components/    # composants génériques
    lib/           # utilitaires d'UI (rovingIndex, useRecentlyChanged…)
    features/      # inbox/ (À traiter) library/ context-detail/ context-editor/ taxonomy/ mcp/ workspaces/
                   # missions/ login/
    styles/        # tokens, thèmes, mixins, reset
  test/            # setup Vitest, helpers de rendu
tests/architecture # garde-fous : couches, dépendances du paquet, couleurs en dur, types OpenAPI à jour
tests/contract     # suite de contrat contre un vrai serveur (Node : processus enfants)
```

Le domaine (types et règles pures, SPEC §2) est le paquet `packages/domain`, importé par `@mnemo/domain/<chemin>.ts` (ex. `@mnemo/domain/context/types.ts`), jamais par un chemin relatif.

## Règle de dépendance entre couches

`ui → application → domain` ; `infrastructure → application → domain` (`domain` = `packages/domain`). Seul `src/main.tsx` importe à la fois `infrastructure` et `ui`.
Cette règle est appliquée par `eslint-plugin-boundaries` (`LAYER_ELEMENTS` / `LAYER_POLICIES` dans l'`eslint.config.js` racine) et vérifiée par `tests/architecture/layers.test.ts`. Ne jamais l'assouplir pour faire passer un import : déplacer le code dans la bonne couche.
Les fichiers `*.test.ts(x)` peuvent importer `src/test/` ; seul `src/test/` assemble l'infrastructure in-memory pour les tests (`renderApp`, `createTestServices`).

## Données et états simulés

- Ports dans `src/application/ports/` (`ContextRepository`, `TaxonomyRepository`, `OverviewRepository` pour la navigation, `WorkspaceRepository` pour les Workspaces, `LiveUpdates` pour le temps réel, `Clock`) ; l'UI les reçoit via `useServices()`, jamais en import direct.
- Fixtures dans `packages/domain/src/fixtures/` (partagées avec le seed du serveur) : les textes et compteurs des maquettes **sont** les fixtures. `contexts.test.ts` (à côté) vérifie chaque compteur visible (statuts, collections, portées, tags, fusion) : le mettre à jour avec toute modification des fixtures.
- Horloge figée au 23/11/2026 11:12 (`demoClock`, sur `DEMO_NOW` du domaine) pour que « il y a 2 h », « hier »… correspondent aux maquettes. Les tests tournent en `TZ=Europe/Paris`.
- Le repository in-memory joue le rôle du serveur : il revalide le brouillon (`draftRejections`) et rescanne le contenu à la publication (`publishRejections`) ; l'UI n'est jamais seule juge.
- Missions : `InMemoryMissionRepository` applique les règles du domaine comme le serveur : prérequis revus à la création (`reviewDependencies`, même lot et même portée), `waiting` et `humanApproved` dérivés (`toMissionView`), rejet refusé tant qu'une mission en dépend (`has-dependents`), rattachement à un workspace (`reviewWorkspaceLink`, membre, ouvert) avec une entrée `system/mission` au journal (`missionJournalLine`). Hors du port, `takeAsSession` / `completeAsSession` jouent une session (prise refusée `prerequisites-pending`, déblocage `unblocked` au `complete` du dernier prérequis) pour la suite de contrat. Fixtures : lot « Audit perf » (maquette 31), lot « Migration auth » à dépendances, rattaché à `migration-auth` (contrat terminé, API en cours, web débloqué, iOS en attente), et lot « Perf déconnecté » (refonte UX : 10 missions à valider qui expirent sous 72 h) : la file compte 17 missions à traiter, dont 11 à valider.
- Copie locale des brouillons (`DraftStorage`, `localStorage` validé par garde de type) : autosave 2 s, conservée sur conflit, effacée après enregistrement serveur.
- Accueil « À traiter » : `?mock=inbox-empty` (ni mission à valider, ni question, ni brouillon : lecture seulement, les écritures de ce mode ne sont pas fidèles), `?mock=inbox-error-questions` (seule la section Questions échoue) ; `loading` et `error` s'appliquent à chaque section. File des missions : `?mock=missions-empty`.
- `?mock=conflict` : à l'enregistrement d'un contexte publié, « Camille » publie la version suivante juste avant → `VersionConflictError` ; « Repartir de la vN » débloque.
- `?mock=empty|loading|error|slow|conflict` : relu à chaque appel. Il ne touche que la requête **principale** de l'écran ; la navigation (sidebar) reste disponible (maquettes 05 et 06).
- Workspaces : `?mock=ws-empty` (aucun workspace, maquette 24), `ws-closed` (tout workspace présenté fermé, maquette 28), `ws-forbidden` (accès refusé au détail, maquette 30) ; `loading` et `error` s'appliquent à la liste et au détail (maquettes 25, 29). Utilisateur de la démo : Brice (membre des 5 workspaces des fixtures, dont `avis-clients` de la refonte UX : 20 entrées système, question #25 à 3 points sans réponse depuis 6 j, 3 questions résolues par `replyTo`). Comme le serveur (`listForMember`), la liste ne contient que les workspaces dont il est membre ; le détail d'un autre lève `WorkspaceForbiddenError`.

## Données réelles (mode `http`)

- `HttpContextRepository`, `HttpTaxonomyRepository`, `HttpOverviewRepository`, `HttpWorkspaceRepository` implémentent les **mêmes ports** que l'in-memory. Client `openapi-fetch` typé par `openapi.d.ts`, **généré** depuis le contrat commité du serveur (`pnpm api:generate`) : jamais d'import du code serveur, jamais de modification à la main. `tests/architecture/openapi-types.test.ts` échoue s'il n'est plus à jour.
- Erreurs d'API → erreurs du domaine dans `http/apiClient.ts` (`unwrap`) : 404 → `ContextNotFoundError`, 409 → `VersionConflictError` (écran de conflit), 422 → `DraftRejectedError` avec les **findings du serveur** (fusionnés au scan local dans l'éditeur, `mergeFindings`), 401 → `UnauthorizedError` (la garde `ui/app/auth/AuthenticatedLayout.tsx` revérifie la session et renvoie vers `/login`), réseau / 5xx → `RepositoryUnavailableError`.
- `VITE_DATA_SOURCE` est comparé **dans `main.tsx`** sur `import.meta.env` : Vite remplace la valeur au build et la branche inutilisée sort du bundle (les fixtures en mode http, le client HTTP en mode memory). L'in-memory est chargé par `import()` (chunk à part) : importé statiquement, `InMemoryStore` était évalué et ses fixtures restaient dans le bundle principal du mode http (audit phase 10 F-P2-1). Le domaine est `sideEffects: false` pour la même raison.
- **Connexion** : session cookie de l'UI (HttpOnly, posée par le serveur), jamais de jeton dans le front ni injecté par un proxy. `SessionRepository` (port) : `current` (`GET /api/auth/me`, qui fournit aussi le jeton CSRF), `providers`, `loginUrl` (GitHub, navigation du navigateur), `devLogin`, `logout`. Le jeton CSRF reste en mémoire (`http/csrf.ts`) et part en `X-Mnemo-CSRF` sur chaque mutation. Routes : `/login` publique (`features/login`), tout le reste derrière `AuthenticatedLayout` ; un 401 d'une requête ou d'une mutation fait revérifier la session. `returnTo` passe par `safeReturnTo` (domaine). In-memory : connecté, sauf `?mock=signed-out`.
- **Jetons d'agent** : `TokenRepository` (port), panneau « Mes jetons d'agent » de la page Claude Code (`features/mcp/TokensPanel.tsx`) : émission (jeton affiché une seule fois, jamais mis en cache ni relu), liste avec statut, révocation confirmée. In-memory : deux jetons de démo, un actif, un révoqué.
- Dev : `pnpm dev` à la racine lance serveur et front. Le proxy Vite envoie `/api` vers `MNEMO_API_TARGET` (défaut `http://127.0.0.1:8787`) sans rien injecter ; « Connexion de dev » demande `MNEMO_AUTH_DEV_LOGIN=1` côté serveur. Voir `.env.example`.
- `VITE_MCP_URL` : URL du serveur MCP du bloc « Utiliser dans Claude Code » (absente : `https://[HÔTE]/mcp`).
- **Suite de contrat unique** (`src/test/contract/servicesContract.ts`) : mêmes scénarios contre l'in-memory (`inMemory.contract.test.ts`, projet `unit`) et contre l'adapter HTTP sur un vrai serveur seedé neuf à chaque test (`tests/contract/http.contract.test.ts`, projet `contract`, lancé après `unit` pour ne pas disputer le CPU aux tests d'UI). Toute évolution d'un port s'y teste pour les deux adapters. Le harnais fournit aussi `sessions` (ce qu'une session fait hors du port de l'UI : prise, fin) : in-memory par `takeAsSession` / `completeAsSession`, HTTP par `POST /api/missions/take` et l'outil MCP `mission_complete` (`tests/contract/missionSessions.ts`, client JSON-RPC minimal). Cette suite parle au serveur en Bearer (jeton du seed) ; la session cookie de l'UI (connexion de dev, CSRF, déconnexion) a son contrat à part, `tests/contract/session.contract.test.ts`.

## Temps réel

- Port `LiveUpdates` (`application/ports/`) : l'UI s'abonne à des domaines (`contexts`, `taxonomy`, `workspaces`, `journal`, `questions`, `missions`) et suit l'état de la connexion. Le flux n'apporte **aucune donnée** : un événement ne fait qu'invalider des requêtes.
- `SharedLiveUpdates` (HTTP) : **un seul** `EventSource` `/api/events` pour tous les onglets. Le leader est élu par `navigator.locks` et relaie par `BroadcastChannel('mnemo-live')` ; sans l'une de ces API, chaque onglet ouvre son flux. Si le navigateur abandonne la reconnexion, le flux est rouvert après 5 s. `resync` (ou reconnexion) invalide tout **sauf** le cache de pages du journal, rattrapé par son `tail`. Lecture **tolérante** d'un `changed` (onglet resté ouvert pendant une mise à jour du serveur) : champs en trop acceptés, domaines inconnus écartés, événement ignoré seulement s'il ne reste aucun domaine connu ; le serveur émet selon le schéma strict `LiveChangedSchema`.
- `InMemoryLiveUpdates` (`emit`, `setConnected`) dans `InMemoryAppServices` : les tests simulent un événement ou une coupure.
- `LiveUpdatesBridge` (dans `AppProviders`) → `useLiveUpdates` : chaque domaine invalide ses requêtes (`liveInvalidation.ts`, testé), chaque filtre une seule fois par événement (`['taxonomy', 'contexts']` ne relit la vue d'ensemble qu'une fois). Le **cache de pages du journal n'est jamais invalidé** (il se fusionne, voir Workspaces). `refetchOnWindowFocus: true` n'est qu'un filet de sécurité (écart au démarrage du flux, écoute Postgres coupée côté serveur) : un onglet masqué reçoit bien les événements ; au retour, seules les requêtes périmées (plus de 30 s) sont relues.
- Mise en évidence : `useRecentlyChanged` (`ui/lib/`) marque brièvement les lignes nouvelles ou modifiées des listes Bibliothèque, Missions et Workspaces.
- Missions : la file et le détail ne sont **jamais sondés**, seul le flux les rafraîchit (`missions` invalide tout `['missions']`, y compris les prérequis du détail ; `mission_dependencies` est surveillée côté serveur). Une mission débloquée s'illumine : `missionRowVersion` (`missionPresentation.ts`) combine `updatedAt` et l'attente des prérequis, car le `complete` du dernier prérequis ne touche pas la ligne de la dépendante. Le détail d'un workspace garde son `refetchInterval` de 30 s, uniquement pour la présence (vu il y a, échéances des claims).
- Indicateur « En direct » : `LiveIndicator` (`ui/components/`, présentationnel) rendu par `LiveStatusIndicator` (`ui/app/live/`) d'après `useLiveStatus` : `pending` (aucune connexion encore : **masqué**, pas de faux « coupé » au chargement), `live`, `lost` (flux coupé après une première connexion). Sur la file et le détail d'une mission ; le journal reste inchangé.
- Éditeur : si le contexte change ailleurs pendant l'édition, bandeau « Ce contexte a été modifié ailleurs » (`editorSnapshot` dans `editorForm.ts`) avec « Recharger » et « Comparer », seulement s'il y a une saisie à protéger (modification non enregistrée, copie locale, conflit ou contenu remplacé) ; sinon la version distante est adoptée sans bandeau (l'éditeur se remonte sur le détail relu). « Repartir de la vN » après un conflit prend le détail relu pour référence. L'écran d'erreur n'apparaît que sans donnée.
- Le serveur et le proxy : voir `apps/server/CLAUDE.md` (« Temps réel de l'UI »).

## Routes

`/` À traiter (accueil) · `/library` Bibliothèque · `/missions` (`?filter=&mission=&tags=&repo=&batch=`) · `/missions/:slug` · `/contexts/new` (`?title=&description=&content=` : préremplissage, « Proposer comme contexte ») · `/contexts/:id` · `/contexts/:id/edit` · `/taxonomy?tab=tags|collections` · `/workspaces?status=open|closed|all` · `/workspaces/:slug` · `/mcp` (« Claude Code ») · `/__components` (dev uniquement). Tous les écrans de la SPEC sont implémentés.
Taxonomie : renommer vers un nom existant = fusionner ; l'impact d'une fusion est calculé par le repository (`previewTagMerge`) ; toute mutation de taxonomie invalide les caches `taxonomy`, `contexts` et la navigation. Chemins centralisés dans `src/ui/app/paths.ts`, routes lazy dans `src/ui/app/routes.tsx`.
`/contexts/:id` accepte un identifiant ou un slug encodé (`nuxt%2Fconventions-nuxt-4`) ; une référence inconnue donne la 404 de la maquette 11.
La Bibliothèque garde recherche, filtres, tri, page et vue dans l'URL (`libraryParams.ts`) ; les paramètres inconnus (`mock`) sont conservés.
Le filtre de statut de la Bibliothèque vaut `active` par défaut (publiés et brouillons, sans paramètre d'URL) ; `?status=all` montre tout, `archived|published|draft` restent valides, une valeur invalide retombe sur le défaut. Le compteur « Bibliothèque » exclut les archivés ; les compteurs d'en-tête comptent tous les statuts. Un brouillon inutile (« propositions/… ») s'archive avec « Archiver ».

## Interdits

- `rehype-raw` et `dangerouslySetInnerHTML` : le contenu d'un contexte est une **donnée non fiable**. Le Markdown passe par `react-markdown` + `remark-gfm` + `rehype-sanitize` (ESLint bloque les deux interdits).
- Rendu Markdown ailleurs que par `MarkdownView` (`src/ui/components/Markdown/`) : HTML brut ignoré (`skipHtml`), arbre assaini, titres décalés d'un niveau, images distantes jamais chargées (exfiltration possible par URL), liens `noopener noreferrer`, secrets masqués.
- Couleurs en dur hors tokens : toute couleur passe par une custom property de `src/ui/styles/` (`var(--…)`).
- Le jeton MCP n'est jamais lu ni affiché par l'UI : la config affichée référence `$MNEMO_TOKEN`.
- Pas de lib de composants UI, pas de Tailwind, pas d'emoji dans l'UI (icônes SVG inline).
- `any`, assertions non nulles (`!`) et assertions `as` (sauf `as const` et le constructeur d'un type brandé, ex. `toContextId`).

## Conventions

### Styles

- SCSS Modules par composant (`Composant.module.scss`), classes en camelCase, nesting ≤ 3 niveaux, `@use` uniquement.
- Chaque module commence par `@use 'abstracts' as *;` (résolu via `css.preprocessorOptions.scss.loadPaths`) : mixins `focus-ring`, `control`, `panel`, `truncate`, `mono`, `visually-hidden`, `reset-button`, `stack-below`.
- Couleurs, rayons, tailles de texte et hauteurs de contrôle : toujours `var(--…)`. Seul token hors `design/ui-v1/tokens` : `--text-prose` (13,5 px, corps du prompt et du résultat des maquettes 34-38). Les couleurs littérales n'existent que dans `src/ui/styles/base/_tokens.scss` (vérifié par `tests/architecture/no-hardcoded-colors.test.ts`).
- Les espacements hors échelle des maquettes (6, 10, 14, 18 px) restent en px pour reproduire les maquettes au pixel.
- Thème : `ThemeProvider` (`src/ui/app/theme/`) pilote `<html data-theme>` ; même clé localStorage que le script inline d'`index.html`.
- Polices : sous-ensemble `latin` de `@fontsource` uniquement (`src/ui/styles/index.ts`).

### Composants

- Génériques dans `src/ui/components/<Nom>/` : `Button`/`ButtonLink`, `IconButton`, `Icon` (tracés des maquettes dans `icons.ts`), `Badge`, `StatusBadge`, `Tag`, `Segmented` (radiogroup), `Tabs`/`TabPanel`, `Dialog` (`<dialog>` natif), `Menu`, `Tooltip`, `Field`/`TextInput`/`Select`, `CopyField`, `Skeleton`, `EmptyState`, `ErrorState`, `VisuallyHidden`.
- Navigation clavier itinérante : `rovingIndex` (`src/ui/lib/`). Bouton indisponible avec info-bulle : `aria-disabled`, pas `disabled`.
- Avec `exactOptionalPropertyTypes`, une prop qui reçoit une classe de module se type `className?: string | undefined`.
- Galerie de développement : `src/ui/app/dev/ComponentGallery.tsx`.

### Performance (audit phase 7)

- CLS : un en-tête dont le contenu change au chargement ne doit pas passer à la ligne (`flex-wrap: nowrap` en desktop, contenus compressibles) ; `scrollbar-gutter: stable` sur `html`. Mesurer avec un `PerformanceObserver('layout-shift')` sur le build (`pnpm build && pnpm preview`), pas en dev.
- Ne pas mémoïser sans mesure : une mémoïsation de la gouttière de l'Éditeur n'apportait rien (12,5 ms par frappe à 400 lignes avec ou sans) et a été retirée.
- Le parser Markdown doit rester hors du bundle principal (chunk partagé Détail / Éditeur).
- Détail d'une mission : `MissionMain` (prompt rendu par `MarkdownView`) est mémoïsé, sur mesure (audit phase 10 F-P3-4). Prompt de 8 000 caractères, build de production avec `react-dom/profiling`, React Profiler sur la page : ouvrir ou fermer un dialog coûtait 11 à 33 ms par rendu (1,5 à 6 ms avec un prompt court), puis 0,4 à 2,8 ms une fois mémoïsé. `detail` reste stable entre deux réponses (partage structurel de TanStack Query) : ne pas lui passer de props recréées à chaque rendu.

### Workspaces (phase 9, SPEC §7)

- Journal : une première page (`before`, les 20 plus récentes), **jamais rechargée en entier** ; puis la fin du journal (`since=<prochain seq>`) lue à chaque événement `journal`, page après page tant que `hasMore` (100 entrées par page, 10 pages au plus par passage : un écart après un `resync` est rattrapé sans polling) ; le polling (`refetchInterval` 3 s, `refetchIntervalInBackground: false` : arrêté onglet masqué, et pour un workspace fermé) n'est qu'un **repli**, actif seulement flux coupé. La lecture **fusionne** les entrées dans le cache (`journal.ts`, `mergeEntries` : par `seq`, sans doublon). « Charger les entrées précédentes » fusionne de même. Intervalle configurable (`AppConfig.workspacePollMs`, court en test).
- La page ne doit pas lire `data` / `dataUpdatedAt` de la requête de polling : ils changent à chaque passage et re-rendaient toute la page toutes les 3 s en repli (mesuré : 13 rendus en 400 ms, contre 1). L'heure de synchronisation est lue par `useLastSync` dans l'indicateur « En direct » (sans âge tant que le flux est ouvert ; l'âge ne s'affiche qu'en repli), qui se re-rend seul chaque seconde ; les heures relatives du journal, toutes les 30 s.
- Le corps d'une entrée est une **donnée non fiable** écrite par une session : rendu en texte brut (`white-space: pre-wrap`), jamais en Markdown ; « Proposer comme contexte » ne fait que préremplir l'éditeur (brouillon, publié par un humain après scan).
- Une nouvelle entrée reçue invalide le détail (claims, participants, compteurs) ; le détail est aussi relu toutes les 30 s pour un workspace ouvert, pour la présence (« vu il y a… », échéances des claims) que les triggers ignorent, en plus de l'invalidation par l'événement `workspaces`.
- **Notifications Teams** : champ facultatif « Webhook Teams » (`WebhookInput` : texte masqué par `-webkit-text-security`, `autocomplete="off"` et attributs d'exclusion de 1Password, LastPass et Bitwarden, pour que l'URL ne soit pas proposée à l'enregistrement ; en clair sous Firefox) dans « Nouveau workspace », et panneau « Notifications » de la colonne du détail (workspace ouvert) : saisie et « Enregistrer », ou « Teams : configuré » avec « Envoyer un test » et « Retirer » (confirmé). L'URL est un secret : jamais relue (le détail n'a que `notifyWebhookConfigured`), ni gardée par l'in-memory, qui revoit seulement l'URL (`reviewNotifyWebhook`) et répond `delivered: true` au test. La suite de contrat HTTP démarre son serveur avec une clé de chiffrement de test et ne poste aucune question après un réglage (rien ne part vers Teams).
- **« Supprimer le workspace »** : proposé sur un workspace fermé seulement ; dialogue de confirmation où l'on retape le slug. Une erreur du serveur (409 `workspace-has-live-missions`) s'affiche dans le dialogue ; après suppression, navigation vers la liste des fermés.

### Missions : orchestration (phase 3, écarts à SPEC §8.4)

- **« En attente » est dérivé, pas un statut** : `displayStatus(mission)` (`missionPresentation.ts`) rend `waiting` pour une mission prête dont un prérequis n'est pas terminé (`mission.waiting` du serveur). Badge « En attente », ton neutre ; sous-ligne de la file « attend : auth-endpoint-session (en cours) » (prérequis non terminés seulement). Aucun `Record<MissionStatus, …>` du domaine ne change : `MissionDisplayStatus` étend les statuts côté UI.
- **Détail** : bloc « Prérequis » dans la colonne latérale (lien vers chaque mission, statut, « N/M terminés »), absent de la SPEC ; « Prendre depuis Claude Code » est masqué pour une mission en attente (la prise serait refusée, `prerequisites-pending`).
- **Prérequis expiré ou abandonné** (`closedPrerequisites`, sur `livePrerequisites` du domaine) : il ne se terminera pas de lui-même. Le pied du panneau passe en alerte (« rouvrez-le », puis l'écarter : « rejetez-la » si elle est à valider, le domaine refusant `drop`, « abandonnez-la » si elle est prête) et la sous-ligne de la file devient « bloquée : x (expirée) ».
- **Rouvrir une mission expirée** (écart à SPEC §8.2, qui ne rouvre que `done` / `dropped`) : « Rouvrir » (en-tête et aperçu) sur une mission expirée, action humaine, 14 jours de plus (`MISSION_EXPIRY_MS`). Une mission expirée en attendant sa validation (session, portée équipe ou projet, jamais validée) revient **à valider**, les autres reviennent prêtes : la réouverture ne valide rien. Historique : « Rouverte par X après expiration » (`isReopenAfterExpiry`, détail `reopenedAfterExpiry` du domaine) ; journal du workspace : « rouverte après expiration (à valider | prête) ».
- **Échéance suspendue** : une mission prête retenue par un prérequis vivant n'expire pas (le domaine refuse `expire` et rend un délai complet au déblocage) : « échéance suspendue » au lieu du décompte (`deadlineLabel`). Avec des prérequis seulement expirés ou abandonnés, le décompte reprend.
- **Limite connue** : `MissionPrerequisite` ne porte que le statut. Un prérequis lui-même en attente (chaîne A ← B ← C) s'affiche « Prête » dans le panneau et la sous-ligne de C, alors que son propre détail dit « En attente ». Corriger demande que le domaine et le serveur servent `waiting` du prérequis.
- **Cache** : une écriture invalide aussi les détails des AUTRES missions (`useInvalidateMissions`) : un détail porte l'état de ses prérequis, que rouvrir, abandonner ou modifier un prérequis change. Le détail renvoyé par l'écriture est mis en cache sans être redemandé.
- **Workspace rattaché** : ligne « Workspace » d'« Origine et sécurité », lien vers `/workspaces/<slug>`. L'API ne sert que `workspaceId` : le slug vient de `WorkspaceRepository.list('all')` (même cache que l'écran Workspaces, `useWorkspaceList`). Workspace absent de la liste du lecteur (non membre, `?mock=ws-empty`) : ni ligne ni lien.
- **Bandeau « Validation retirée après modification »** : une mission prête et validée modifiée repasse « à valider » (`applyEdit`). Tant qu'elle n'est pas revalidée, ce bandeau remplace « Validation requise » (qui, quand). Repère : le dernier événement `edited` retirant la validation (`isValidationWithdrawal`, `eventDetails.ts` du domaine : l'UI n'analyse jamais le texte du détail), sans `validated` après lui ; il persiste donc au rechargement.
- **« Rejeter… »** (à valider) : indisponible (`aria-disabled`, info-bulle citant les dépendantes) quand une mission visible du même lot en dépend (file « Toutes » du lot, `useVisibleDependents`), et pendant cette lecture (« Vérification des missions qui en dépendent… », `rejectAvailability`). Si la lecture échoue, le bouton reste disponible : le serveur tranche. Une dépendante invisible du lecteur : le serveur refuse (409 `has-dependents`, message dans le dialog). Le contrat n'expose pas le nombre de dépendantes.
- **Bloc « Origine » du lot** : les missions en attente sont comptées à part des prêtes dans la barre (segment hachuré) et la légende (point évidé). `MissionBatch` ne compte que les statuts : l'attente est lue sur la file « Prêtes » du lot (`useBatchWaitingCount`, même entrée de cache que ce filtre) ; le bloc attend les deux réponses (chargement annoncé, `role="status"`). Si la lecture de l'attente échoue, les prêtes ne sont pas séparées et le bloc affiche « Attente non vérifiée ».
- **Menus Tags, Repo et Lot** (`FacetFilter`, valeurs tirées de `facets` de la file) : les trois menus ne proposent que les missions de l'onglet affiché (statuts du filtre ; « À traiter » n'offre pas un lot clos). Tags et Repo listent les valeurs du lot filtré ; Lot liste les lots quels que soient les autres filtres (sinon on ne pourrait plus en changer), au plus 50, dans l'ordre servi (création la plus récente d'une de leurs missions en tête), libellé de leur première mission tous statuts (stable d'un onglet à l'autre). Lot : sélection unique, première entrée « Tous les lots », valeur dans `?batch=`, **nommé partout par son identifiant** (`batchId`, celui de « Modifier » et de `/mnemo:worker`) : menu, puce active, bloc Origine, aperçu, détail, accueil. Le libellé d'origine de sa première mission (donnée non fiable, rendue en texte) ne suit pas un changement de lot : il n'est montré qu'en complément (`toBatchOptions`, `facetOptionText`). Libellés longs : menu borné (`max-width` de `Menu`), puce bornée et tronquée, croix toujours visible, texte complet en `title` et dans le nom accessible. Un `?batch=` absent des facettes (lot invisible ou au-delà des 50) reste proposé, nommé par son identifiant.
- **« Supprimer le lot »** : dans l'en-tête « Origine », sous réserve d'un lot clos (aucune mission vivante) ; désactivé avec info-bulle sinon (le serveur refuse aussi : 409 `batch-not-closed`). Dialogue de confirmation ; `usePurgeBatch` retire d'abord le filtre `?batch=`, puis invalide les files et l'aperçu (compteurs). Au retour sur un lot purgé, le bloc affiche une alerte « Lot de missions introuvable » (`useMissionBatch` : `gcTime: 0`).
- **Maquette 31 : 4 → 7 missions à traiter.** Les fixtures ajoutent le lot « Migration auth » (API en cours, web débloqué, iOS en attente) : la file et le compteur de la barre latérale passent de 4 à 7 (« Prêtes » 2 → 4, « Toutes » 6 → 10). Filtrée par `?batch=audit-perf-home-2026-11`, la file retrouve les chiffres de la maquette.
- **Journal de `migration-auth`** : le lot de démo n'y a **aucune** entrée `system/mission` (les fixtures n'en écrivent pas), pour ne pas décaler les `seq` des maquettes 26-27 (#42 à #48). Une mission créée ou modifiée ensuite, elle, y écrit (source affichée « mnemo · mission », `SYSTEM_SOURCE_LABELS`).

### Erreurs

- `technicalCode(error)` pour le code mono d'une erreur de stockage ; `failureOf(mutation.error)` pour le message d'échec d'une mutation, affiché dans le dialog qui l'a déclenchée (`ConfirmDialog error`).

### Code

- TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). Exports nommés uniquement. Imports relatifs avec extension `.ts` / `.tsx`.
- Prettier : sans point-virgule, guillemets simples, 100 colonnes.
- Le scan de contenu côté UI (`@mnemo/domain/context/scan.ts`) est indicatif : le serveur fait autorité (422 avec ses findings).

### Refonte UX (`design/ux-refonte/SPEC-UX.md`, phases 1 à 5)

- **Questions ouvertes** : `replyTo` sur une entrée de journal (`note` ou `decision` qui répond à une question du même workspace). Domaine : `@mnemo/domain/workspaces/questions.ts` (`openQuestions`, `reviewReply`, `splitQuestionPoints` (linéaire, pas de regex imbriquée : le corps est non fiable), `formatPointAnswers`, `RESOLVED_WITHOUT_ANSWER`). Ports : `WorkspaceRepository.postEntry({ replyTo })` et `openQuestions()`. Publier une réponse ou une question invalide aussi `workspaceKeys.questions` et la navigation.
- **Validation en lot** : `application/missions/validateMissions.ts` boucle sur la validation gardée (`expectedUpdatedAt`) et rend `{ validated, conflicts, failed }` sans s'arrêter au premier conflit (pas d'endpoint de lot : succès partiel voulu) ; une invalidation à la fin, qui ne relit pas les détails mis en cache pendant le lot, sauf ceux dont un prérequis a été validé dans le même lot (`freshAfterBatch`). Pendant la boucle (`missionKeys.validateMany`), `useLiveUpdates` ignore le domaine `missions` (`invalidationFilters(event, paused)`), sinon chaque validation relirait la file. Compte rendu (texte, ton, missions à revoir restées cochées) : `batchValidationReport`, commun à la file des Missions et à l'accueil, qui partagent aussi les libellés de la barre de sélection et une région `aria-live` (pas `role="status"`, pris par « En direct »).
- **Temps réel** : `journal` n'invalide que `tail` ; `questions` (question posée ou réponse) invalide les questions ouvertes, le détail des workspaces et la vue d'ensemble.
- **Missions** (`features/missions/list/`) : liste à sélection simple (`?mission=`), aperçu à droite (plein écran avec « Retour » sous 1100 px), cases pour le lot, raccourcis J/K/flèches, X, V, E, Entrée, Échap (`useMissionShortcuts`, ignorés dans un champ, un dialog ou un menu). Onglets À valider · Prêtes · En cours · Archivées · Toutes ; `todo` reste accepté par l'API.
- **Workspace** (`features/workspaces/`) : questions ouvertes en tête (réponse point par point, refusée avant envoi si les réponses assemblées dépassent `ENTRY_MAX_LENGTH` ; ancre `#question-N`, focus en arrivant de l'accueil ; après une réponse, focus sur la question suivante ou le journal, même si le détail relu arrive avant la fin de la publication ; la vue « résolues » ignore les questions plus récentes que le détail, `entryCount`), journal compact (puces Échanges / Décisions / Questions en `radiogroup`, `?system=1` pour le système, case indisponible hors Échanges en `aria-disabled` ; bouton de dépliage d'une entrée nommé « #N Type, session », corps en description ; les écritures bloquées `system/hook` restent visibles), bandeau d'inactivité (« Garder ouvert » : `localStorage` `mnemo:workspace-kept-open:<slug>`, 7 j).
- **Accueil « À traiter »** (`features/inbox/`) : trois sections indépendantes (chacune charge, échoue et se masque seule) : missions à valider (les 4 plus prioritaires, urgence sous 72 h, « Valider le lot (N)… » confirmé pour le lot des missions affichées, écart à la SPEC qui le réserve au cas où toutes sont du même lot), questions des sessions (`GET /api/questions` : 50 au plus, compteur sur `total`), brouillons à publier (blocages du serveur, ou de la copie locale `DraftStorage` si elle existe). Colonne « Ça avance sans toi » (titre de la SPEC ; le reste de l'accueil vouvoie, comme toute l'UI) et « Connexion ». Vocabulaire : « À traiter » est l'accueil ; les missions à valider, prêtes ou en cours sont les missions « actives » (compteur Missions de la sidebar). Clés : `inboxKeys` (questions sous `workspaces`, brouillons sous `contexts` : relus par les domaines temps réel et les écritures correspondants).
- **Recherche** : pas de recherche globale. « Rechercher » (sidebar) et ⌘K / Ctrl K, partout, ouvrent `/library` avec le champ focalisé (`FOCUS_SEARCH_STATE`, retiré de l'historique après usage).
- **Correctifs (§4)** : « Publier » bloqué reste cliquable et amène le focus au premier champ fautif (`firstPublishField`, attributs `data-publish-field`) ; « Révoquer » secondaire au texte danger ; plus de bloc de configuration MCP dans le Détail (lien vers `/mcp`) ; Bibliothèque : titre sur 2 lignes, collection et portée en méta.

## Décisions validées (phase 0)

- Pagination de la bibliothèque : 25 lignes par page (SPEC), soit 42 contextes de fixtures cohérents avec tous les compteurs.
- Collections et portées dans la sidebar uniquement sur la Bibliothèque ; ce sont des liens de filtre.
- « Claude Code » (route `/mcp`, ex-« Connexion MCP ») : mode d'emploi du plugin `mnemo` (pourquoi, installation avec le panneau de jetons, commandes, mode ouvrier, variables), puis la configuration manuelle CLI / `.mcp.json` en repli « Sans le plugin ». Les commandes viennent de `features/mcp/pluginCommands.ts` ; `tests/architecture/plugin-commands.test.ts` vérifie qu'il suit `packages/claude-plugin/commands/` (noms et `argument-hint`). Les panneaux « Rejoindre depuis Claude Code » (workspace) et « Prendre depuis Claude Code » (mission) y renvoient.
- Tags : les 34 sans pagination, avec un filtre.
- Secrets : texte réel dans l'éditeur source, masqué dans l'alerte de scan et l'aperçu.
- « Faux positif… » : dialog avec motif obligatoire ; ignore le finding pour ce brouillon (`activeFindings`).
- « Restaurer vN » : copie vN dans le brouillon après confirmation, sans publier.
- Menu « … » du Détail : « Copier l'URI » et, pour un contexte archivé, « Désarchiver ».
- Autosave du brouillon en localStorage après 2 s ; « Enregistrer le brouillon » appelle le repository (où `?mock=conflict` déclenche le conflit).
- « Comparer… » désactivé avec tooltip (SPEC).
- Mutations du mock en mémoire seulement ; brouillon et thème persistés.
