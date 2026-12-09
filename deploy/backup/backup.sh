#!/usr/bin/env bash
# Sauvegarde de la base Context Hub : dump Postgres (format custom, compressé), vérifié, rangé, puis
# rotation. Quotidien : 14 conservés ; hebdomadaire (le dimanche, ou s'il n'y en a pas depuis 7
# jours) : 8 conservés. Lancé chaque nuit par deploy/backup/context-hub-backup.timer.
#
#   CONTEXT_HUB_BACKUP_DIR=/var/backups/context-hub deploy/backup/backup.sh
#
# Variables :
#   CONTEXT_HUB_BACKUP_DIR        dossier des sauvegardes (obligatoire)
#   CONTEXT_HUB_COMPOSE_ARGS      instance visée (voir lib.sh)
#   CONTEXT_HUB_BACKUP_DAILY      sauvegardes quotidiennes gardées (défaut 14)
#   CONTEXT_HUB_BACKUP_WEEKLY     sauvegardes hebdomadaires gardées (défaut 8)
#   CONTEXT_HUB_BACKUP_POST_HOOK  commande appelée avec le chemin du dump (copie chiffrée hors du
#                                 VPS : voir docs/deploiement.md) ; son échec fait échouer le script
#
# Le dump ne contient pas la clé CONTEXT_HUB_ENCRYPTION_KEY (elle vit dans .env.prod) : sauvegardez
# la clé À PART, jamais avec les dumps.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

dir=${CONTEXT_HUB_BACKUP_DIR:?CONTEXT_HUB_BACKUP_DIR requis (dossier des sauvegardes)}
keep_daily=${CONTEXT_HUB_BACKUP_DAILY:-14}
keep_weekly=${CONTEXT_HUB_BACKUP_WEEKLY:-8}

umask 077
mkdir -p "$dir/daily" "$dir/weekly"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="context-hub-$stamp.dump"
tmp="$dir/.partial-$name"
trap 'rm -f "$tmp"' EXIT

started=$(date +%s)
log "dump vers $dir/daily/$name"
in_db 'pg_dump --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --format=custom --compress=9 --no-owner --no-privileges' >"$tmp"

# Un dump tronqué (disque plein, conteneur arrêté) n'a pas de table des matières lisible.
in_db 'pg_restore --list' <"$tmp" >/dev/null || die "dump illisible, non conservé"
[ -s "$tmp" ] || die "dump vide, non conservé"

mv "$tmp" "$dir/daily/$name"
trap - EXIT
log "dump OK : $(du -h "$dir/daily/$name" | cut -f1), $(($(date +%s) - started)) s"

# Hebdomadaire : le dimanche, ou si la dernière a plus de 7 jours (serveur éteint le dimanche).
latest_weekly=$(find "$dir/weekly" -maxdepth 1 -name 'context-hub-*.dump' -mtime -7 -print -quit)
if [ "$(date -u +%u)" = 7 ] || [ -z "$latest_weekly" ]; then
	cp -p "$dir/daily/$name" "$dir/weekly/$name"
	log "copie hebdomadaire : weekly/$name"
fi

# Rotation : les plus récents d'abord (le nom porte la date UTC, l'ordre lexical est chronologique).
prune() {
	local folder=$1 keep=$2
	find "$folder" -maxdepth 1 -name 'context-hub-*.dump' -printf '%f\n' | sort -r |
		tail -n +"$((keep + 1))" | while read -r old; do
		rm -f "$folder/$old"
		log "rotation : $(basename "$folder")/$old supprimé"
	done
}
prune "$dir/daily" "$keep_daily"
prune "$dir/weekly" "$keep_weekly"

if [ -n "${CONTEXT_HUB_BACKUP_POST_HOOK:-}" ]; then
	log "copie hors site : $CONTEXT_HUB_BACKUP_POST_HOOK"
	# shellcheck disable=SC2086
	$CONTEXT_HUB_BACKUP_POST_HOOK "$dir/daily/$name"
fi

echo "$dir/daily/$name"
