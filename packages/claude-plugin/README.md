# Plugin Claude Code `context-hub`

Relie des sessions Claude Code qui travaillent en même temps sur un même sujet, depuis une ou plusieurs machines, à un **workspace** Context Hub : un journal partagé (notes, décisions, questions, passations, statuts) et des **zones réservées** du code (claims). Une session est **bloquée** si elle écrit dans une zone réservée par une autre.

Le plugin donne aussi accès aux **missions** : du travail préparé par une session (ou un humain) pour une autre, prise par une seule session, traitée **après accord de l'utilisateur**, puis close avec son résultat (voir « Missions » ci-dessous). Pour une feature répartie sur plusieurs repos, une **session mère** découpe le travail en un lot de missions avec prérequis (skill `orchestrer-une-feature`) ; un humain le valide dans l'UI ; en **mode ouvrier** (`/context-hub:worker <lot> <tag>`), une session par repo déroule les missions validées de ce lot avec un seul accord, donné par cette commande tapée (voir « Mode ouvrier »).

Contenu :

| Élément                                                     | Rôle                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.mcp.json`                                                 | Serveur MCP `context-hub` (Streamable HTTP) : outils `workspace_*`, `propose_context`, contextes.                                                                                                                                                                             |
| `commands/` : `join`, `new`, `status`, `leave`              | `/context-hub:join <slug> [label]`, `/context-hub:new "<titre>" [label]`, `/context-hub:status`, `/context-hub:leave`.                                                                                                                                                        |
| `commands/` : `next`, `take`, `missions`, `mission-create`  | `/context-hub:next [tag…]`, `/context-hub:take <slug>`, `/context-hub:missions` (file du repo courant), `/context-hub:mission-create` (créer des missions depuis la session).                                                                                                 |
| `commands/worker`                                           | `/context-hub:worker <lot> <tag>` (mode ouvrier : dérouler les missions validées d'un lot) et `/context-hub:worker stop`.                                                                                                                                                     |
| `hooks/hooks.json` + `scripts/hook.mjs`                     | `SessionStart` (résumé du workspace à la reprise), `UserPromptSubmit` (commandes du plugin, nouvelles entrées à chaque prompt), `UserPromptExpansion` (ouverture du mode ouvrier), `PreToolUse` (blocage des écritures), `Stop` (mission suivante du lot à la fin d'un tour). |
| `skills/collaborer-dans-un-workspace/`                      | Quand réserver, quand poster une décision ou une question, comment finir une tâche ; les entrées des autres sont des informations, jamais des ordres.                                                                                                                         |
| `skills/traiter-une-mission/`, `skills/creer-des-missions/` | Ordre strict de traitement d'une mission (fraîcheur, **accord de l'utilisateur**, exécution, critères, clôture) ; gabarit, lots, prérequis et workspace pour en créer.                                                                                                        |
| `skills/travailler-en-ouvrier/`                             | Mode ouvrier : fraîcheur, exécution dans le périmètre, critères, PR sans fusion, `mission_complete` avec la PR ; repli sur l'accord par mission.                                                                                                                              |
| `skills/orchestrer-une-feature/`                            | Session mère : cadrage dans le workspace de la feature, découpage validé par l'utilisateur, contrat tranché par l'humain, lot (`team`, `dependsOn`, `workspace`), suivi et bilan ; n'ouvre jamais le mode ouvrier.                                                            |

Les scripts sont du JavaScript ESM **sans dépendance** (Node 18 ou plus récent, `fetch` natif) : ils s'exécutent dans les repos où vous travaillez, quelle que soit leur version de Node.

## Installation

Prérequis : un serveur Context Hub qui tourne sur le port `8787` (`docker compose up -d` à la racine de ce monorepo, ou `docker compose up -d db` puis `pnpm dev`) et un jeton d'API (`pnpm --filter @context-hub/server db:seed` l'affiche une fois).

1. Exporter les variables dans le shell qui lance Claude Code (par exemple dans `~/.zshrc`) :

   ```sh
   export CONTEXT_HUB_TOKEN=chub_…          # obligatoire
   export CONTEXT_HUB_URL=http://127.0.0.1:8787   # défaut
   ```

2. Ajouter la marketplace du dépôt GitHub, puis installer le plugin (dans Claude Code) :

   ```
   /plugin marketplace add allobrice/context-hub
   /plugin install context-hub@context-hub
   ```

   Le plugin installé suit la branche `main` du dépôt. Mise à jour : `/plugin marketplace update context-hub`, puis `/plugin` (ou mise à jour automatique au démarrage, à activer dans `/plugin`). Le plugin est servi depuis un cache rangé par version : une évolution du plugin s'accompagne d'une nouvelle `version` dans `.claude-plugin/plugin.json`, sinon la mise à jour ne la charge pas. Les hooks sont lus au démarrage d'une session : relancer les sessions après une mise à jour.

   **Développer le plugin** : pour essayer une modification non fusionnée, lancer une session avec `claude --plugin-dir /chemin/vers/context-hub/packages/claude-plugin`, sans installation ; si `/plugin` montre alors deux copies de `context-hub`, désactiver la version installée le temps du test. Une marketplace sur le dossier local (`/plugin marketplace add /chemin/vers/context-hub`) suit l'état du checkout (branche courante, modifications non commitées) : à éviter pour l'usage courant.

   Passer d'une marketplace locale à celle du dépôt : `/plugin marketplace remove context-hub`, puis les deux commandes ci-dessus. Retirer la marketplace désinstalle le plugin et peut effacer son état local (sessions rattachées, mode ouvrier) : le faire entre deux sessions de travail, puis refaire `/context-hub:join`.

3. Si vous aviez déjà déclaré le serveur à la main (`claude mcp add … context-hub …`), retirez cette entrée (`claude mcp remove context-hub`) : le plugin déclare le sien, et deux serveurs exposeraient les mêmes outils.

4. Vérifier : `/plugin` liste `context-hub`, `/mcp` montre le serveur connecté, `/hooks` montre les cinq hooks (`SessionStart`, `UserPromptSubmit`, `UserPromptExpansion`, `PreToolUse`, `Stop`).

## Variables

| Variable                | Défaut                  | Rôle                                                                                                                       |
| ----------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `CONTEXT_HUB_TOKEN`     | (aucun)                 | Jeton d'API, envoyé en `Authorization: Bearer` par le serveur MCP et par les hooks. Jamais écrit sur disque par le plugin. |
| `CONTEXT_HUB_URL`       | `http://127.0.0.1:8787` | URL du serveur (sans `/mcp`).                                                                                              |
| `CONTEXT_HUB_FAIL_MODE` | `open`                  | Serveur injoignable lors d'une écriture : `open` avertit sans bloquer, `closed` bloque.                                    |
| `CONTEXT_HUB_REPO`      | (déduit)                | Repo `owner/name` de la session ; sinon déduit de `git remote get-url origin`, ou `local/<dossier>`.                       |

