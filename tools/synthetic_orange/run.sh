#!/usr/bin/env bash
# Generate and validate one profile:  tools/synthetic_orange/run.sh <targets.json> <S|M|L> [out_root] [seed]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
targets="$1"; profile="$2"; root="${3:-$HOME/netvision-synth}"; seed="${4:-7}"
py="${PYTHON:-$HOME/.venvs/synth/bin/python}"
rm -rf "$root/$profile"
"$py" "$here/generate.py" --targets "$targets" --geography "$root/geography.csv" --profile "$profile" --out "$root/$profile" --seed "$seed"
"$py" "$here/validate.py" --targets "$targets" --data "$root/$profile"
