#!/usr/bin/env bash
# Run the source checkout's CLI without ambient Bun configuration.
set -euo pipefail

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec env -u BUN_OPTIONS bun --config="$kit/bunfig.toml" --no-env-file "$kit/src/main.ts" "$@"
