#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fixture_dir=$(mktemp -d "$repo_root/.edge-test.XXXXXX")
network_name="smart-capex-edge-test-$$"
backend_name="smart-capex-edge-backend-$$"
edge_name="smart-capex-edge-$$"

cleanup() {
  docker rm -f "$edge_name" "$backend_name" >/dev/null 2>&1 || true
  docker network rm "$network_name" >/dev/null 2>&1 || true
  rm -rf "$fixture_dir"
}
trap cleanup EXIT INT TERM

mkdir -p "$fixture_dir/html/assets" \
  "$fixture_dir/admin/stage2-governorates/6/33" \
  "$fixture_dir/backend"
printf '%s\n' '<!doctype html><title>edge test</title>' > "$fixture_dir/html/index.html"
printf '%s\n' 'window.__SMART_CAPEX_CONFIG__ = {};' > "$fixture_dir/html/config.js"
printf '%s\n' 'fingerprinted asset' > "$fixture_dir/html/assets/app.abc123.js"
printf '%s' 'valid-mvt' > "$fixture_dir/admin/stage2-governorates/6/33/24.pbf"
: > "$fixture_dir/admin/stage2-governorates/6/33/25.pbf.empty"

sed -e 's/${ARCGIS_ACCESS_TOKEN}//g' -e 's/${BASEMAP_CSP_ORIGIN}//g' "$repo_root/apps/web/nginx.conf.template" \
  > "$fixture_dir/default.conf"

cat > "$fixture_dir/backend/default.conf" <<'EOF'
server {
  listen 3000;
  listen 8001;
  location ~ ^/(operational-sites-v1|operational-site-aggregates-v1)/ {
    default_type application/x-protobuf;
    add_header Cache-Control "public, max-age=31536000" always;
    return 200 'operational-mvt';
  }
  location ~ ^/raster-fixture/ {
    default_type image/png;
    add_header Cache-Control "public, max-age=31536000" always;
    return 200 'raster-fixture';
  }
  location / { return 404; }
}
EOF

docker network create "$network_name" >/dev/null
docker run -d --name "$backend_name" --network "$network_name" \
  --network-alias martin \
  --network-alias raster \
  -v "$fixture_dir/backend/default.conf:/etc/nginx/conf.d/default.conf:ro" \
  nginx:1.29.4-alpine >/dev/null
docker run -d --name "$edge_name" --network "$network_name" \
  -p 127.0.0.1::4173 \
  -v "$fixture_dir/default.conf:/etc/nginx/conf.d/default.conf:ro" \
  -v "$repo_root/apps/web/nginx-cache.conf:/etc/nginx/conf.d/cache.conf:ro" \
  -v "$fixture_dir/html:/usr/share/nginx/html:ro" \
  -v "$fixture_dir/admin:/var/cache/smart-capex-prepared/admin-mvt:ro" \
  nginx:1.29.4-alpine >/dev/null

if ! edge_port=$(docker port "$edge_name" 4173/tcp 2>/dev/null | awk -F: 'NR == 1 { print $NF }'); then
  docker logs "$edge_name" >&2 || true
  exit 1
fi
if [ -z "$edge_port" ]; then
  docker logs "$edge_name" >&2 || true
  exit 1
fi
base_url="http://127.0.0.1:$edge_port"

attempt=0
until curl -fsS "$base_url/" >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "edge test server did not become ready" >&2
    exit 1
  fi
  sleep 0.2
done

header_value() {
  curl -sSI "$1" | awk -F': ' -v key="$2" '
    tolower($1) == tolower(key) { sub("\\r$", "", $2); print $2; exit }
  '
}

test "$(header_value "$base_url/" Cache-Control)" = "no-store, no-cache, must-revalidate"
test -n "$(header_value "$base_url/" Content-Security-Policy)"
test -n "$(header_value "$base_url/assets/app.abc123.js" Content-Security-Policy)"
test -z "$(header_value "$base_url/assets/missing.js" Cache-Control)"
test "$(header_value "$base_url/tiles/vector/stage2-governorates/6/33/24" Cache-Control)" = "no-cache"
test "$(header_value "$base_url/tiles/vector/stage2-governorates/6/33/24?rev=a" Cache-Control)" = "public, max-age=31536000, immutable"
test "$(header_value "$base_url/config.js" Cache-Control)" = "no-store, no-cache, must-revalidate"
test "$(header_value "$base_url/config.js" X-Content-Type-Options)" = "nosniff"
test "$(header_value "$base_url/assets/app.abc123.js" Cache-Control)" = "public, max-age=31536000, immutable"

satellite_status=$(curl -sS -o "$fixture_dir/satellite.out" -w '%{http_code}' \
  "$base_url/tiles/satellite/6/24/33")
test "$satellite_status" = "503"
grep -Fq 'BLOCKED_EXTERNAL — ARCGIS_ACCESS_TOKEN missing' "$fixture_dir/satellite.out"
test "$(header_value "$base_url/tiles/satellite/6/24/33" Cache-Control)" = "private, no-store"

data_status=$(curl -sS -o "$fixture_dir/data.out" -w '%{http_code}' \
  "$base_url/tiles/vector/stage2-governorates/6/33/24")
test "$data_status" = "200"
test "$(cat "$fixture_dir/data.out")" = "valid-mvt"

empty_status=$(curl -sS -o "$fixture_dir/empty.out" -w '%{http_code}' \
  "$base_url/tiles/vector/stage2-governorates/6/33/25")
test "$empty_status" = "204"
test ! -s "$fixture_dir/empty.out"

unknown_status=$(curl -sS -o "$fixture_dir/unknown.out" -w '%{http_code}' \
  "$base_url/tiles/vector/unknown-source/6/33/26")
test "$unknown_status" = "404"

operational_url="$base_url/tiles/vector/operational-sites-v1/8/135/99?rev=cache-a"
operational_first=$(curl -sS -D "$fixture_dir/operational-first.headers" -o "$fixture_dir/operational-first.out" -w '%{http_code}' "$operational_url")
operational_second=$(curl -sS -D "$fixture_dir/operational-second.headers" -o "$fixture_dir/operational-second.out" -w '%{http_code}' "$operational_url")
test "$operational_first" = "200"
test "$operational_second" = "200"
grep -Eiq '^X-Cache: (MISS|EXPIRED|UPDATING|STALE)' "$fixture_dir/operational-first.headers"
grep -Eiq '^X-Cache: HIT' "$fixture_dir/operational-second.headers"
test "$(cat "$fixture_dir/operational-second.out")" = "operational-mvt"

raster_url="$base_url/tiles/raster/raster-fixture/1/0/0.png?artifact=edge-a"
raster_first=$(curl -sS -D "$fixture_dir/raster-first.headers" -o "$fixture_dir/raster-first.out" -w '%{http_code}' "$raster_url")
raster_second=$(curl -sS -D "$fixture_dir/raster-second.headers" -o "$fixture_dir/raster-second.out" -w '%{http_code}' "$raster_url")
test "$raster_first" = "200"
test "$raster_second" = "200"
grep -Eiq '^X-Cache: (MISS|EXPIRED|UPDATING|STALE)' "$fixture_dir/raster-first.headers"
grep -Eiq '^X-Cache: HIT' "$fixture_dir/raster-second.headers"
test "$(cat "$fixture_dir/raster-second.out")" = "raster-fixture"

echo "edge delivery: PASS"
