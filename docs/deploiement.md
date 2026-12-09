# Déployer Context Hub sur un VPS

Une instance partagée par les devs, derrière le VPN de l'entreprise, en HTTPS. Trois conteneurs
(`docker-compose.prod.yml`) :

| Service  | Rôle                                                                 | Publié                                      |
| -------- | -------------------------------------------------------------------- | ------------------------------------------- |
| `proxy`  | Caddy : TLS (Let's Encrypt, DNS-01), UI, relais de `/api` et `/mcp`. | 80 et 443, sur l'adresse côté VPN seulement |
| `server` | API REST et MCP, une seule instance.                                 | non (réseau interne)                        |
| `db`     | Postgres 18.                                                         | non (réseau interne, sans route sortante)   |

Pas encore couvert ici : secrets en fichiers et procédure de rotation (chantier suivant, voir
[`ROADMAP.md`](../ROADMAP.md)).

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
   sudo install -d -m 0700 /etc/context-hub
   sudo tee /etc/context-hub/acmedns.json >/dev/null <<'JSON'
   {"username": "…", "password": "…", "subdomain": "…", "server_url": "https://<serveur-acme-dns>"}
   JSON
   sudo chmod 0400 /etc/context-hub/acmedns.json
   ```

Les postes n'ont rien à installer : le certificat est public (Let's Encrypt), Node et les navigateurs
lui font confiance.

## 3. GitHub App (par un owner de l'org)

Org `AlloVoisins` → Settings → Developer settings → GitHub Apps → New GitHub App :

- **Callback URL** : `https://mnemosyne.allovoisins.com/api/auth/callback`.
- **Expire user authorization tokens** : coché. **Request user authorization during installation** :
  décoché. **Webhook** : désactivé.
- **Permissions** : Repository → Metadata (lecture), Organization → Members (lecture). Rien d'autre.
- **Installer** l'app sur l'org `AlloVoisins`.
- Transmettre Client ID et client secret par un canal sûr (gestionnaire de mots de passe).

Pour le dev local, une **seconde** app, avec la callback `http://localhost:5173/api/auth/callback`.

## 4. Installation

```sh
git clone https://github.com/allobrice/context-hub.git /opt/context-hub && cd /opt/context-hub
cp .env.prod.example .env.prod && chmod 0600 .env.prod
# Renseigner .env.prod : domaine, adresse côté VPN, mot de passe Postgres, GitHub App, clé.
#   POSTGRES_PASSWORD           openssl rand -hex 24
#   CONTEXT_HUB_ENCRYPTION_KEY  openssl rand -base64 32 (à conserver À PART des sauvegardes)
```

Pour la première mise en route, décommenter `CONTEXT_HUB_ACME_CA` (staging Let's Encrypt) : le
navigateur affichera un certificat non reconnu, mais une erreur de configuration DNS ne consommera
pas le quota de production. Une fois le certificat de staging obtenu, recommenter la ligne, puis
supprimer le volume `caddy_data` et relancer.

```sh
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f proxy   # obtention du certificat
```

Le serveur applique les migrations au démarrage. Sur une base vide, aucun compte n'existe : chaque
membre de l'org crée le sien en se connectant avec GitHub. Pour reprendre une base existante (dump
d'un poste) et rattacher un compte à son login GitHub, voir `CONTEXT_HUB_GITHUB_LINKS`.

## 5. Vérifications de recette

- `https://mnemosyne.allovoisins.com` depuis un poste sur le VPN : certificat valide, écran de
  connexion, puis connexion GitHub.
- Hors VPN : le nom ne résout pas, ou ne répond pas.
- Page **Connexion MCP** : créer un jeton d'agent, l'exporter dans `CONTEXT_HUB_TOKEN`, puis dans
  Claude Code (URL MCP affichée par la page, `https://…/mcp`) : `search_contexts` répond.
- Une deuxième instance du serveur sur la même base s'arrête aussitôt :

  ```sh
  docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps server
  # → « Une autre instance du serveur Context Hub tient déjà cette base »
  ```

- `curl -sk -o /dev/null -w '%{http_code}\n' -H 'Host: autre.example' https://<IP>/api/workspace`
  → `403` (Host non autorisé).

## 6. Exploitation

| Action                   | Commande (depuis `/opt/context-hub`)                                                                                                |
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

| Élément                           | Où                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Dumps quotidiens (14)             | `/var/backups/context-hub/daily/`, chaque nuit vers 3 h 15 (`pg_dump`, format custom) |
| Dumps hebdomadaires (8)           | `/var/backups/context-hub/weekly/`, le dimanche                                       |
| Copie hors du VPS                 | `CONTEXT_HUB_BACKUP_POST_HOOK` (destination à choisir avec l'IT, chiffrée)            |
| Clé `ENCRYPTION_KEY`, `.env.prod` | **À part** des dumps (gestionnaire de secrets) : un dump seul ne la contient pas      |
| Vérification                      | Chaque dimanche sur le VPS (dernier dump) et en CI (`.github/workflows/backup.yml`)   |

Les scripts (`deploy/backup/`) visent l'instance donnée par `CONTEXT_HUB_COMPOSE_ARGS`
(`-f docker-compose.prod.yml --env-file .env.prod` en production, vide pour le compose local).

**Installer les timers** (une fois) :

```sh
sudo install -d -m 0700 /var/backups/context-hub
sudo cp deploy/backup/context-hub-*.service deploy/backup/context-hub-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now context-hub-backup.timer context-hub-restore-check.timer
sudo systemctl start context-hub-backup.service   # première sauvegarde, tout de suite
systemctl list-timers 'context-hub-*'             # prochaines exécutions
journalctl -u context-hub-backup -u context-hub-restore-check   # résultats
```

**Copie hors du VPS** : un script à vous, appelé avec le chemin du dump, qui le chiffre et l'envoie
(ex. `restic backup`, `rclone copy` vers un remote `crypt`). Le déclarer dans
`/etc/context-hub/backup.env` (droits 0600) :

```sh
CONTEXT_HUB_BACKUP_POST_HOOK=/usr/local/bin/context-hub-offsite
```

Son échec fait échouer la sauvegarde (visible dans `systemctl --failed`) ; le dump local reste.

**Vérifier un dump** sans toucher à l'instance (Postgres jetable, migrations, comptes par table) :

```sh
deploy/backup/restore-check.sh /var/backups/context-hub              # le plus récent
deploy/backup/restore-check.sh /var/backups/context-hub/weekly/context-hub-….dump
```

**Restaurer** (remplace la base ; une sauvegarde de la base actuelle est faite avant) :

```sh
export CONTEXT_HUB_COMPOSE_ARGS="-f docker-compose.prod.yml --env-file .env.prod"
export CONTEXT_HUB_BACKUP_DIR=/var/backups/context-hub
deploy/backup/restore.sh --yes /var/backups/context-hub/daily/context-hub-….dump
```

Le serveur est arrêté pendant l'opération puis relancé (migrations au démarrage). Avec un autre
`.env.prod` (VPS reconstruit), reprendre **la même** `CONTEXT_HUB_ENCRYPTION_KEY` : sinon les
refresh tokens GitHub stockés sont illisibles, et chacun doit se reconnecter.

**Sur un poste** (compose local) : `CONTEXT_HUB_BACKUP_DIR=~/context-hub-backups
deploy/backup/backup.sh` ; la vérification demande l'image locale
(`CONTEXT_HUB_SERVER_IMAGE=context-hub-server:local`).

## 8. Ce que le déploiement garantit

- **HTTPS seulement** : le serveur refuse de démarrer si `CONTEXT_HUB_WEB_ORIGIN` n'est pas en
  `https://` hors de la machine locale. HSTS sur le frontal.
- **`Host` validé sur `/api` et `/mcp`** : seul le nom du déploiement est accepté (DNS rebinding,
  requêtes adressées à un autre nom). La sonde de santé `/api/health` reste ouverte.
- **Origines** : CORS et `/mcp` n'acceptent que l'origine du front ; plus les noms loopback en local
  seulement.
- **Content-Security-Policy** stricte (`script-src 'self'`, aucun script ni style inline, aucune
  ressource tierce, pas d'iframe).
- **Exposition minimale** : frontal publié sur l'adresse côté VPN seulement ; serveur et base sur
  des réseaux internes ; conteneurs en lecture seule, sans capacités (sauf l'écoute sur 80/443 pour
  le frontal), `no-new-privileges`.
- **Connexion de dev** impossible : refusée hors front en http loopback.
