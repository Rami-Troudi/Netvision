#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
. "$repo_root/scripts/lib/compose-config.sh"

postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
postgres_db="$(compose_resolved_value postgres POSTGRES_DB)"
probe_suffix=' [cache revision probe]'

postgres_exec() {
  stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 "$@"
}

clear_catalog_cache() {
  stage1_compose exec -T redis redis-cli EVAL \
    "for _,key in ipairs(redis.call('keys',ARGV[1])) do redis.call('del',key) end return 1" \
    0 'catalog:all:*' >/dev/null
}

restore_catalog() {
  postgres_exec -c \
    "UPDATE catalog.dataset SET title=regexp_replace(title, ' \\[cache revision probe\\]$', '') WHERE id='stage1.synthetic.diagnostic'" \
    >/dev/null 2>&1 || true
}

cleanup() {
  restore_catalog
  stage1_compose up -d --wait redis >/dev/null 2>&1 || true
  clear_catalog_cache >/dev/null 2>&1 || true
}
trap cleanup EXIT

restore_catalog
clear_catalog_cache

first="$(curl --fail --silent --show-error http://localhost:8000/api/v1/catalog)"
grep -q '"cache":"miss"' <<<"$first"
key_before="$(stage1_compose exec -T redis redis-cli --scan --pattern 'catalog:all:*' | tr -d '\r')"
grep -Eq '^catalog:all:[a-f0-9]{64}$' <<<"$key_before"

second="$(curl --fail --silent --show-error http://localhost:8000/api/v1/catalog)"
grep -q '"cache":"hit"' <<<"$second"

postgres_exec -c \
  "UPDATE catalog.dataset SET title=title || '$probe_suffix' WHERE id='stage1.synthetic.diagnostic'" \
  >/dev/null
mutated="$(curl --fail --silent --show-error http://localhost:8000/api/v1/catalog)"
grep -q '"cache":"miss"' <<<"$mutated"
grep -q 'cache revision probe' <<<"$mutated"
keys_after="$(stage1_compose exec -T redis redis-cli --scan --pattern 'catalog:all:*' | tr -d '\r' | sort)"
test "$(grep -Ec '^catalog:all:[a-f0-9]{64}$' <<<"$keys_after")" -eq 2
test "$(grep -Fxc "$key_before" <<<"$keys_after")" -eq 1

stage1_compose stop redis >/dev/null
bypassed="$(curl --fail --silent --show-error http://localhost:8000/api/v1/catalog)"
grep -q '"cache":"bypass"' <<<"$bypassed"
grep -q 'cache revision probe' <<<"$bypassed"

cleanup
trap - EXIT
echo "catalog revision cache tests: PASS"
