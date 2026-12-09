#!/usr/bin/env bash
set -euo pipefail

ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"

mapfile -t skills < <(
    {
        if [[ -d .agents/skills ]]; then
            find -L .agents/skills -mindepth 2 -maxdepth 2 -name SKILL.md -print
        fi
        find plugins -mindepth 4 -maxdepth 4 -path '*/skills/*/SKILL.md' -print
    } | sort -u
)

fail=0
expected_core=$'project\nrepo-bootstrap\nrepo-toolchain-migrate\nverify-change'
actual_core=$(find plugins/vasco-core/skills -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | LC_ALL=C sort)
if [[ $actual_core != "$expected_core" ]]; then
    echo "vasco-core: unexpected skill directory inventory" >&2
    fail=1
fi
for name in $expected_core; do
    if [[ ! -f plugins/vasco-core/skills/$name/SKILL.md || ! -f plugins/vasco-core/skills/$name/agents/openai.yaml ]]; then
        echo "vasco-core/$name: missing skill entrypoint or discovery metadata" >&2
        fail=1
    fi
done
for name in repo-bootstrap repo-toolchain-migrate; do
    if [[ ! -f plugins/vasco-core/skills/$name/references/exemplar-borrowing.md ]]; then
        echo "vasco-core/$name: missing exemplar borrowing reference" >&2
        fail=1
    fi
done
for manifest in plugins/vasco-core/.claude-plugin/plugin.json plugins/vasco-core/.codex-plugin/plugin.json .claude-plugin/marketplace.json; do
    if ! grep -Fq 'project, repo-bootstrap, repo-toolchain-migrate, verify-change' "$manifest"; then
        echo "$manifest: core skill inventory description is stale" >&2
        fail=1
    fi
done
for file in "${skills[@]}"; do
    first=$(sed -n '1p' "$file")
    [[ $first == '---' ]] || {
        echo "$file: missing opening frontmatter delimiter" >&2
        fail=1
        continue
    }

    frontmatter=$(awk 'NR == 1 { next } /^---$/ { exit } { print }' "$file")
    mapfile -t keys < <(printf '%s\n' "$frontmatter" | awk -F: '/^[a-zA-Z0-9_-]+:/ { print $1 }')
    case " ${keys[*]} " in
        ' name description ')
            ;;
        ' name description disable-model-invocation ')
            value=$(printf '%s\n' "$frontmatter" | sed -n 's/^disable-model-invocation:[[:space:]]*//p')
            [[ $value == 'true' ]] || {
                echo "$file: disable-model-invocation must be exactly true" >&2
                fail=1
            }
            ;;
        *)
            echo "$file: frontmatter must contain only name then description plus optional disable-model-invocation: true" >&2
            fail=1
            ;;
    esac

    name=$(printf '%s\n' "$frontmatter" | sed -n 's/^name:[[:space:]]*//p')
    description=$(printf '%s\n' "$frontmatter" | sed -n 's/^description:[[:space:]]*//p')
    [[ $name =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || {
        echo "$file: invalid skill name '$name'" >&2
        fail=1
    }
    [[ $name == "$(basename "$(dirname "$file")")" ]] || {
        echo "$file: name does not match its directory" >&2
        fail=1
    }
    [[ -n $description ]] || {
        echo "$file: empty description" >&2
        fail=1
    }
done

exit "$fail"
