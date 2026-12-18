#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
checker="$repo_root/scripts/check-scope-integrity.sh"
fixture_root="$(mktemp -d)"
trap 'rm -rf "$fixture_root"' EXIT

cp "$repo_root/Context.md" "$fixture_root/Context.md"
cp "$repo_root/Agent.md" "$fixture_root/Agent.md"
printf '{}\n' >"$fixture_root/package.json"

for forbidden in cesium h3-js; do
  printf '{"dependencies":{"%s":"1.0.0"}}\n' "$forbidden" >"$fixture_root/package.json"
  if SCOPE_CHECK_ROOT="$fixture_root" "$checker" >/dev/null 2>&1; then
    echo "scope checker false-passed forbidden dependency: $forbidden" >&2
    exit 1
  fi
done

printf '{}\n' >"$fixture_root/package.json"
if SCOPE_CHECK_GREP=definitely-missing-scope-checker SCOPE_CHECK_ROOT="$fixture_root" "$checker" >/dev/null 2>&1; then
  echo "scope checker false-passed with an unavailable checker" >&2
  exit 1
fi

touch "$fixture_root/VISUALIZATION_SCOPE.md"
if SCOPE_CHECK_ROOT="$fixture_root" "$checker" >/dev/null 2>&1; then
  echo "scope checker false-passed an obsolete context file" >&2
  exit 1
fi

rm "$fixture_root/VISUALIZATION_SCOPE.md"
rm "$fixture_root/Agent.md"
if SCOPE_CHECK_ROOT="$fixture_root" "$checker" >/dev/null 2>&1; then
  echo "scope checker false-passed a missing required context file" >&2
  exit 1
fi

echo "scope integrity adversarial tests: PASS"
