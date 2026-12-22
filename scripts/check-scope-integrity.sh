#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
check_root="${SCOPE_CHECK_ROOT:-$repo_root}"
grep_command="${SCOPE_CHECK_GREP:-grep}"

for checker in find "$grep_command"; do
  if ! command -v "$checker" >/dev/null 2>&1; then
    echo "scope integrity checker unavailable: $checker" >&2
    exit 1
  fi
done

for forbidden in cesium h3-js; do
  while IFS= read -r -d '' dependency_manifest; do
    if "$grep_command" -i -q -- "$forbidden" "$dependency_manifest"; then
      echo "forbidden dependency found: $forbidden in $dependency_manifest" >&2
      exit 1
    elif [[ $? -ne 1 ]]; then
      echo "scope integrity checker failed while reading $dependency_manifest" >&2
      exit 1
    fi
  done < <(find "$check_root" -type f \( -name package.json -o -name pyproject.toml -o -name compose.yaml \) \
    -not -path '*/node_modules/*' -not -path '*/.venv/*' -print0)
done

echo "scope integrity: PASS"
