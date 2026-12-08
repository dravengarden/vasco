# Vasco core requirements

Normative scope and product invariants for **Vasco**.

## LR-1: Native runtimes and orchestrators own live execution

Coding agent runtimes (Claude Code, Codex, Antigravity, Cursor, OpenCode,
Gemini CLI, Grok Build) and external orchestrators own live conversations,
plans, reviews, memories, and session execution. Vasco MUST NOT mirror
ephemeral execution state.

## LR-2: Minimal dependencies and static safety

Vasco keeps its dependency surface minimal (zero third-party `node_modules`
dependencies) and parses all TypeScript workspace contracts statically without
executing user code.

## LR-3: Enforce safety at vendor-neutral boundaries first

Prefer pure POSIX `/bin/sh` Git hooks (`vasco guard`), self-checking CLIs, and
machine-readable JSON contracts over vendor-specific hooks. Ship
`plugins/vasco-hooks` as defense-in-depth for hook-capable harnesses without
creating vendor lock-in.

## LR-4: Focused core scope

Vasco owns:

- declarative workspace & project registries (`vasco.config.ts`, `project-defs/`)
- reproducible bootstrap and pure POSIX Git safety guards (`setup`, `guard`)
- cross-repo worktree inventory and conservative garbage collection (`worktree`)
- minimal durable Git-tracked work items (`work-item`)
- reusable static TypeScript DSL and diagnostics (`src/dsl/`)
- a portable canonical plugin pair (`plugins/vasco-core`, `plugins/vasco-hooks`)

Vasco intentionally excludes build-system replacement, third-layer package
managers, cloud provisioning, and agent memory/transcript syncing.

## LR-5: Indexed documentation and automated verification

Every Markdown page under `docs/` must be indexed in `docs/INDEX.md`
(`scripts/check-docs-index.sh`), and `nix develop -c just verify` must pass on
every commit.
