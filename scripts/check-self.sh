#!/usr/bin/env bash
# Check the repository's specs and documents; age alone must not break CI.
set -euo pipefail

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
"$kit/scripts/vasco-dev.sh" check --require-specs --format=json "$@" |
    env -u BUN_OPTIONS bun --config="$kit/bunfig.toml" --no-env-file -e '
        const { ok, diagnostics, advisories = [] } = JSON.parse(await Bun.stdin.text());
        for (const finding of [...diagnostics, ...advisories])
            console.error(JSON.stringify(finding, null, 2));
        process.exitCode = ok === true && !diagnostics.some(
            d => d.severity === "error" || (d.severity === "warning" && d.code !== "STALE_CHANGE")
        ) ? 0 : 1;
    '
echo "self-check ok"
