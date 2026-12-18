#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

echo "ERROR: verify-feature is ambiguous and no longer delegates to an unrelated feature." >&2
echo "Use one explicit target: verify-launch, verify-buildings, verify-physical-evidence, verify-roads, or verify-map-foundation." >&2
exit 2
