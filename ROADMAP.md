# Roadmap : hors périmètre de la v1

Volontairement exclus de la v1 (mission « serveur + MCP + branchement de l'UI ») :

- **Déploiement** (hébergement, TLS, nom de domaine, sauvegardes de la base). Postgres et `docker compose` sont en place pour un usage **local** (ports publiés sur `127.0.0.1`) : voir « Avant un déploiement multi-utilisateurs » ci-dessous.
- **OAuth** : la v1 authentifie par jeton Bearer (hash sha-256 en base). L'UI ne s'authentifie que par un proxy qui injecte le jeton (Vite en dev, Caddy dans le conteneur `web`).
- **Multi-équipes** : une seule équipe en v1 ; la portée `team` est visible par tout utilisateur authentifié.
- **Diff entre versions** (« Comparer… » reste désactivé avec tooltip).
- **Plusieurs instances du serveur** : le bus `ContextEvents` et les sessions MCP 2025 vivent en mémoire d'un processus. Au-delà d'une instance : pub/sub partagé (`ServerEventBus` du SDK) et sessions collantes, ou clients 2026-07-28 uniquement (sans état).
- **Expiration des sessions MCP inactives** : v1 = plafond de sessions et fermeture par le client (`DELETE`).
- **Validation du Host sur `/api/*`** : appliquée sur `/mcp` (DNS rebinding) ; l'API est protégée par le jeton Bearer et CORS.
- **Authentification de l'UI hors dev** : en v1 le jeton n'est injecté que par un proxy (Vite, ou Caddy dans le conteneur `web`) ; une UI déployée demandera une session (OAuth / cookie) côté serveur.

## Postgres : chantiers ultérieurs

- **Types natifs** : les dates restent des chaînes ISO 8601 UTC en `text` et le JSON du `text` (diff minimal lors de la bascule depuis SQLite, tri inchangé). Passer à `timestamptz` et `jsonb` (requêtes sur dates et JSON, contraintes) est une migration à part.
- **Contraintes `CHECK`** sur les colonnes à valeurs énumérées (`status`, `kind`, `priority`…), validées aujourd'hui par le code (Zod, domaine).
- **Index plein texte** : config `simple` + `unaccent`, sans racinisation (« publier » ne trouve pas « publié »). Une config française (`french`) est possible, au prix d'une recherche moins prévisible en préfixe.

## Avant un déploiement multi-utilisateurs (VPS) : bloquants

- **Proxy de l'UI mono-utilisateur** : le conteneur `web` (Caddy) injecte UN jeton (`CONTEXT_HUB_DEV_TOKEN`) sur toute requête `/api` qui l'atteint. Exposé au réseau, il donnerait ce compte à quiconque joint le port. Il faut une authentification de l'UI côté serveur (OAuth / session) et retirer l'injection.
- **TLS et nom de domaine** ; `CONTEXT_HUB_ALLOWED_HOSTS` et `CONTEXT_HUB_WEB_ORIGIN` à régler sur le domaine public.
- **Sauvegardes Postgres** (`pg_dump` planifié ou sauvegarde du volume) et procédure de restauration testée.
- **Secrets** : `.env` local aujourd'hui ; un déploiement demande un gestionnaire de secrets et la rotation du mot de passe Postgres et des jetons.
- **Une seule instance** du serveur (bus d'évènements et sessions MCP en mémoire, voir plus haut). Les migrations au démarrage sont sérialisées par un verrou consultatif.
- **Multi-équipes** : la portée `team` est visible de tout utilisateur authentifié.

## Workspaces : hors périmètre (phases 7 à 9)

- **Tâches avec dépendances** (`Task`) entre sessions.
- **Artefacts versionnés** (`Artifact`) attachés à un workspace.
- **Rôles par plateforme** (intégration de Zeus) : en v1, tout membre peut inviter, écrire, réserver, libérer de force et fermer.
- **SSE ou WebSocket** pour l'UI : la v1 fait du polling (`GET /entries?since=`).
- **Notifications externes** (Slack…).
- **`notifications/resources/updated` pour les clients 2026-07-28** : le bus du SDK (`handler.notify.resourceUpdated`) diffuse à tout flux abonné à l'URI sans contrôle d'appartenance ; seules les sessions 2025 membres et abonnées sont notifiées.
- **Plusieurs instances** : la déduplication des entrées de blocage (`check-write`) vit en mémoire du processus, comme les bus d'évènements.

## Missions : hors périmètre (phase 10)

- **Assignation à une personne** : une mission est prise par la première session qui la demande.
- **Pont vers Jira** (création ou synchronisation de tickets).
- **Notifications externes** (Slack…) à la création, à la validation ou à la fin d'une mission.
- **Rattacher ou détacher une mission existante** : le rattachement à un workspace se choisit à la création seulement (`workspace`) ; ni « Modifier » ni une action dédiée ne le changent ensuite.
- **Portée des jetons** : l'UI (par son proxy) et les sessions Claude Code présentent le même type de jeton Bearer, donc une session peut appeler `POST /api/missions` (mission « créée par un humain ») ou `/validate`. Le filtre `next.approvedOnly` n'est donc qu'un filtre de pertinence, pas une frontière de sécurité. Correction : une portée par jeton (`api_tokens` : UI ou session), création humaine et validation réservées aux jetons d'UI. Même cause : le titre d'une mission rattachée, modifiable par tout lecteur de sa portée (et donc par une session, via le jeton partagé), est recopié dans le journal du workspace (entrées `system/mission`), y compris par un utilisateur qui n'en est pas membre.
- **Plusieurs instances** : le balayage de l'échu est fait dans la transaction de chaque `take` et par la maintenance horaire du processus (`FOR UPDATE SKIP LOCKED` : deux instances ne traiteraient pas la même mission, mais les bus d'évènements restent en mémoire).

## Risques résiduels acceptés en v1 (audit phase 6, P3)

- Le slug est unique pour tout l'espace : `slug-taken` révèle qu'un slug existe, même dans un contexte personnel d'autrui. Les noms de tags du registre et l'aperçu de fusion portent aussi sur tous les contextes ; renommer ou supprimer un tag modifie les contextes personnels d'autrui (la taxonomie est commune).
- Les tags saisis dans un brouillon ne sont pas validés par `isValidTagName` (ils le sont par la taxonomie).
- Un faux positif est identifié par `ligne + motif` : il couvre tous les secrets du même motif sur la même ligne.
- Pas d'expiration des sessions MCP inactives (plafonds par utilisateur et global seulement).
- Workspaces : un non-membre reçoit 403 `WORKSPACE_FORBIDDEN`, ce qui révèle qu'un slug de workspace existe (maquette 30, voulu par la SPEC).
