#!/usr/bin/env bash
set -euo pipefail

bundle_root="$(mktemp -d /tmp/smart-capex-support.XXXXXX)"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
archive="/tmp/smart-capex-support-${stamp}.tar.gz"
trap 'rm -rf -- "$bundle_root"' EXIT

git rev-parse HEAD > "$bundle_root/git-head.txt"
git status --short --branch > "$bundle_root/git-status.txt"
docker compose ps --format json > "$bundle_root/compose-services.json"
curl -fsS http://127.0.0.1:43173/api/v1/diagnostics/runtime > "$bundle_root/runtime-diagnostics.json" || true
docker compose logs --no-color --tail=500 api raster web martin otel-collector prometheus loki tempo grafana 2>&1 \
  | sed -E 's/(token|password|secret|authorization)([=: ]+)[^ ,"}]+/\1\2[REDACTED]/Ig' \
  > "$bundle_root/recent-logs.txt"
find data/stage4/phase2/manifests data/stage4/phase2/provenance -maxdepth 1 -type f -name '*.json' -print0 \
  | sort -z | xargs -0 sha256sum > "$bundle_root/data-manifest-checksums.txt"
docker system df -v > "$bundle_root/docker-storage.txt"

tar -C "$bundle_root" -czf "$archive" .
printf '%s\n' "$archive"
