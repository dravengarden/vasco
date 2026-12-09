#!/usr/bin/env bash
# Validate reachable docs/INDEX.md coverage in a checkout or Git-less source tree.
set -euo pipefail

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec env -u BUN_OPTIONS bun --config="$kit/bunfig.toml" --no-env-file "$kit/src/doc/index-gate.ts"
