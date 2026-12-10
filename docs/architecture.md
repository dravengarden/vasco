---
description: Vasco's scope boundaries, module layers, Nix delivery model, and consumer DSL mirror.
---

# Vasco Architecture

Vasco is designed as a small, dependable substrate for multi-repository
engineering and multi-agent development hosts: **Nix-first**, **minimal
dependencies**, **vendor-neutral**, and **statically validated**.

## Scope boundary

Vasco owns **multi-repo workspace mechanics** and **declarative contract
primitives**. It explicitly stays out of:

- Agent chat threads, task plans, subagent orchestration, and memory (owned by
  your agent runtimes and orchestrators)
- Host infrastructure, NixOS system configs, cloud resource inventories, and
  deployment pipelines (owned by your workspace instance)
- Heavy build systems or third-layer package managers

## Layered enforcement model

Safety does not depend on any single AI vendor or shell wrapper:

1. **Git layer (`vasco guard install`)** — Pure POSIX `/bin/sh` hooks
   (`pre-commit`, `reference-transaction`, `pre-push`) protect clean primary
   checkouts, block stray stashes, and guard default branches for *every* tool
   and human.
2. **CLI & Static TS DSL (`vasco`, `src/dsl/`)** — Self-checking CLI commands
   and zero-eval contract validation catch mistakes with single-turn
   self-repairing diagnostics.
3. **Optional Harness Plugins (`plugins/vasco-core`, `plugins/vasco-hooks`,
   `plugins/vasco-spec`)** —
   Portable skills, fail-closed `PreToolUse` and read-only `SessionStart` hooks give
   hook-capable coding agents immediate workspace context and pre-execution
   guardrails.

## Module layout

```text
src/
├── dsl/          Self-contained static TypeScript DSL library (zero node_modules)
│   ├── index.ts          Public barrel
│   ├── contracts.ts      WorkspaceConfig and Project schemas & validators
│   ├── spec-contracts.ts SpecConfig and SpecChange schemas & validators
│   ├── inert-parser.ts   Static zero-eval TS contract lexer/parser
│   ├── schema.ts         Closed-object validation, deepFreeze, defineEnum
│   ├── diagnostics.ts    Redacting self-repairing diagnostics & didYouMean
│   ├── fs-guard.ts       Anti-bounce symlink containment & registry parity
│   ├── emit.ts           Allowlisted atomic emitter with read-only --check
│   ├── jsdoc-lint.ts     4-part JSDoc linter for contract schemas
│   └── runtime.d.ts      Minimal strict ambient types ("types": [])
├── core/         Workspace & Git mechanics
│   ├── git.ts            Safe subprocess Git runner
│   ├── root.ts           Workspace root discovery & contract loader
│   ├── guard.ts          Pure POSIX /bin/sh Git hook installer & verifier
│   ├── projects.ts       Project registry CRUD, fast-forward updates, index sync
│   └── worktree.ts       Cross-repo worktree inventory & conservative GC
├── spec/         Living specs, change lifecycle, digest, index and validation
├── cli/          Self-repairing flag parser & table/JSON output
└── main.ts       CLI router & built-in `vasco hook pre-tool-use`

plugins/
├── vasco-core/   Portable agent skills (project, repo-bootstrap, repo-toolchain-migrate, verify-change)
├── vasco-hooks/  Fail-closed PreToolUse & read-only SessionStart context
└── vasco-spec/   Portable spec and spec-migrate skills
```

## Spec-driven development

`vasco spec` manages English Markdown living requirements and scoped change
packages in `specs/`. The independent static config `specs/vasco-spec.ts`
uses zero-dependency `src/dsl/spec-contracts.ts`; it does not change the
workspace contract. `src/spec/` provides the pure parser and digest logic,
on-demand indexing, lifecycle, verification anchors and Git trailer checks.
Approval checkpoints and close commits preserve changes in Git history, not
a separate archive or runtime state mirror.

The optional spec skill teaches right-sizing without blocking edit hooks.
The SessionStart hook adds a best-effort active-change count. API v3 uses
`vasco spec` as the canonical change workflow. See the
[SDD design](design/spec-driven-development.md) for details.

## Nix-first packaging & delivery

Vasco is packaged through a single pinned `flake.nix` with minimal runtime
dependencies:

| Output | Target | Isolation & behavior |
|---|---|---|
| `packages.default` | NixOS & Nix-managed Linux / macOS hosts | Thin wrapper stripping `BUN_OPTIONS`, loading an immutable Nix-store `bunfig.toml`, and passing `--no-env-file` so untrusted repo configs can never hijack execution |
| `packages.standalone` | Non-Nix `x86_64-linux` hosts | Offline single-file baseline glibc executable (`--no-compile-autoload-dotenv`, `--no-compile-autoload-bunfig`) with zero `/nix/store/` links |
| `devShells.default` | Contributors & CI | Pinned Bun, `tsgo`, `oxlint`, `oxfmt`, `just`, `shellcheck`, and `nixfmt` |

The wrapped distribution ships `examples/` and `conventions/` at
`share/vasco/` beside the bundled script. `vasco version --format=json`
advertises `examples-v1` and the corresponding `paths` only when both
directories exist. They are optional in the standalone executable.
See [exemplars](../conventions/exemplars.md) for discovery and borrowing.

## Consumer mirror boundary

Consuming workspaces can pin Vasco in `flake.lock` and mirror `src/dsl/`,
`plugins/vasco-core/`, `plugins/vasco-hooks/`, and `plugins/vasco-spec/` directly into their own
repository, checking byte-for-byte parity in CI. No external package registry
or runtime download is required.
