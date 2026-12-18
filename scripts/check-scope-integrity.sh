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

for required in Context.md Agent.md; do
  if [[ ! -s "$check_root/$required" ]]; then
    echo "required project context missing: $required" >&2
    exit 1
  fi
done

for obsolete in VISUALIZATION_SCOPE.md MANIFEST.sha256 IMPLEMENTATION_PLAN.md STAGE_6_SPEC.md context-v2.md architecture-summary.md agent-notes.md; do
  if [[ -e "$check_root/$obsolete" ]]; then
    echo "obsolete competing context file present: $obsolete" >&2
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
