#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
archive="${STAGE2_SOURCE_ARCHIVE:-}"
expected="0716809d4b18161c226978b53c39445ae506448e26073b2dcd67d4ba10cdf83e"
output="$repo_root/data/stage2/provisional"

for command in unzip pnpm mktemp jq awk; do
  command -v "$command" >/dev/null 2>&1 || { echo "required command unavailable: $command" >&2; exit 1; }
done
if [[ -z "$archive" ]]; then
  echo "STAGE2_SOURCE_ARCHIVE is required; set it to the supplied tun_admin_boundaries.geojson.zip path" >&2
  exit 1
fi
test -f "$archive" || { echo "Stage 2 source archive missing: $archive" >&2; exit 1; }
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$archive" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$archive" | awk '{print $1}')"
else
  echo "required command unavailable: sha256sum or shasum" >&2
  exit 1
fi
test "$actual" = "$expected" || { echo "Stage 2 source checksum mismatch: $actual" >&2; exit 1; }

work="$(mktemp -d "${TMPDIR:-/tmp}/smart-capex-stage2.XXXXXX")"
cleanup() { rm -rf "$work"; }
trap cleanup EXIT
unzip -q "$archive" tun_admin2.geojson tun_admin3.geojson tun_admin4.geojson -d "$work"
mkdir -p "$output"

pnpm dlx mapshaper@0.6.113 "$work/tun_admin2.geojson" -clean -simplify 20% keep-shapes \
  -o format=geojson precision=0.000001 "$output/governorates.geojson"
pnpm dlx mapshaper@0.6.113 "$work/tun_admin3.geojson" -clean -simplify 15% keep-shapes \
  -o format=geojson precision=0.000001 "$output/delegations.geojson"
pnpm dlx mapshaper@0.6.113 "$work/tun_admin4.geojson" -clean -simplify 10% keep-shapes \
  -o format=geojson precision=0.000001 "$output/imadas.geojson"

test "$(jq '.features | length' "$output/governorates.geojson")" = "24"
test "$(jq '.features | length' "$output/delegations.geojson")" = "264"
test "$(jq '.features | length' "$output/imadas.geojson")" = "2084"
echo "Stage 2 provisional data prepared from verified source archive"
