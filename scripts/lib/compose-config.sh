#!/usr/bin/env bash

stage1_compose() {
  if [[ -n "${STAGE1_COMPOSE_ENV_FILE:-}" ]]; then
    docker compose --env-file "$STAGE1_COMPOSE_ENV_FILE" "$@"
  else
    docker compose "$@"
  fi
}

compose_resolved_value() {
  local service="$1" key="$2"
  command -v python3 >/dev/null 2>&1 || {
    echo "Compose configuration reader unavailable: python3" >&2
    return 1
  }
  stage1_compose config --format json | python3 -c '
import json
import sys

service, key = sys.argv[1:]
try:
    value = json.load(sys.stdin)["services"][service]["environment"][key]
except (KeyError, TypeError, json.JSONDecodeError) as error:
    raise SystemExit(f"missing resolved Compose value {service}.{key}: {error}")
if value is None or str(value) == "":
    raise SystemExit(f"empty resolved Compose value {service}.{key}")
print(value)
' "$service" "$key"
}

compose_resolved_project_name() {
  stage1_compose config --format json | python3 -c '
import json
import sys

try:
    value = json.load(sys.stdin)["name"]
except (KeyError, TypeError, json.JSONDecodeError) as error:
    raise SystemExit(f"missing resolved Compose project name: {error}")
if not value:
    raise SystemExit("empty resolved Compose project name")
print(value)
'
}
