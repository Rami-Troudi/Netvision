#!/usr/bin/env bash
# Updates a running NetVision, or goes back to the version before.
#
#   scripts/update.sh              build this checkout, start it, check it
#   scripts/update.sh web          the same for one service (web or api)
#   scripts/update.sh rollback     the version that ran before the last update
#   scripts/update.sh status       what runs now
#
# The running version is kept until the new one answers; if it does not, the old
# one is started again. Imported networks and the database are never removed.
# COMPOSE_FILE and COMPOSE_PROJECT_NAME are used when set.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

MIN_FREE_GB="${MIN_FREE_GB:-4}"
DISK="${UPDATE_DISK:-.}" # A folder on the disk that holds Docker's data.
WAIT_S="${UPDATE_WAIT_S:-120}"

say() { printf '%s\n' "$*"; }
die() { say "$*" >&2; exit 1; }
free_gb() { df -Pk "$DISK" | awk 'NR==2 {print int($4 / 1048576)}'; }
container() { docker compose ps -q "$1" | head -1; }

image_name() { # The name compose gives to the image of a service, without tag.
  local name
  name="$(docker compose config --images "$1" 2>/dev/null | grep -E "[-_]$1(:|$)" | head -1)"
  [ -n "$name" ] || die "No image name for $1."
  printf '%s' "${name%:latest}"
}

answers() { # Page, API and network list, through the page's own address.
  local address
  address="$(docker compose port web 4173 | head -1)"
  [ -n "$address" ] || return 1
  curl -fsS -m 10 -o /dev/null "http://$address/" \
    && curl -fsS -m 10 -o /dev/null "http://$address/health/ready" \
    && case "$(curl -sS -m 20 -o /dev/null -w "%{http_code}" "http://$address/api/v1/v3/summary")" in
      200 | 404) ;; # 404: no network loaded yet.
      *) false ;;
    esac
}

wait_ready() {
  local end=$((SECONDS + WAIT_S))
  until answers 2>/dev/null; do
    [ "$SECONDS" -lt "$end" ] || return 1
    sleep 2
  done
}

start() { docker compose up -d --no-build --pull never --no-deps "$@"; }

go_back() {
  local s image
  for s in "$@"; do
    image="$(image_name "$s")"
    docker image inspect "$image:previous" >/dev/null 2>&1 || die "No earlier version of $s is kept."
  done
  for s in "$@"; do
    image="$(image_name "$s")"
    # The two versions change places, so that a second rollback comes back.
    docker tag "$image:latest" "$image:swap"
    docker tag "$image:previous" "$image:latest"
    docker tag "$image:swap" "$image:previous"
    docker rmi "$image:swap" >/dev/null
  done
  start "$@"
}

build() { # Stops the build when the disk gets too full.
  local pid
  set -m
  docker compose build "$@" &
  pid=$!
  set +m
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$(free_gb)" -lt "$MIN_FREE_GB" ]; then
      kill -TERM -- "-$pid" 2>/dev/null || true
      say "Less than $MIN_FREE_GB GB free: build stopped."
      return 1
    fi
    sleep 2
  done
  wait "$pid"
}

status() {
  docker compose ps --format 'table {{.Service}}\t{{.Status}}' api web
  say "Free disk: $(free_gb) GB"
  answers 2>/dev/null && say "The page and its API answer." || die "The page or its API does not answer."
}

command="${1:-all}"
case "$command" in
  status) status; exit ;;
  rollback)
    services=(api web)
    [ $# -lt 2 ] || services=("$2")
    go_back "${services[@]}"
    wait_ready || die "The earlier version does not answer. See: docker compose logs api web"
    say "Back on the earlier version."
    exit ;;
  all) services=(api web) ;;
  api | web) services=("$command") ;;
  *) sed -n '2,11s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac

[ "$(free_gb)" -ge "$MIN_FREE_GB" ] || die "Less than $MIN_FREE_GB GB free: nothing was changed."
BUILD_SHA="${BUILD_SHA:-$(git -c safe.directory='*' rev-parse --short HEAD 2>/dev/null || echo development)}"
export BUILD_SHA
say "Updating ${services[*]} to $BUILD_SHA ($(free_gb) GB free)."

kept=()
declare -A running
for s in "${services[@]}"; do
  id="$(container "$s")"
  if [ -n "$id" ]; then
    running[$s]="$(docker inspect -f '{{.Image}}' "$id")"
    # A name of its own, so that the build cannot leave the running image without one.
    docker tag "${running[$s]}" "$(image_name "$s"):running"
    kept+=("$s")
  fi
done

keep_running() { # Gives the name of the current version back to the image that ran.
  local s image
  for s in "${kept[@]}"; do
    image="$(image_name "$s")"
    docker tag "$image:running" "$image:latest"
    docker rmi "$image:running" >/dev/null
  done
}
stop() { keep_running; die "$*"; }

build "${services[@]}" || stop "The build failed. The running version was not touched."

# Changes to the database only add to it: the earlier version still works after them.
docker compose up -d --no-build --pull never postgres
docker compose run --rm --no-deps -T migrate || stop "The database update failed. The running version was not touched."

if start "${services[@]}" && wait_ready; then
  # Only a version that answered takes the place of the one kept for a rollback.
  for s in "${kept[@]}"; do
    image="$(image_name "$s")"
    if [ "$(docker image inspect -f '{{.Id}}' "$image:latest")" != "${running[$s]}" ]; then
      docker tag "$image:running" "$image:previous"
    fi
    docker rmi "$image:running" >/dev/null
  done
  say "Done: $BUILD_SHA runs, and the page and its API answer."
  exit 0
fi
docker compose logs --tail=40 "${services[@]}" || true
[ "${#kept[@]}" -gt 0 ] || die "The new version does not answer."
say "The new version does not answer: going back."
keep_running
start "${kept[@]}"
wait_ready || die "The earlier version does not answer either."
die "Back on the earlier version. The update was not kept."
