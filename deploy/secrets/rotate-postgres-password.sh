#!/usr/bin/env bash
# Change le mot de passe Postgres de l'instance, sans perte de service notable :
#   1. nouveau mot de passe tiré au hasard ;
#   2. ALTER ROLE (envoyé par l'entrée standard : jamais dans la ligne de commande ni l'historique) ;
#   3. fichier `postgres_password` réécrit EN PLACE (même inode : le montage d'un fichier unique dans
#      le conteneur `db` voit le nouveau contenu ; droits et propriétaire conservés) ;
#   4. redémarrage du serveur, qui se reconnecte avec le nouveau mot de passe.
# Les connexions déjà ouvertes restent valides jusqu'au redémarrage (Postgres ne vérifie le mot de
# passe qu'à la connexion).
#
#   sudo env CONTEXT_HUB_SECRETS_DIR=/etc/context-hub/secrets \
#     CONTEXT_HUB_COMPOSE_ARGS="-f docker-compose.prod.yml --env-file .env.prod" \
#     deploy/secrets/rotate-postgres-password.sh
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../backup/lib.sh
. "$here/../backup/lib.sh"

dir=${CONTEXT_HUB_SECRETS_DIR:?CONTEXT_HUB_SECRETS_DIR requis (dossier des secrets)}
file="$dir/postgres_password"
[ -f "$file" ] || die "introuvable : $file"
[ -w "$file" ] || die "$file non modifiable (lancer avec sudo)"

umask 077
next=$(openssl rand -hex 24)
pending=$(mktemp "$dir/.postgres_password.pending.XXXXXX")
printf '%s\n' "$next" >"$pending"

log "ALTER ROLE"
printf "ALTER ROLE CURRENT_USER PASSWORD '%s';\n" "$next" |
	in_db 'psql -v ON_ERROR_STOP=1 --quiet --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' >/dev/null ||
	{
		rm -f "$pending"
		die "ALTER ROLE refusé : rien n'a changé"
	}

# Réécriture en place : la redirection tronque et réécrit le même fichier (inode, droits conservés).
if ! cat "$pending" >"$file"; then
	die "mot de passe changé dans Postgres mais $file non réécrit : le nouveau est dans $pending"
fi
rm -f "$pending"
log "fichier $file mis à jour"

log "redémarrage du serveur"
compose restart server >/dev/null
compose up -d --wait --no-deps server >/dev/null
log "serveur reconnecté avec le nouveau mot de passe"
