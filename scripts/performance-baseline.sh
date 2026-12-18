#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

timed() {
  local label="$1" url="$2" body_file status bytes elapsed
  body_file="$(mktemp "${TMPDIR:-/tmp}/smart-capex-baseline.XXXXXX")"
  read -r status bytes elapsed < <(
    curl -sS -o "$body_file" -w '%{http_code} %{size_download} %{time_total}\n' "$url"
  )
  if [[ ! "$status" =~ ^2[0-9][0-9]$ ]] || [[ ! "$bytes" =~ ^[0-9]+$ ]] || ((bytes == 0)); then
    rm -f "$body_file"
    echo "required baseline request failed: $label (HTTP $status, $bytes bytes)" >&2
    exit 1
  fi
  rm -f "$body_file"
  printf '%-32s %s s (HTTP %s, %s bytes)\n' "$label" "$elapsed" "$status" "$bytes"
}

platform="$(uname -s)"
architecture="$(uname -m 2>/dev/null)"
case "$platform" in
  Darwin)
    os="$(sw_vers -productName) $(sw_vers -productVersion)"
    machine="$(system_profiler SPHardwareDataType | awk -F: '/Model Name|Model Identifier|Processor Name|Memory/{gsub(/^ +/,"",$2); printf "%s=%s; ",$1,$2}')"
    browser="$(/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --version 2>/dev/null || printf 'N/A')"
    size_command=(stat -f %z)
    ;;
  Linux)
    if [[ -r /etc/os-release ]]; then
      os="$(. /etc/os-release; printf '%s' "${PRETTY_NAME:-Linux}")"
    else
      os="Linux"
    fi
    machine="$(awk -F: '/model name/{gsub(/^ +/,"",$2); print $2; exit}' /proc/cpuinfo 2>/dev/null)"
    browser="$(chromium --version 2>/dev/null || google-chrome --version 2>/dev/null || printf 'N/A')"
    size_command=(stat -c %s)
    ;;
  *)
    echo "unsupported performance-baseline platform: $platform" >&2
    exit 1
    ;;
esac

[[ -n "$architecture" ]] || architecture="N/A"
[[ -n "$machine" ]] || machine="N/A"
[[ -d apps/web/dist ]] || { echo "required frontend production build is missing" >&2; exit 1; }
frontend_bytes=0
while IFS= read -r -d '' artifact; do
  artifact_bytes="$("${size_command[@]}" "$artifact")"
  [[ "$artifact_bytes" =~ ^[0-9]+$ ]] || { echo "invalid build artifact size: $artifact" >&2; exit 1; }
  frontend_bytes=$((frontend_bytes + artifact_bytes))
done < <(find apps/web/dist -type f -print0)
((frontend_bytes > 0)) || { echo "required frontend production build is empty" >&2; exit 1; }

echo "Platform: $platform"
echo "OS: $os"
echo "Architecture: $architecture"
echo "Machine: $machine"
echo "Browser: $browser"
echo "Node: $(node --version)"
echo "Python: $(uv run --project apps/api python --version)"
echo "Docker: $(docker version --format '{{.Server.Version}}')"
echo "Compose: $(docker compose version --short)"
echo "Frontend production bytes: $frontend_bytes"
timed "frontend cold local load" http://localhost:43173/
timed "API health" http://localhost:8000/health/live
docker compose exec -T redis redis-cli FLUSHDB >/dev/null
timed "catalog Redis miss" http://localhost:8000/api/v1/catalog
timed "catalog Redis hit" http://localhost:8000/api/v1/catalog
timed "PostGIS spatial query" http://localhost:8000/api/v1/spatial-smoke
timed "Martin vector tile" http://localhost:3000/stage1-synthetic/10/540/399
timed "TiTiler raster tile" 'http://localhost:8001/cog/tiles/WebMercatorQuad/10/540/399.png?artifact=stage1-quadrants-cog-v1'

# Phase 2 evidence is intentionally published after the clean Stage 1/2/3
# bootstrap gate. Keep these checks opt-in so a fresh-volume Stage 1 baseline
# does not require data that its caller has not prepared yet. Stage 4 invokes
# this script again with INCLUDE_STAGE4_EVIDENCE=1 after publication.
if [[ "${INCLUDE_STAGE4_EVIDENCE:-0}" == "1" ]]; then
  timed "Phase 2 INS values" http://localhost:8000/api/v1/evidence/ins/indicators/population_total/values
  timed "Phase 2 admin MVT" http://localhost:43173/tiles/vector/stage2-governorates/6/33/25
  timed "Phase 2 POP tile miss/hit" 'http://localhost:43173/tiles/raster/cog/tiles/WebMercatorQuad/9/270/199.png?artifact=stage4-ghsl-pop-2025-v1'
  timed "Phase 2 POP tile warm hit" 'http://localhost:43173/tiles/raster/cog/tiles/WebMercatorQuad/9/270/199.png?artifact=stage4-ghsl-pop-2025-v1'
fi
echo "Idle container memory:"
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | sort
