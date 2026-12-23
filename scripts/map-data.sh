#!/usr/bin/env bash
# The public map data: boundaries, census, roads, population, land use, relief.
#
#   scripts/map-data.sh install [folder]   download it (or take it from a folder) and load it
#   scripts/map-data.sh pack <folder>      make the files of a release from this installation
#
# Install it once, on a NetVision that runs and has no map data yet. It holds no
# radio data. Sources and licences: data/MAP-DATA.md.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

RELEASE="${MAP_DATA_URL:-https://github.com/Rami-Troudi/Netvision/releases/download/map-data-v1}"
OBJECTS="${STAGE7_BUNDLE_ROOT:-.}/objects"
BUCKET="${S3_BUCKET:-smart-capex-stage1}"
TABLES_FILE=netvision-map-tables.sql.gz
RASTERS_FILE=netvision-map-rasters.tar
TABLES=(
  catalog.dataset catalog.dataset_version catalog.artifact
  stage2.admin_unit stage2.admin_unit_history stage2.admin_national_boundary
  stage4.ins_indicator stage4.ins_value stage4.ins_admin_crosswalk
  stage4.stage7_metric_public
  stage4.population_dot stage4.population_dot_publication
  stage4.population_h3 stage4.population_h3_publication
  stage4.osm_road stage4.osm_road_regional stage4.osm_road_major stage4.osm_road_publication
)
RASTERS=(
  stage4/ghsl/ghs_builts_2025.tif stage4/ghsl/ghs_pop_2025.tif stage4/ghsl/ghs_smod_2025_v2.tif
  stage4/worldcover/esa_worldcover_2021.tif
  stage4/copdem/copdem_hillshade.tif stage4/copdem/copdem_terrain_rgb.tif
  stage7/population/ins_constrained_population_2024.tif
)

die() { printf '%s\n' "$*" >&2; exit 1; }
in_db() { docker compose exec -T postgres sh -c "$1 -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" $2"; }

pack() {
  local out="$1" list=() t
  mkdir -p "$out"
  for t in "${TABLES[@]}"; do list+=("-t $t"); done
  in_db pg_dump "--data-only --no-owner ${list[*]}" | gzip -6 > "$out/$TABLES_FILE"
  tar -C "$OBJECTS/$BUCKET" --owner=0 --group=0 -cf "$out/$RASTERS_FILE" "${RASTERS[@]}"
  (cd "$out" && sha256sum "$TABLES_FILE" "$RASTERS_FILE") | tee data/map-data.sha256
}

fetch() { # A download that was cut goes on where it stopped.
  local file="$1" folder="$2"
  if ! (cd "$folder" && grep " $file\$" "$SUMS" | sha256sum --check --status 2>/dev/null); then
    curl -fL --retry 3 -C - -o "$folder/$file" "$RELEASE/$file" || die "The download of $file failed. Run this again to go on."
  fi
  (cd "$folder" && grep " $file\$" "$SUMS" | sha256sum --check --status) || die "$folder/$file is damaged. Remove it and run this again."
}

install() {
  local folder="${1:-data/local/map-data}" loaded
  SUMS="$PWD/data/map-data.sha256"
  loaded="$(in_db psql "-Atc 'SELECT count(*) FROM stage2.admin_unit'")" || die "Start NetVision first: docker compose up -d"
  [ "$loaded" = 0 ] || die "This NetVision has map data already: nothing was changed."
  mkdir -p "$folder" "$OBJECTS/$BUCKET"
  folder="$(cd "$folder" && pwd)"
  fetch "$TABLES_FILE" "$folder"
  fetch "$RASTERS_FILE" "$folder"
  echo "Loading the map tables…"
  {
    # The descriptions made with an empty database give way to those of the package.
    printf 'SET client_min_messages = warning;\nTRUNCATE %s;\n' "$(IFS=,; echo "${TABLES[*]}"),stage4.territorial_summary_metric"
    gzip -dc "$folder/$TABLES_FILE"
    # The full relief file (0.9 GB) is not in the package; the map uses the two made from it.
    printf "\nDELETE FROM catalog.artifact WHERE id = 'stage4-copdem-glo30-v1';\n"
    printf '\nREFRESH MATERIALIZED VIEW stage2.administrative_internal_boundaries;\n'
  } | in_db psql "-q -1 -v ON_ERROR_STOP=1 -o /dev/null" || die "The map tables could not be loaded: nothing was changed."
  in_db psql "-q -c ANALYZE"
  echo "Copying the images…"
  tar -C "$OBJECTS/$BUCKET" --no-same-owner -xf "$folder/$RASTERS_FILE"
  docker compose restart martin raster api
  echo "Done. Reload the page. The files in $folder are not needed any more."
}

case "${1:-}" in
  install) install "${2:-}" ;;
  pack) [ -n "${2:-}" ] || die "Which folder?"; pack "$2" ;;
  *) sed -n '2,9s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
