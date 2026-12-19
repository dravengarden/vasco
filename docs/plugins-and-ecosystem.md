---
description: Built-in Vasco plugins, runtime-neutral core boundaries, and ecosystem integration.
---

# Plugins & Ecosystem

Vasco is intentionally small at its core so it can act as a clean,
vendor-neutral foundation for multi-repository engineering and AI agent
ecosystems.

## How the ecosystem layers fit together

```text
┌──────────────────────────────────────────────────────────────────────┐
│  Your AI Coding Agents & Orchestrators                               │
│  Claude Code · Codex · Antigravity · Cursor · OpenCode · Custom UIs  │
├──────────────────────────────────────────────────────────────────────┤
│  Optional Harness Plugins (early feedback & reusable workflows)      │
│  vasco-core · vasco-spec (skills) · vasco-hooks (guardrails)         │
├──────────────────────────────────────────────────────────────────────┤
│  Vasco Core (runtime-neutral substrate)                              │
│  vasco CLI · Static TypeScript DSL (src/dsl/) · POSIX Git Guards     │
├──────────────────────────────────────────────────────────────────────┤
│  Nix-first Host & Repository Layer                                   │
│  Nix Flakes · Git repositories · Isolated worktrees                  │
└──────────────────────────────────────────────────────────────────────┘
```

Each layer has a strict responsibility:

- **Agent runtimes & orchestrators** own chats, plans, model routing,
  subagents, reviews, and session state.
- **Vasco plugins** give hook- and skill-capable agents ergonomic workflows and
  early safety checks before commands even execute.
- **Vasco core** enforces universal invariants in Git hooks, CLI commands, and
  statically validated TypeScript contracts.

## Built-in plugins

Vasco ships a canonical plugin marketplace (`.claude-plugin/marketplace.json`)
with dual manifests (`.claude-plugin/plugin.json` and
`.codex-plugin/plugin.json`) so the same plugins work across multiple agent
harnesses without forking logic.

### 1. `plugins/vasco-core` — Reusable workspace skills

Provides focused, portable `SKILL.md` workflows that teach any agent how to
operate a multi-repo workspace consistently:

| Skill | Purpose |
|---|---|
| `project` | Register, inspect, or safely fast-forward projects in `project-defs/` |
| `repo-bootstrap` | Interactively plan and scaffold a new single repo or monorepo |
| `repo-toolchain-migrate` | Audit and incrementally fill tooling gaps in an existing repo |
| `verify-change` | Route verification to the actual owning repository's quality gate instead of guessing commands |

Routine one-line CLI flags belong in `vasco --help`, not bloated wrapper
skills—keeping prompt token overhead low.

### 2. `plugins/vasco-hooks` — Defense-in-depth agent guardrails

Adds startup context and early, fail-closed pre-execution checks for harnesses that support `SessionStart`
and `PreToolUse` hooks:

- **`SessionStart` (`session-start-context.sh`)**: inspects the current working
  directory and Git worktree status at session startup and injects concise
  workspace context so the agent immediately knows where it is operating. When specs exist and the CLI supports them, a
  bounded, best-effort active-change count is included.
- **`PreToolUse` (`vasco hook pre-tool-use`)**: intercepts shell commands and
  file edits (`Bash`, `apply_patch`, `Edit`, `Write`, `NotebookEdit`) before
  execution:
  - Blocks direct edits inside protected primary checkouts (including following
    dangling symlinks so symlink tricks cannot bypass the fence).
  - Blocks destructive Git commands (`push --force`, `reset --hard`, `clean -f`,
    unsafe `stash` or inline Git aliases).
  - Fails closed (`exit 2`) if the guardrail runtime cannot execute.

Optional hooks use the public `VASCO_CONFIG` (default
`/etc/vasco/config.json`) and `VASCO_ROOT` configuration for stable checkout
discovery. Set `VASCO_MACHINE_ID` and `VASCO_DEPLOYMENT_REVISION_FILE` only
for a host with corresponding managed deployment policy. For external
session worktree locations, set `VASCO_SESSION_WORKTREE_ROOT` on the CLI.
Instance-specific names and config paths belong to the deployment, not the
portable hooks.

Even if an agent does **not** support `PreToolUse` hooks—or if a user runs
commands directly from a terminal—Vasco's Git-layer hooks (`vasco guard
install`) still protect every repository automatically.

### 3. `plugins/vasco-spec` — Spec-driven development

The portable `spec` skill teaches agents to update Living Specs directly on
branches, review range-native contract diffs, and use optional change packages
only when multi-PR or cross-repo pre-code coordination is needed. It adds no
blocking edit hooks and keeps English Markdown in Git as the sole source of
truth.

`vasco spec` provides discovery, range-native diff, optional proposal draft and
drop, read-only historical archive lookup, and verification commands backed by
`src/spec/` and the zero-dependency `src/dsl/spec-contracts.ts` schemas. The
optional `specs/vasco-spec.ts` config defines areas and custom change templates.
See the [SDD design](design/spec-driven-development.md) for the workflow.
The `spec-migrate` skill handles staged migration from existing documentation.
Pin Vasco by revision and check for `spec` in the `features` array of
`vasco version --format=json` before using these skills.

The default reference material for these skills is the
[verified examples](../examples/README.md) and [conventions](../conventions/exemplars.md)
found through `vasco version --format=json`, with optional user-selected
reference repositories.

## Extending Vasco in your own ecosystem

### 1. Reuse the TypeScript DSL (`src/dsl/`) for domain schemas

Consuming workspaces do not need npm registries or third-party build plugins to
adopt Vasco's static TypeScript DSL. Mirror `src/dsl/` directly into your
repository (for example, `schema/vasco-dsl/`) and build your own strongly typed
contracts on top of the exact same primitives:

- `defineEnum(...)` — single source of truth for TS union types, runtime
  allow-lists, and diagnostic suggestions.
- `inert-parser.ts` — static zero-eval TypeScript contract parser.
- `schema.ts` — closed-object checks, `deepFreeze`, and plain-JSON guards.
- `diagnostics.ts` — secret-redacting, self-repairing error messages with
  `didYouMean`.
- `fs-guard.ts` — anti-bounce symlink containment and 1:1 directory parity
  checks.
- `jsdoc-lint.ts` — mechanical JSDoc validation for schema fields and helpers.

In production fleets, teams use this exact pattern to define machine
inventories, external cloud resource registries, service catalogs, and
workspace contracts in one unified TypeScript style—all verified in CI with
zero external dependencies.

### 2. Compose with NixOS fleets and custom harnesses

- **Pin Vasco in `flake.nix`**: consume `github:dravengarden/vasco` as a flake
  input so `vasco`, `bun`, and mirrored plugins stay locked to a single audited
  revision.
- **Integrate with any orchestrator via `--format=json`**: commands such as
  `vasco doctor`, `vasco validate`, `vasco project list`, and
  `vasco worktree list` emit stable machine-readable JSON for dashboards, CI
  gates, and MCP tools.
- **Add workspace-specific skills cleanly**: keep your organization's domain
  skills in your workspace repo while inheriting Vasco's generic workspace
  mechanics from upstream.

## What stays out of Vasco

To remain reliable and composable over years of use, Vasco intentionally avoids
becoming a monolith:

- No third-layer package manager or remote plugin auto-downloader
- No mirrored chat transcripts, session queues, or agent memory databases
- No build-system replacement (pair Vasco with Nix, `just`, Bazel, Cargo, etc.)
- No vendor-specific lock-in for model routing or UI
