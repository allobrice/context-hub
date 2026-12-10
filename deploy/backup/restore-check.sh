#!/usr/bin/env bash
# Vérifie qu'un dump se restaure : Postgres jetable (conteneur à part, rien ne touche à l'instance),
# restauration, migrations du serveur, puis comptes par table. Chronométré : c'est l'essentiel du
# temps d'une vraie restauration (objectif < 1 h).
#
#   deploy/backup/restore-check.sh /var/backups/mnemo/daily/mnemo-….dump [comptes.txt]
#   deploy/backup/restore-check.sh /var/backups/mnemo   # le dump quotidien le plus récent
#
# Avec un fichier de comptes attendus (« table nombre » par ligne, ex. sortie de counts.sh au moment
# du dump), échoue si un compte diffère.
#
# Variables :
#   MNEMO_SERVER_IMAGE  image du serveur qui applique les migrations
#                             (défaut mnemo-server:prod ; en local : mnemo-server:local)
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

dump=${1:?usage : restore-check.sh <dump> [comptes-attendus]}
expected=${2:-}
if [ -d "$dump" ]; then
	latest=$(find "$dump/daily" -maxdepth 1 -name 'mnemo-*.dump' -printf '%f\n' | sort -r | head -n 1)
	[ -n "$latest" ] || die "aucun dump dans $dump/daily"
	dump="$dump/daily/$latest"
fi
[ -r "$dump" ] || die "dump introuvable : $dump"
server_image=${MNEMO_SERVER_IMAGE:-mnemo-server:prod}

id=$$
network="mnemo-restore-check-$id"
db="mnemo-restore-check-db-$id"
cleanup() {
	docker rm -f "$db" >/dev/null 2>&1 || true
	docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT

started=$(date +%s)
docker network create "$network" >/dev/null
docker run -d --name "$db" --network "$network" \
	-e POSTGRES_USER=mnemo -e POSTGRES_PASSWORD=restore-check -e POSTGRES_DB=mnemo \
	-e POSTGRES_INITDB_ARGS='--locale-provider=builtin --builtin-locale=C.UTF-8' \
	postgres:18 >/dev/null
for _ in $(seq 60); do
	docker exec "$db" pg_isready -U mnemo -d mnemo >/dev/null 2>&1 && break
	sleep 1
done
docker exec "$db" pg_isready -U mnemo -d mnemo >/dev/null || die "Postgres jetable injoignable"
# pg_isready répond pendant l'init (socket local) : attendre le vrai démarrage.
for _ in $(seq 30); do
	docker exec "$db" psql -U mnemo -d mnemo -h 127.0.0.1 -c 'SELECT 1' >/dev/null 2>&1 && break
	sleep 1
done

log "restauration de $dump"
docker exec -i "$db" pg_restore --username=mnemo --dbname=mnemo --no-owner \
	--no-privileges --exit-on-error <"$dump"

log "migrations ($server_image)"
docker run --rm --network "$network" \
	-e DATABASE_URL="postgres://mnemo:restore-check@$db:5432/mnemo" \
	"$server_image" node --import tsx src/infrastructure/db/cli/migrate.ts >&2

counts=$(docker exec -i "$db" psql -U mnemo -d mnemo -At -F ' ' -c "$COUNTS_SQL")
printf '%s\n' "$counts"
log "restauration vérifiée en $(($(date +%s) - started)) s"

if [ -n "$expected" ]; then
	if ! diff <(sort "$expected") <(printf '%s\n' "$counts" | sort) >&2; then
		die "comptes différents de $expected"
	fi
	log "comptes identiques à $expected"
fi
