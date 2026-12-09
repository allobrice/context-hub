# shellcheck shell=bash
# Fonctions communes des scripts de sauvegarde (sourcé, pas exécuté).
#
# CONTEXT_HUB_COMPOSE_ARGS : arguments de `docker compose` qui désignent l'instance, ex. en
# production : "-f docker-compose.prod.yml --env-file .env.prod". Vide : le compose local.

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() {
	log "ERREUR : $*"
	exit 1
}

# `docker compose` de l'instance visée (mot à mot : pas de guillemets autour des arguments).
compose() {
	# shellcheck disable=SC2086
	docker compose ${CONTEXT_HUB_COMPOSE_ARGS:-} "$@"
}

# Commande dans le conteneur `db`, avec l'utilisateur et la base de son environnement.
in_db() {
	compose exec -T db sh -c "$1"
}

# Comptes exacts de chaque table du schéma public : « table nombre », triés. Sert à comparer une
# base et sa restauration.
COUNTS_SQL=$(
	cat <<'SQL'
SELECT table_name,
  (xpath('/row/c/text()', query_to_xml(
    format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name
SQL
)
export COUNTS_SQL
