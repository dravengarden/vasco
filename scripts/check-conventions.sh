#!/usr/bin/env bash
# Check the source knowledge base or a copied share/vasco distribution.
set -euo pipefail

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root=${1:-$kit}
exec env -u BUN_OPTIONS bun --config="$kit/bunfig.toml" --no-env-file "$kit/scripts/check-conventions.mjs" "$root"
