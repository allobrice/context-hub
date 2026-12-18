# Déployer Mnémosyne sur un VPS

Une instance partagée par les devs, derrière le VPN de l'entreprise, en HTTPS. Trois conteneurs
(`docker-compose.prod.yml`) :

| Service  | Rôle                                                                 | Publié                                      |
| -------- | -------------------------------------------------------------------- | ------------------------------------------- |
| `proxy`  | Caddy : TLS (Let's Encrypt, DNS-01), UI, relais de `/api` et `/mcp`. | 80 et 443, sur l'adresse côté VPN seulement |
| `server` | API REST et MCP, une seule instance.                                 | non (réseau interne)                        |
| `db`     | Postgres 18.                                                         | non (réseau interne, sans route sortante)   |

Les secrets sont des **fichiers** (`/etc/mnemo/secrets/`), montés en lecture seule : jamais
dans `.env.prod`, dans l'environnement des conteneurs (`docker inspect`) ni dans les journaux.

## 1. Prérequis

- **VPS** joignable depuis les postes **via le VPN** (FortiGate), avec une sortie vers Internet
  (`api.github.com`, `github.com`, Let's Encrypt, serveur acme-dns). Docker Engine et le plugin
  `compose`.
- **Nom** : un sous-domaine, par exemple `mnemosyne.allovoisins.com`, résolu vers l'adresse **privée**
  du VPS par le DNS poussé par le VPN (split DNS). Aucun enregistrement `A` public n'est nécessaire.
- **GitHub App** de l'org (fiche ci-dessous) : Client ID et client secret.

## 2. Certificat : DNS-01 délégué à acme-dns

Le serveur n'est pas joignable depuis Internet : Let's Encrypt ne peut pas valider par HTTP. Caddy
valide donc par DNS (enregistrement TXT `_acme-challenge`). Pour ne laisser sur le VPS **aucun jeton
capable de modifier la zone `allovoisins.com`**, le TXT est délégué à un serveur
[acme-dns](https://github.com/joohoi/acme-dns) qui ne gère que lui.

1. **S'enregistrer** auprès d'un serveur acme-dns (instance de l'équipe infra, ou publique) :

   ```sh
   curl -s -X POST https://<serveur-acme-dns>/register \
     -H 'Content-Type: application/json' \
     -d '{"allowfrom": ["<IP publique de sortie du VPS>/32"]}'
   ```

   La réponse contient `username`, `password`, `subdomain` et `fulldomain`.

2. **Créer le CNAME** dans la zone publique (une fois, par l'équipe qui gère le DNS) :

   ```
   _acme-challenge.mnemosyne.allovoisins.com.  CNAME  <fulldomain>.
   ```

3. **Écrire les identifiants** sur le VPS, hors du dépôt, lisibles par root seulement :

   ```sh
   sudo install -d -m 0700 /etc/mnemo
   sudo tee /etc/mnemo/acmedns.json >/dev/null <<'JSON'
   {"username": "…", "password": "…", "subdomain": "…", "server_url": "https://<serveur-acme-dns>"}
   JSON
   sudo chmod 0400 /etc/mnemo/acmedns.json
   ```

Les postes n'ont rien à installer : le certificat est public (Let's Encrypt), Node et les navigateurs
lui font confiance.

## 3. GitHub App (par un owner de l'org)

Org `AlloVoisins` → Settings → Developer settings → GitHub Apps → New GitHub App :

- **Callback URL** : `https://mnemosyne.allovoisins.com/api/auth/callback`.
- **Expire user authorization tokens** : coché. **Request user authorization during installation** :
  décoché. **Webhook** : désactivé.
- **Permissions** : Repository → Metadata (lecture), Organization → Members (lecture). Rien d'autre.
- **Installer** l'app sur l'org `AlloVoisins`, sur **All repositories** : le filtrage par accès
  repo (§9) n'ouvre que les repos de l'installation.
- Transmettre Client ID et client secret par un canal sûr (gestionnaire de mots de passe).

Pour le dev local, une **seconde** app, avec la callback `http://localhost:5173/api/auth/callback`.

## 4. Installation

```sh
git clone https://github.com/allobrice/context-hub.git /opt/mnemo && cd /opt/mnemo
cp .env.prod.example .env.prod   # domaine, adresse côté VPN, Client ID : aucun secret
```

**Secrets** : un fichier par secret, dans un dossier lisible par root et par le groupe 1000
(l'utilisateur `node` du conteneur serveur ; Postgres lit le sien en root à l'initialisation) :

```sh
d=/etc/mnemo/secrets
sudo install -d -o root -g 1000 -m 0750 "$d"
openssl rand -hex 24      | sudo tee "$d/postgres_password"    >/dev/null
openssl rand -base64 32   | sudo tee "$d/encryption_key"       >/dev/null
sudo tee "$d/github_client_secret" >/dev/null   # coller le secret de la GitHub App, puis Ctrl-D
sudo chown root:1000 "$d"/* && sudo chmod 0440 "$d"/*
```

Copier aussitôt `encryption_key` dans le gestionnaire de secrets de l'équipe, **à part** des
sauvegardes : sans elle, une base restaurée oblige chacun à se reconnecter.

Pour la première mise en route, décommenter `MNEMO_ACME_CA` (staging Let's Encrypt) : le
navigateur affichera un certificat non reconnu, mais une erreur de configuration DNS ne consommera
pas le quota de production. Une fois le certificat de staging obtenu, recommenter la ligne, puis
supprimer le volume `caddy_data` et relancer.

```sh
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f proxy   # obtention du certificat
```

Le serveur applique les migrations au démarrage. Sur une base vide, aucun compte n'existe : chaque
membre de l'org crée le sien en se connectant avec GitHub. Pour reprendre une base existante (dump
d'un poste) et rattacher un compte à son login GitHub, voir `MNEMO_GITHUB_LINKS`.

## 5. Vérifications de recette

- `https://mnemosyne.allovoisins.com` depuis un poste sur le VPN : certificat valide, écran de
  connexion, puis connexion GitHub.
- Hors VPN : le nom ne résout pas, ou ne répond pas.
- Page **Connexion MCP** : créer un jeton d'agent, l'exporter dans `MNEMO_TOKEN`, puis dans
  Claude Code (URL MCP affichée par la page, `https://…/mcp`) : `search_contexts` répond.
- Une deuxième instance du serveur sur la même base s'arrête aussitôt :

  ```sh
  docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps server
  # → « Une autre instance du serveur Mnémosyne tient déjà cette base »
  ```

- `curl -sk -o /dev/null -w '%{http_code}\n' -H 'Host: autre.example' https://<IP>/api/workspace`
  → `403` (Host non autorisé).
- **Accès repo** : un dev sans accès à un repo **privé** de l'org ne voit pas ses missions ni ses
  contextes de projet, et ne peut pas en créer. Vérifier aussi l'inverse, avec un compte qui a
  accès à un repo privé : la liste de GitHub (« repositories accessible to the user access
  token ») omet parfois des repos privés ; s'il en manque, vérifier que l'App est installée sur
  **All repositories**.

## 6. Exploitation

| Action                   | Commande (depuis `/opt/mnemo`)                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Mettre à jour            | `git pull && docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`                                          |
| Journaux du serveur      | `docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f server`                                                     |
| Émettre un jeton (admin) | `docker compose -f docker-compose.prod.yml --env-file .env.prod exec server node --import tsx src/infrastructure/db/cli/token.ts …` |
| Arrêter                  | `docker compose -f docker-compose.prod.yml --env-file .env.prod down` (les volumes restent)                                         |

**Une seule instance** : l'état temps réel (sessions MCP, événements, maintenance) vit dans le
processus. Le serveur prend un verrou consultatif Postgres au démarrage ; s'il le perd (Postgres
redémarré), il s'arrête et Docker le relance. Ne jamais ajouter de `replicas`.

## 7. Sauvegardes et restauration

Objectifs : perte de données au plus **24 h** (RPO), remise en service en moins d'**1 h** (RTO ;
une restauration de la base de démo prend une dizaine de secondes).

| Élément                           | Où                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| Dumps quotidiens (14)             | `/var/backups/mnemo/daily/`, chaque nuit vers 3 h 15 (`pg_dump`, format custom)     |
| Dumps hebdomadaires (8)           | `/var/backups/mnemo/weekly/`, le dimanche                                           |
| Copie hors du VPS                 | `MNEMO_BACKUP_POST_HOOK` (destination à choisir avec l'IT, chiffrée)                |
| Clé `ENCRYPTION_KEY`, `.env.prod` | **À part** des dumps (gestionnaire de secrets) : un dump seul ne la contient pas    |
| Vérification                      | Chaque dimanche sur le VPS (dernier dump) et en CI (`.github/workflows/backup.yml`) |

Les scripts (`deploy/backup/`) visent l'instance donnée par `MNEMO_COMPOSE_ARGS`
(`-f docker-compose.prod.yml --env-file .env.prod` en production, vide pour le compose local).

**Installer les timers** (une fois) :

```sh
sudo install -d -m 0700 /var/backups/mnemo
sudo cp deploy/backup/mnemo-*.service deploy/backup/mnemo-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mnemo-backup.timer mnemo-restore-check.timer
sudo systemctl start mnemo-backup.service   # première sauvegarde, tout de suite
systemctl list-timers 'mnemo-*'             # prochaines exécutions
journalctl -u mnemo-backup -u mnemo-restore-check   # résultats
```

**Copie hors du VPS** : un script à vous, appelé avec le chemin du dump, qui le chiffre et l'envoie
(ex. `restic backup`, `rclone copy` vers un remote `crypt`). Le déclarer dans
`/etc/mnemo/backup.env` (droits 0600) :

```sh
MNEMO_BACKUP_POST_HOOK=/usr/local/bin/mnemo-offsite
```

Son échec fait échouer la sauvegarde (visible dans `systemctl --failed`) ; le dump local reste.

**Vérifier un dump** sans toucher à l'instance (Postgres jetable, migrations, comptes par table) :

```sh
deploy/backup/restore-check.sh /var/backups/mnemo              # le plus récent
deploy/backup/restore-check.sh /var/backups/mnemo/weekly/mnemo-….dump
```

**Restaurer** (remplace la base ; une sauvegarde de la base actuelle est faite avant) :

```sh
export MNEMO_COMPOSE_ARGS="-f docker-compose.prod.yml --env-file .env.prod"
export MNEMO_BACKUP_DIR=/var/backups/mnemo
deploy/backup/restore.sh --yes /var/backups/mnemo/daily/mnemo-….dump
```

Le serveur est arrêté pendant l'opération puis relancé (migrations au démarrage). Avec un autre
`.env.prod` (VPS reconstruit), reprendre **la même** `MNEMO_ENCRYPTION_KEY` : sinon les
refresh tokens GitHub stockés sont illisibles, et chacun doit se reconnecter ; les webhooks Teams
des workspaces aussi (envois en échec, signalés dans le journal du workspace) : un membre recolle
l'URL dans le panneau « Notifications ».

**Sur un poste** (compose local) : `MNEMO_BACKUP_DIR=~/mnemo-backups
deploy/backup/backup.sh` ; la vérification demande l'image locale
(`MNEMO_SERVER_IMAGE=mnemo-server:local`).

## 8. Secrets : inventaire et rotation

| Secret                     | Fichier (`/etc/mnemo/secrets/`) | Effet d'une fuite                             | Rotation                                    |
| -------------------------- | ------------------------------- | --------------------------------------------- | ------------------------------------------- |
| Mot de passe Postgres      | `postgres_password`             | Base lisible depuis le réseau interne         | Script, sans coupure notable                |
| Secret de la GitHub App    | `github_client_secret`          | Usurpation de l'app (échange de codes)        | Deux secrets possibles côté GitHub          |
| Clé de chiffrement         | `encryption_key`                | Refresh tokens GitHub lisibles (avec un dump) | Ancienne clé en lecture, rechiffrement auto |
| Identifiants acme-dns      | `/etc/mnemo/acmedns.json`       | Émission de certificats pour le sous-domaine  | Nouvel enregistrement acme-dns + CNAME      |
| Jetons d'agent (`mnemo_…`) | base (hash seulement)           | Accès agent au nom de son propriétaire        | Révocation dans l'UI, nouveau jeton         |
| Sessions de l'UI           | base (hash seulement)           | Session volée jusqu'à expiration (8 h / 7 j)  | Déconnexion forcée                          |

Toutes les commandes se lancent depuis `/opt/mnemo`, avec :

```sh
export MNEMO_COMPOSE_ARGS="-f docker-compose.prod.yml --env-file .env.prod"
alias dc="docker compose $MNEMO_COMPOSE_ARGS"
```

**Mot de passe Postgres** (tiré au hasard, `ALTER ROLE`, fichier réécrit en place, serveur relancé) :

```sh
sudo env MNEMO_SECRETS_DIR=/etc/mnemo/secrets \
  MNEMO_COMPOSE_ARGS="$MNEMO_COMPOSE_ARGS" \
  deploy/secrets/rotate-postgres-password.sh
```

**Secret de la GitHub App** (aucune coupure) :

1. GitHub → l'app → **Generate a new client secret** (l'ancien reste valide).
2. Le réécrire **en place** : `sudo tee /etc/mnemo/secrets/github_client_secret >/dev/null`.
3. `dc restart server`, puis se connecter à l'UI pour vérifier.
4. GitHub → supprimer l'ancien secret.

**Clé de chiffrement** (refresh tokens GitHub et webhooks Teams stockés ; aucune reconnexion) :

1. `sudo mv` de `encryption_key` vers `encryption_key_previous` dans le dossier des secrets, puis une
   nouvelle clé : `openssl rand -base64 32 | sudo tee …/encryption_key`, droits `root:1000 0440`.
2. Dans `.env.prod`, décommenter `MNEMO_ENCRYPTION_KEY_PREVIOUS_FILE`, puis
   `dc up -d server`. L'ancienne clé ne sert plus qu'à lire.
3. Attendre une vérification d'appartenance (toutes les heures) : chaque refresh token est
   rechiffré avec la nouvelle clé. Vérifier dans `dc logs server` qu'`auth.maintenance` ne compte
   aucun `failed`. La même maintenance rechiffre les webhooks Teams des workspaces (tâche
   `notify-webhooks` : `rotated`, puis 0 au passage suivant ; `unreadable` doit rester à 0).
4. Recommenter la ligne, `dc up -d server`, supprimer `encryption_key_previous` et mettre à jour le
   gestionnaire de secrets. Un compte qui n'a pas été vérifié entre-temps (refresh token illisible)
   devra simplement se reconnecter.

**Jetons d'agent** : chacun révoque les siens dans l'UI (page Connexion MCP). En urgence, tous les
jetons d'un utilisateur :

```sh
dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
UPDATE api_tokens
SET revoked_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE user_id = 'login-du-compte' AND revoked_at IS NULL;
SQL
```

Un départ de l'org désactive déjà le compte (sessions et jetons) à la vérification horaire.

**Sessions de l'UI** (déconnexion forcée de tous) :

```sh
dc exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM ui_sessions"'
```

**Après une fuite** : faire tourner le secret concerné, puis vérifier dans les journaux
(`dc logs server`) les connexions et refus (`auth.login`, `auth.login_refused`), et dans l'UI la
dernière utilisation des jetons. Les journaux ne contiennent jamais de secret, de jeton ni de
contenu : ils se partagent sans précaution.

## 9. Ce que le déploiement garantit

- **HTTPS seulement** : le serveur refuse de démarrer si `MNEMO_WEB_ORIGIN` n'est pas en
  `https://` hors de la machine locale. HSTS sur le frontal.
- **`Host` validé sur `/api` et `/mcp`** : seul le nom du déploiement est accepté (DNS rebinding,
  requêtes adressées à un autre nom). La sonde de santé `/api/health` reste ouverte.
- **Origines** : CORS et `/mcp` n'acceptent que l'origine du front ; plus les noms loopback en local
  seulement.
- **Content-Security-Policy** stricte (`script-src 'self'`, aucun script ni style inline, aucune
  ressource tierce hormis l'avatar GitHub de l'utilisateur, `avatars.githubusercontent.com`, pas
  d'iframe).
- **Exposition minimale** : frontal publié sur l'adresse côté VPN seulement ; serveur et base sur
  des réseaux internes ; conteneurs en lecture seule, sans capacités (sauf l'écoute sur 80/443 pour
  le frontal), `no-new-privileges`.
- **Connexion de dev** impossible : refusée hors front en http loopback.
- **Visibilité par accès repo GitHub** : une mission (repo du code et, en portée Projet, repo de
  la portée) ou un contexte de projet n'est visible que si GitHub ouvre ce repo à l'utilisateur.
  - Les repos accessibles sont relus au login et à la revérification horaire (fermeture ≤ 1 h
    après un retrait d'accès), comparés en minuscules.
  - Repo d'un propriétaire où l'App n'est pas installée (ex. compte personnel) : visible de son
    créateur seul. Pour en partager un, installer aussi l'App sur ce compte.
  - **Fail closed** : sans relecture réussie depuis 24 h (ou jamais, comme un compte de
    `db:token` jamais connecté par GitHub), aucun repo de l'org n'est visible.
  - Créer une mission ou un contexte de projet sur un repo de l'org inaccessible est refusé
    (`repo-forbidden`).
  - Restent visibles de tous les membres : contextes `team`, et workspaces pour leurs membres
    (l'invitation est un partage explicite).
- **Secrets en fichiers** : l'environnement des conteneurs ne porte que leurs chemins ; un secret
  défini à la fois en variable et en fichier est refusé au démarrage ; les erreurs de configuration
  citent la variable et le chemin, jamais la valeur.
