# Vasco product task runner (TypeScript / Bun 1.4.5)
set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

# Bundle local ./bin/vasco wrapper for development (with ./bin/lasso alias)
build:
    #!/usr/bin/env bash
    set -euo pipefail
    rev=$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)
    mkdir -p bin dist
    bun build ./src/main.ts \
        --target=bun \
        --outfile=./dist/vasco.js \
        --define 'VASCO_BUILD_VERSION="1.0.0"' \
        --define "VASCO_BUILD_REVISION=\"${rev}\""
    # Keep the generated bundle's knowledge base in the same layout as Nix.
    rm -rf dist/examples dist/conventions
    cp -R --no-preserve=mode examples conventions dist/
    bun_bin=$(command -v bun)
    cat > bin/vasco <<WRAPPER
    #!/bin/sh
    exec env -u BUN_OPTIONS "${bun_bin}" --config="$PWD/bunfig.toml" --no-env-file run "$PWD/dist/vasco.js" "\$@"
    WRAPPER
    chmod 0755 bin/vasco
    ln -sfn vasco bin/lattice
    ln -sfn vasco bin/lasso

alias install := build

fmt:
    # Golden contract fixtures are byte-frozen; format test code, not captured data.
    oxfmt src tests plugins/vasco-hooks/hooks scripts/check-conventions.mjs specs/vasco-spec.ts '!tests/fixtures/contract-freeze-v3/**'

format-check:
    oxfmt --check src tests plugins/vasco-hooks/hooks scripts/check-conventions.mjs specs/vasco-spec.ts '!tests/fixtures/contract-freeze-v3/**'

lint:
    oxlint
    bash scripts/check-skills.sh

typecheck:
    tsgo --noEmit

test:
    bun test --timeout 30000 tests

docs-index-check:
    bash scripts/check-docs-index.sh

self-check:
    bash scripts/check-self.sh

site-check:
    bash scripts/check-site.sh

conventions-check:
    bash scripts/check-conventions.sh

verify: format-check lint typecheck test docs-index-check self-check conventions-check site-check
    @echo "verify ok"

doctor:
    command -v bun
    command -v tsgo
    command -v oxlint
    command -v oxfmt
    command -v git
    test -x bin/vasco || just build
    ./bin/vasco version --format=json
