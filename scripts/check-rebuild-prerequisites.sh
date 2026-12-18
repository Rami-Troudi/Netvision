#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
error=0
require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "rebuild prerequisites: missing $1" >&2
    error=1
  fi
}
for command in docker curl jq sha256sum python3 node pnpm; do
  require_command "$command"
done
if command -v node >/dev/null 2>&1 && [[ "$(node -p 'process.versions.node.split(".")[0]')" != "22" ]]; then
  echo "rebuild prerequisites: Node 22 is required" >&2
  error=1
fi
if command -v pnpm >/dev/null 2>&1 && [[ "$(pnpm --version)" != "11.17.0" ]]; then
  echo "rebuild prerequisites: pnpm 11.17.0 is required" >&2
  error=1
fi
if command -v docker >/dev/null 2>&1; then
  docker info >/dev/null 2>&1 || { echo "rebuild prerequisites: Docker daemon is unavailable" >&2; error=1; }
  docker compose -f compose.yaml -f compose.stage7.yaml config --quiet || error=1
fi
if [[ ! -f apps/api/uv.lock || ! -f apps/raster/uv.lock || ! -f pnpm-lock.yaml ]]; then
  echo "rebuild prerequisites: a tracked lockfile is missing" >&2
  error=1
fi
if [[ -n "${SMART_CAPEX_ORANGE_DATA_DIR:-}" && ! -d "$SMART_CAPEX_ORANGE_DATA_DIR" ]]; then
  echo "rebuild prerequisites: SMART_CAPEX_ORANGE_DATA_DIR is not a directory" >&2
  error=1
fi
if (( error )); then
  exit 1
fi
echo "rebuild prerequisites: PASS (host tools; Python data processing runs in the pinned runner image)"
if command -v uv >/dev/null 2>&1; then
  echo "rebuild prerequisites: host uv $(uv --version | awk '{print $2}') is informational; container uv is pinned by the Dockerfiles"
fi
