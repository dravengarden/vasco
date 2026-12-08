#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
site="$root/site"

for req in \
    "$site/index.html" \
    "$site/404.html" \
    "$site/styles.css" \
    "$site/app.js" \
    "$site/robots.txt" \
    "$site/assets/lattice-logo.png"; do
    if [[ ! -f $req ]]; then
        printf 'site-check: missing required file: %s\n' "$req" >&2
        exit 1
    fi
done

# Enforce semantic landmarks and accessibility basics.
for pattern in '<header' '<main' '<footer' 'skip-link' 'viewport-fit=cover' 'data-theme'; do
    if ! grep -Fq "$pattern" "$site/index.html"; then
        printf 'site-check: site/index.html missing required pattern: %s\n' "$pattern" >&2
        exit 1
    fi
done

# Zero third-party font/tracker CDNs in HTML/CSS.
if grep -En 'fonts\.googleapis\.com|googletagmanager|google-analytics|cdn\.jsdelivr|unpkg\.com' "$site/index.html" "$site/404.html" "$site/styles.css" >/dev/null; then
    printf 'site-check: third-party CDN or tracker URL found in site/\n' >&2
    exit 1
fi

# Verify every local href/src asset referenced in index.html and 404.html exists.
while IFS= read -r ref; do
    [[ -z $ref ]] && continue
    case "$ref" in
        http://* | https://* | mailto:* | \#* | ./*) continue ;;
    esac
    clean="${ref%%#*}"
    clean="${clean%%\?*}"
    if [[ ! -f "$site/$clean" ]]; then
        printf 'site-check: broken local reference: %s\n' "$ref" >&2
        exit 1
    fi
done < <(
    grep -hEo '(href|src)="[^"]+"' "$site/index.html" "$site/404.html" \
        | sed -E 's/^(href|src)="([^"]+)"$/\2/' \
        | sort -u
)

printf 'site-check ok\n'
