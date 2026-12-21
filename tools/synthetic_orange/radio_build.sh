#!/usr/bin/env bash
# Build the V3 Radio assessment and recommendations for the active revision in the local Compose stack.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
project="${COMPOSE_PROJECT:-smart-capex-stage1}"
container="$project-postgres-1"
password="$(grep -E '^POSTGRES_PASSWORD=' "$repo/.env" | cut -d= -f2-)"
user="$(grep -E '^POSTGRES_USER=' "$repo/.env" | cut -d= -f2- || true)"; user="${user:-smart_capex}"
db="$(grep -E '^POSTGRES_DB=' "$repo/.env" | cut -d= -f2- || true)"; db="${db:-smart_capex}"
host="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$container" | awk '{print $1}')"
cd "$repo/apps/api"
DATABASE_URL="postgresql://$user:$password@$host:5432/$db" "${PYTHON:-$HOME/.venvs/synth/bin/python}" -m smart_capex_api.radio_build "$@"
