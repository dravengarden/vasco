#!/usr/bin/env bash
# Check the repository's specs and documents; age alone must not break CI.
set -euo pipefail

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec "$kit/scripts/vasco-dev.sh" check --strict --require-specs --allow-warning=STALE_CHANGE "$@"