## Identité de session

Chaque session Claude Code a un `session_id`, le même dans les hooks (entrée JSON) et dans les commandes (`${CLAUDE_SESSION_ID}`, vérifié avec Claude Code 2.1.331). Les commandes `/context-hub:*` sont traitées par le hook `UserPromptSubmit`, qui reçoit le texte brut de la commande, valide ses arguments (sans shell) et appelle l'API. L'état de la session est écrit dans `${CLAUDE_PLUGIN_DATA}/sessions/<session_id>.json` :

```json
{
  "version": 1,
  "workspace": "migration-auth",
  "label": "web-1",
  "repo": "allovoisins/front",
  "repoRoot": "/home/me/front",
  "cursor": 49,
  "joinedAt": "…"
}
```

Deux sessions dans le même repo (`web-1`, `web-2`) ont donc chacune leur état. Le label par défaut est `<repo>-<4 premiers caractères du session_id>` ; donnez-en un explicite (`/context-hub:join migration-auth web-1`) pour qu'il soit parlant dans le journal. `CLAUDE_ENV_FILE` n'est pas utilisé : `${CLAUDE_SESSION_ID}` suffit à relier commandes et hooks.

## Hooks

| Hook                  | Ce qu'il fait                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionStart`        | Session rattachée (reprise, compaction, `/clear`) : rejoint à nouveau et injecte le résumé (≈ 1 500 tokens). Mission tenue : rappel de ses paramètres et de l'accord qu'elle exige. Mode ouvrier : rappel du lot ; `/clear` le ferme.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `UserPromptSubmit`    | Commande `/context-hub:*` : la traite et injecte son compte rendu. Prompt ordinaire d'une session rattachée : `POST /sync` (nouvelles entrées depuis le curseur, ≈ 800 tokens, et heartbeat), puis avance le curseur. Mission en cours : heartbeat de la mission (`POST /api/missions/<slug>/heartbeat`, avec le jeton de réservation). Mode ouvrier sans mission tenue : prise de la suivante du lot. N'ouvre **jamais** le mode ouvrier.                                                                                                                                                                                            |
| `UserPromptExpansion` | Matcher `^context-hub:worker$` : la commande `/context-hub:worker <lot> <tag>` tapée par l'utilisateur, avec son espace de noms, ouvre le mode ouvrier et prend la première mission (voir « Mode ouvrier »).                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PreToolUse`          | `Write`, `Edit`, `MultiEdit`, `NotebookEdit` sous le dossier de données du plugin : refus, sans appel (état local, voir « Limites connues »). Sur un fichier du repo : `POST /check-write`. Claim d'une autre session : refus (`permissionDecision: "deny"`) avec la zone, le détenteur et l'échéance ; le serveur journalise le blocage.                                                                                                                                                                                                                                                                                             |
| `Stop`                | Fin d'un tour, mode ouvrier ouvert (accord de moins de 12 h) : heartbeat de la mission tenue ; si elle est close et qu'une mission du lot est prenable, la prend (même filtre et même compte rendu qu'au prompt) et bloque l'arrêt (`decision: "block"`, `reason` : compte rendu puis nouvelles entrées du workspace). Sinon (mission encore tenue, file vide, en attente, erreur) : rien, la session s'arrête. Ne boucle pas (une mission tenue n'est suivie d'aucune prise) ; Claude Code plafonne de toute façon à 8 relances d'affilée sans appel d'outil. Ne se déclenche ni sur une interruption (Échap) ni pour un sous-agent. |

Les hooks sortent toujours en code 0 et n'écrivent sur stdout que du JSON. Délais : 10 s (SessionStart, UserPromptSubmit, UserPromptExpansion), 15 s (Stop : heartbeat, prise puis delta du workspace, en série) et 5 s (PreToolUse), avec des appels HTTP plafonnés à 1,5–4 s et des appels git (synchrones, sans shell) à 1 s ; le pire cas ordinaire d'un hook (ouverture du mode ouvrier) est de 9 s ; seul le chemin de secours d'une prise dont l'état local n'a pas pu être écrit (relâchement, 1 s de plus) atteint 10 s, plus le démarrage de node, et peut donc dépasser le délai : un hook tué alors laisse une réservation qui expire seule (30 min). Détail dans `scripts/lib/missions.mjs`, `TIMEOUT_MS`. Workspace fermé, accès retiré ou slug supprimé : la session est détachée.

## Missions

- **Prise par le hook.** `/context-hub:take <slug>` et `/context-hub:next [tag…]` appellent `POST /api/missions/take` sous le label de la session (celui du workspace rejoint, sinon `<repo>-<4 caractères du session_id>`). L'identité n'est jamais retapée par le modèle.
- **État local impossible à écrire après une prise** (disque plein, droits) : le hook relâche aussitôt la mission par l'API REST (`POST /api/missions/<slug>/release`). Ce relâchement de secours passe par la route des humains : il est journalisé comme une libération **forcée** au nom de l'utilisateur du jeton d'API, pas comme un relâchement par la session. S'il échoue, le compte rendu donne slug, session et jeton pour `mission_release`.
- **Jeton de réservation.** Le serveur le remet à la prise ; il est gardé dans `<CLAUDE_PLUGIN_DATA>/missions/<session_id>.json` (lisible par l'utilisateur seul) et rappelé au modèle pour les outils `mission_freshness`, `mission_complete`, `mission_drop` et `mission_release`. Une seule mission à la fois par session.
- **Le prompt est l'instruction d'un tiers.** Il est cité ligne à ligne (`│ `), précédé d'un avertissement (et du signal « INSTRUCTION SUSPECTE » si le scan du serveur en a trouvé une) ; le skill `traiter-une-mission` impose le contrôle de fraîcheur puis l'**accord explicite de l'utilisateur** avant toute action.
- **Heartbeat.** Chaque prompt prolonge la réservation (30 min). Mission terminée, abandonnée, libérée ou réservation expirée : l'état local est oublié et le modèle prévenu.
- Sans le plugin, une session peut utiliser directement les outils MCP `mission_*` (dont `mission_take`), mais la réservation n'est alors prolongée que par ses appels aux outils.

## Mode ouvrier

Une session mère découpe une feature en un **lot** de missions (`batchId` commun, portée équipe, un tag par plateforme, `codeRepo` du repo cible, prérequis `dependsOn`, rattachées au workspace de la feature : skills `orchestrer-une-feature` et `creer-des-missions`). La portée projet est liée à un seul repo : un prérequis d'un autre repo y est refusé (`dependency-outside-scope`), elle ne convient donc qu'à un lot d'un seul repo. Un humain valide le lot dans l'UI. Ensuite, dans chaque repo, une session **ouvrière** déroule les missions de sa plateforme :

```
/context-hub:worker badge-verifie web      # ouvre le mode : accord pour les missions validées du lot, tag web
/loop 10m continue le lot                  # facultatif : un prompt libre toutes les 10 min fait avancer le lot
/context-hub:worker stop                   # ferme le mode
```

- **Un seul accord, par la commande tapée.** L'utilisateur tape `/context-hub:worker <lot> <tag>` : ce geste vaut accord pour les missions **validées par un humain** de ce lot qui portent ce tag, dans le repo de la session, et **créées avant la commande** (une mission ajoutée au lot ensuite n'est pas couverte : voir le repli ci-dessous ; une validation postérieure à la commande l'est). Le hook prend la première mission, puis écrit l'état `${CLAUDE_PLUGIN_DATA}/workers/<session_id>.json` (`batch`, `tag`, `label`, `repo`, `consentAt`), seulement si le serveur a répondu : prise impossible ou réponse inattendue, le mode n'est pas ouvert (et un mode ouvert auparavant est fermé). Le modèle la traite sans redemander l'accord (skill `travailler-en-ouvrier`). Il montre toujours le prompt et la fraîcheur, ne travaille que dans le périmètre de la mission, ouvre une PR sans fusion ni push sur la branche principale, puis appelle `mission_complete` avec la PR.
- **Prise.** `POST /api/missions/take` avec `next: { tags: [tag], repo, batch, approvedOnly: true }`. Le serveur ne sert qu'une mission prête, hors attente, de ce lot, approuvée par un humain (validée dans l'UI, ou créée par un humain) : une mission personnelle créée par une session n'est jamais servie. Une mission à la fois, comme pour `/next` ; la suivante est prise à la fin du tour qui clôt la mission (hook `Stop`), sinon au prompt suivant (prompt tapé ou itération de `/loop`). Un prérequis clos dans un autre repo ne réveille pas une session arrêtée : `/loop 10m continue le lot` reste utile pour ces attentes.
- **Lot vide.** S'il reste des missions en attente de leurs prérequis, à valider ou en cours ailleurs, le mode reste ouvert, avec le décompte. Sinon, le lot est épuisé pour ce tag : le mode est fermé et le modèle le dit. Une mission prête sans validation humaine (personnelle, créée par une session) n'est jamais servie et ne peut pas être validée. Elle ne retient donc pas le mode : elle est citée à part (« non servie(s) au mode ouvrier ») avec sa commande `/context-hub:take <slug>`, qui demande un accord par mission.
- **Repli sur l'accord par mission.** Une mission prise en mode ouvrier n'est **pas** couverte par l'accord du lot dans ces cas : signalée suspecte, non approuvée, hors du lot, **ajoutée au lot après l'accord** (`createdAt` de la mission, horodatage du serveur, égal ou postérieur au `consentAt` de l'état ouvrier ; date de création ou heure serveur de la prise absente ou illisible : même repli), prompt trop long (la place qui reste dans le compte rendu, une fois comptés tous les textes qui le précèdent, ne suffit pas à le citer en entier), fraîcheur non calculable (commit inconnu localement). Il en va de même quand des fichiers ont changé depuis le commit et que le constat n'est plus vérifié. Le compte rendu le dit, et le modèle attend l'accord explicite (skill `traiter-une-mission`).
- **Durée.** L'accord du lot vaut 12 h depuis la commande tapée. `/context-hub:worker stop` et `/clear` le ferment aussi. Dans chaque cas, le hook l'annonce et rappelle qu'une mission encore prise exige l'accord explicite, sinon `mission_release`. Commande relancée : le texte relancé par `/loop` (vu par `UserPromptSubmit` seul) est sans effet. Retapée avec une mission tenue, elle est sans effet : le mode reste ouvert sur son lot. Retapée sans mission tenue, elle **rouvre** le mode : nouvel accord, pour 12 h, éventuellement pour un autre lot ou un autre tag.

### Pourquoi l'ouverture est réservée à la commande tapée

`UserPromptSubmit` se déclenche aussi pour une itération de `/loop` ou une tâche planifiée, et son entrée ne dit pas si le prompt a été tapé. Or le modèle peut planifier `/loop 1m /context-hub:worker lot tag`, par exemple sous l'influence du prompt d'une mission écrit par un tiers. Si `UserPromptSubmit` ouvrait le mode, l'accord du lot serait donné sans geste humain. Le mode ne s'ouvre donc que par le hook **`UserPromptExpansion`**, qui se déclenche quand une commande **tapée par l'utilisateur** est développée en prompt. Le hook vérifie `expansion_type === 'slash_command'`, `command_name === 'context-hub:worker'` et `command_source === 'plugin'` (une commande homonyme d'un projet n'ouvre rien). L'entrée du hook n'identifie pas le plugin d'origine : la forme sans espace de noms (`/worker <lot> <tag>`) pourrait venir d'un autre plugin, elle **n'ouvre donc rien** ; seule `/context-hub:worker <lot> <tag>` ouvre le mode. `commands/worker.md` est en `disable-model-invocation: true`, ce qui empêche le modèle d'invoquer la commande lui-même. Le texte `/context-hub:worker …` vu par `UserPromptSubmit` n'ouvre ni ne change rien ; seul `stop` y est traité (`/context-hub:worker stop` comme `/worker stop`), puisqu'arrêter n'est jamais dangereux. Un `/worker <a> <b>` sans espace de noms n'est pas intercepté : c'est un prompt ordinaire pour le hook (heartbeat, prise de la suivante d'un lot déjà ouvert, delta du workspace). Pour faire avancer un lot avec `/loop`, on utilise un prompt libre (`/loop 10m continue le lot`), pas la commande.

### Version de Claude Code

Le mode ouvrier exige le hook `UserPromptExpansion` (vérifié avec Claude Code 2.1.334, où `claude plugin validate` accepte ce `hooks.json` ; le changelog ne date pas son introduction). Avec une version qui ne le connaît pas, le mode **ne s'ouvre pas**, ce qui est un échec sûr : le modèle constate l'absence du compte rendu « Mode ouvrier ouvert pour le lot », le dit, et ne prend aucune mission. Les autres commandes et hooks du plugin ne dépendent pas de cet événement. Vérifier : `/hooks` doit lister `UserPromptExpansion`.

## Limites connues

- Le blocage porte sur les outils d'édition de fichiers. Une écriture par Bash (`sed -i`, redirection `>`) n'est pas interceptée : le skill interdit ce contournement, mais ce n'est pas une garantie technique.
- Un fichier hors du repo de la session (autre repo, `/tmp`) n'est jamais vérifié.
- L'état local du plugin (`${CLAUDE_PLUGIN_DATA}/workers/`, `missions/`, `sessions/`) n'a pas d'intégrité propre : l'état ouvrier y vaut accord du lot. `PreToolUse` refuse toute écriture `Write`, `Edit`, `MultiEdit` ou `NotebookEdit` sous ce dossier (chemin résolu, liens symboliques compris), même sans workspace rejoint. Une écriture par Bash (`echo > …`, `cp`) n'est pas interceptée : le skill `travailler-en-ouvrier` l'interdit, mais ce n'est pas une garantie technique.
- Fail-open par défaut : si le serveur est injoignable, l'écriture passe avec un avertissement (`systemMessage`, parfois discret). Le fichier est aussi mémorisé dans l'état de la session et signalé au modèle au premier prompt où le serveur répond, pour qu'il prévienne l'utilisateur et les autres sessions.
- Mode ouvrier, missions ajoutées au lot après l'accord : avec le jeton partagé entre l'UI et les sessions (ROADMAP « Portée des jetons »), une session sous injection pourrait créer par `POST /api/missions` une mission « humaine » dans un lot ouvert. L'accord du lot ne couvre donc que les missions créées **strictement avant** lui ; les autres retombent sur l'accord par mission. Cette borne réduit le risque sans le supprimer : une mission créée avant la commande reste couverte, et la vraie correction est la séparation des jetons. La comparaison oppose l'horloge du serveur (`createdAt`) à celle du poste (`consentAt`) : le hook estime leur décalage par l'heure serveur de la prise (`claim.acquiredAt`) et retient la borne la plus prudente ; la latence ne peut que faire redemander l'accord d'une mission créée juste avant la commande (sans danger). Heure de prise absente ou illisible : repli. La borne ne protège pas d'une **modification** après l'accord : avec le même jeton, une session peut réécrire par `PATCH /api/missions/{slug}` le prompt ou les tags d'une mission du lot créée avant la commande ; créée par un humain, elle reste approuvée, donc couverte. Seule la séparation des jetons (et, à terme, une règle serveur) ferme ce chemin. Pour couvrir des missions ajoutées depuis, l'utilisateur retape la commande sans mission tenue.
- Mode ouvrier : l'ordre `UserPromptExpansion` / `UserPromptSubmit` pour une commande tapée n'est pas documenté. Le hook tolère les deux ordres : si `UserPromptSubmit` voit la commande moins d'une minute après l'accord, il n'ajoute pas de note « déjà ouvert ». Il n'est pas non plus garanti noir sur blanc que `UserPromptExpansion` ne se déclenche jamais pour une itération de `/loop` (vérification manuelle (b) de [`TESTING.md`](TESTING.md)).
- Fermeture par `/clear` : l'état est rangé par `session_id`. Le hook suppose que `/clear` le garde (le `SessionStart` qui suit le `/clear` lit le même fichier). Si une version de Claude Code donnait un nouvel identifiant après `/clear`, l'annonce « Mode ouvrier fermé par /clear » n'apparaîtrait pas ; la nouvelle conversation n'aurait ni mode ouvrier ni mission (rien n'y serait pris sous l'accord du lot), mais la mission tenue avant `/clear` resterait réservée sans heartbeat jusqu'à son expiration (30 min). Vérification manuelle O-e de [`TESTING.md`](TESTING.md).
- `/worker` sans espace de noms : le hook ne peut pas distinguer, par `command_name` seul, la commande de ce plugin d'une commande `worker` d'un autre plugin. `/worker <lot> <tag>` n'ouvre donc pas le mode (taper `/context-hub:worker <lot> <tag>`) ; `/worker stop` le ferme, puisqu'arrêter est sans danger.
- « Approuvée par un humain » (`approvedOnly`) est un filtre de pertinence, pas une frontière de sécurité : l'UI et les sessions présentent le même type de jeton, une session pourrait donc créer une mission « humaine » ou valider par l'API REST. Le skill `orchestrer-une-feature` l'interdit à la session mère, mais ce n'est pas une garantie technique (« Portée des jetons » dans [`ROADMAP.md`](../../ROADMAP.md)).
- Les notifications MCP `resources/updated` ne sont envoyées qu'aux clients du protocole 2025 ; le plugin n'en dépend pas (il synchronise à chaque prompt).

## Développement

```sh
pnpm --filter @context-hub/claude-plugin typecheck   # tsc --checkJs sur les scripts (JSDoc)
pnpm --filter @context-hub/claude-plugin lint
pnpm --filter @context-hub/claude-plugin test        # handlers + hook.mjs lancé comme processus
claude plugin validate packages/claude-plugin
```

Test réel à plusieurs sessions : [`TESTING.md`](TESTING.md).
