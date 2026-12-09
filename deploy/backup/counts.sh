#!/usr/bin/env bash
# Comptes exacts par table de la base de l'instance (« table nombre » par ligne). À comparer avec
# ceux d'une restauration (restore-check.sh).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

# Le SQL passe par l'entrée standard : il contient des apostrophes.
printf '%s\n' "$COUNTS_SQL" | compose exec -T db sh -c 'psql --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" -At -F " "'
