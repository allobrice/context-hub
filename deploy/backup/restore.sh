#!/usr/bin/env bash
# Restaure un dump à la place de la base de l'instance. DESTRUCTIF : la base actuelle est
# remplacée. Le serveur est arrêté pendant l'opération, puis relancé (il applique les migrations au
# démarrage). Une sauvegarde de la base actuelle est faite d'abord, sauf --no-backup.
#
#   deploy/backup/restore.sh --yes /var/backups/context-hub/daily/context-hub-….dump
#
# Variables : CONTEXT_HUB_COMPOSE_ARGS (instance), CONTEXT_HUB_BACKUP_DIR (sauvegarde préalable).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

confirmed=false
safety_backup=true
dump=
for arg in "$@"; do
	case $arg in
	--yes) confirmed=true ;;
	--no-backup) safety_backup=false ;;
	-*) die "option inconnue : $arg" ;;
	*) dump=$arg ;;
	esac
done
[ -n "$dump" ] || die "usage : restore.sh --yes [--no-backup] <dump>"
[ -r "$dump" ] || die "dump introuvable : $dump"
$confirmed || die "restauration destructive : relancer avec --yes pour confirmer"

in_db 'pg_restore --list' <"$dump" >/dev/null || die "dump illisible : $dump"

if $safety_backup; then
	log "sauvegarde de la base actuelle avant restauration"
	"$here/backup.sh" >/dev/null
fi

started=$(date +%s)
server_running=$(compose ps --status running --quiet server)
if [ -n "$server_running" ]; then
	log "arrêt du serveur"
	compose stop server
fi

log "remplacement de la base"
in_db 'dropdb --username="$POSTGRES_USER" --force --if-exists "$POSTGRES_DB" &&
	createdb --username="$POSTGRES_USER" --owner="$POSTGRES_USER" "$POSTGRES_DB"'
in_db 'pg_restore --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-owner --no-privileges --exit-on-error' <"$dump"

if [ -n "$server_running" ]; then
	log "redémarrage du serveur (migrations au démarrage)"
	compose start server
fi
log "restauration terminée en $(($(date +%s) - started)) s ; comptes :"
"$here/counts.sh"
