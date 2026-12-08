# Lattice Architecture

Lattice is designed as a small, dependable substrate for multi-repository
engineering and multi-agent development hosts: **Nix-first**, **minimal
dependencies**, **vendor-neutral**, and **statically validated**.

## Scope boundary

Lattice owns **multi-repo workspace mechanics** and **declarative contract
primitives**. It explicitly stays out of:

- Agent chat threads, task plans, subagent orchestration, and memory (owned by
  your agent runtimes and orchestrators)
- Host infrastructure, NixOS system configs, cloud resource inventories, and
  deployment pipelines (owned by your workspace instance)
- Heavy build systems or third-layer package managers

## Layered enforcement model

Safety does not depend on any single AI vendor or shell wrapper:

1. **Git layer (`lattice guard install`)** — Pure POSIX `/bin/sh` hooks
   (`pre-commit`, `reference-transaction`, `pre-push`) protect clean primary
   checkouts, block stray stashes, and guard default branches for *every* tool
   and human.
2. **CLI & Static TS DSL (`lattice`, `src/dsl/`)** — Self-checking CLI commands
   and zero-eval contract validation catch mistakes with single-turn
   self-repairing diagnostics.
3. **Optional Harness Plugins (`plugins/lattice-core`, `plugins/lattice-hooks`)** —
   Portable skills and fail-closed `PreToolUse` / `SessionStart` hooks give
   hook-capable coding agents immediate workspace context and pre-execution
   guardrails.

## Module layout

```text
src/
├── dsl/          Self-contained static TypeScript DSL library (zero node_modules)
│   ├── index.ts          Public barrel
│   ├── contracts.ts      WorkspaceConfig, Project, WorkItem schemas & validators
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
│   ├── worktree.ts       Cross-repo worktree inventory & conservative GC
│   └── work-items.ts     Durable Git-tracked work items
├── cli/          Self-repairing flag parser & table/JSON/YAML formatters
└── main.ts       CLI router & built-in `lattice hook pre-tool-use`

plugins/
├── lattice-core/   Portable agent skills (project, work-item, verify-change)
└── lattice-hooks/  Fail-closed PreToolUse & SessionStart harness guardrails
```

## Nix-first packaging & delivery

Lattice is packaged through a single pinned `flake.nix` with minimal runtime
dependencies:

| Output | Target | Isolation & behavior |
|---|---|---|
| `packages.default` | NixOS & Nix-managed Linux / macOS hosts | Thin wrapper stripping `BUN_OPTIONS`, loading an immutable Nix-store `bunfig.toml`, and passing `--no-env-file` so untrusted repo configs can never hijack execution |
| `packages.standalone` | Non-Nix `x86_64-linux` hosts | Offline single-file baseline glibc executable (`--no-compile-autoload-dotenv`, `--no-compile-autoload-bunfig`) with zero `/nix/store/` links |
| `devShells.default` | Contributors & CI | Pinned Bun, `tsgo`, `oxlint`, `oxfmt`, `just`, `shellcheck`, and `nixfmt` |

## Consumer mirror boundary

Consuming workspaces can pin Lattice in `flake.lock` and mirror `src/dsl/`,
`plugins/lattice-core/`, and `plugins/lattice-hooks/` directly into their own
repository, checking byte-for-byte parity in CI. No external package registry
or runtime download is required.
