# Changelog

All notable changes to Vasco (formerly Lattice and Lasso) are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

## [Unreleased]

## [1.0.0] — 2026-12-20

First tagged release, with standalone binaries. Entries describe changes since
the untagged 2026-12-02 development baseline below.

- Renamed Lattice to Vasco. The interim Lattice and Lasso compatibility forms are removed (see Removed).

### Changed
- **Single current contract**: edit Living Specs directly on a branch and review
  the net range with `vasco spec diff --base=<ref>` and
  `vasco spec check --base=<ref>`. Change packages are optional drafts.
- Pin Vasco by revision and check feature names in `vasco version --format=json`.
  The names are now `dsl`, `spec`, `cli-schema`, `doc-graph`, `doc-index`,
  `check-fix` and optional `examples`, without `-v1` aliases. Version, doctor
  and root schema output omit `api_version` and the human API generation.
  Matrix workspace discovery, the Controller spec-review decoder and workspace
  wrapper scripts must stop requiring `api_version` and use the new names
  in the same update that advances their Vasco pin.
- Every command now answers `--help` and rejects unexpected positional
  arguments; `project sync-index` no longer ignores trailing arguments.
- `--format` accepts only its declared choices (`table|json`); `yaml` and empty
  values are usage errors (exit 2, `INVALID_FLAG_VALUE`). The schema no longer
  reports a per-command `help` field.

### Removed
- `vasco spec approve`, `amend`, `close`, `delta-init` and `check-diff`; the
  `approved` and `amendments` fields of `SpecChange`; and
  `requireApproval`/`requireLivingSpecDelta` in kind settings. Remove these
  fields from active `spec.ts` files before advancing a pin: they now fail with
  `UNKNOWN_KEY`. Consumers that render `vasco spec approve` prompts must stop.
- The frozen API v3 CLI fixtures and capture tooling. Markdown parsing and
  digest stability remain guarded by `tests/fixtures/spec-grammar/`.
- Historical workspace forms: the flat TOML workspace (`lasso.toml`,
  `project-defs/registry.toml`, `project.toml`) and the `legacy-toml` feature;
  `lattice.config.ts`, `lasso.config.ts` and the `lattice-dsl`/`lasso-dsl`
  import paths; the `LATTICE_*`, `LASSO_*` and host-prefixed root, worktree-root
  and session-root fallbacks; the `lattice` and `lasso` executables and
  `packages.lattice`/`packages.lasso`; the `lattice`/`lasso` managed guard
  markers. The registry lock is now `.vasco.lock`. `doctor` no longer reports
  `workspace_format` or retired variables, and `validate --format=json` no
  longer reports `format`.
- Retired selectors fail closed with `RETIRED_SELECTOR` (exit 1) and are never
  read: a retired marker file in the selected or discovered root (upward
  discovery stops at it), or a retired variable whose `VASCO_*` counterpart is
  unset. A retired variable is ignored when its counterpart is set. Agent hooks
  deny mutations and SessionStart reports the retired workspace.

**Consumer preflight**, in this order, before advancing a Vasco pin past this
change:

1. With the current pin, run `vasco guard install` in every workspace and
   project. It upgrades recognized older managed hooks to the current marker;
   afterwards `vasco guard status` reports no outdated or foreign managed
   hooks. Hooks still carrying a `lattice`/`lasso` marker become custom hooks
   that later releases preserve but never upgrade.
2. Set the `VASCO_*` counterpart wherever a retired variable is set, including
   host-prefixed root variables that the host keeps for its own consumers.
   Retired `LATTICE_*` and `LASSO_*` variables can then be removed.

### Fixed
- The `reference-transaction` guard now refuses a non-fast-forward default
  branch update made without an expected old value, such as
  `git update-ref refs/heads/main <commit>`. Run `vasco guard install` to
  upgrade installed hooks.

### Added
- Standalone binaries for Linux and macOS (x64 and arm64) with
  `SHA256SUMS.txt`, published on GitHub Releases for every `v*` tag.
- `vasco spec diff` for range-native requirement deltas and review flags,
  `vasco spec drop` for proposals that will not ship, and read-only
  `vasco spec history` for legacy `Vasco-Closed:` archives.
- `vasco worktree gc` reads idle age from the last HEAD reflog entry instead of
  the reflog file's mtime, so a routine `git gc` no longer keeps every worktree
  of a repository too young to collect.
- `vasco worktree gc` keeps a tree when an ignored regular file merely has a
  cache directory's name, when a declared ignored directory holds recently
  written files, when the reflog cannot be read, or when the worktrees of any
  project cannot be listed.
- `vasco worktree gc` now accepts a repeatable opt-in `--legacy-root=<dir>` flag
  to evaluate `legacy` worktrees strictly inside declared root directories (by
  canonical path, at any depth) under the exact same safety checks and
  pre-removal revalidation as canonical task worktrees. Invalid `--legacy-root`
  and `--prune-ignored-path` values fail with usage exit 2 before planning, and
  GC now skips any task or legacy worktree containing another registered
  worktree of any project in the inventory.
- Five CI-verified example repository layouts and self-contained engineering
  conventions, discoverable via `vasco version --format=json` in source and
  wrapped distributions.
- Interactive `repo-bootstrap` and `repo-toolchain-migrate` skills with
  revisioned plans, explicit approval, and verified toolchain gates.
- Repository-owned Living Specs and Git-backed change packages through
  `vasco spec`, including strict checks in registered child repositories.

### Changed
- **CLI API v3** makes `vasco spec` the canonical durable change workflow and
  removes the previous handoff command, YAML metadata, DSL and skill.
- Optional agent hooks use public `VASCO_*` instance configuration only;
  configure external session roots with `VASCO_SESSION_WORKTREE_ROOT`.
- **Renamed product from Lasso to Lattice** (`dravengarden/lattice`, primary CLI `lattice`, root manifest `lattice.config.ts`, kit manifest `lattice-kit.json`, plugins `plugins/lattice-core` and `plugins/lattice-hooks`, environment variables `LATTICE_*`).
- **Transition compatibility preserved**: Nix outputs ship a `bin/lasso -> lattice` compatibility symlink and `packages.lasso` alias; the CLI continues recognizing legacy `lasso.config.ts`, `schema/lasso-dsl/`, `LASSO_*` environment variables, and `# lasso-managed-git-guard` hooks (upgrading legacy guards in place on `lattice guard install`).

## Development baseline — 2026-12-02 (untagged)

### Added
- **Minimal-dependency TypeScript implementation** compiled with Bun 1.4.5 and
  zero third-party `node_modules` dependencies.
- **Static TypeScript DSL library (`src/dsl/`)**:
  - Static zero-eval TypeScript contract parser (`inert-parser.ts`) rejecting
    arbitrary code execution, spread injections, duplicate keys, and `@ts-*`
    suppression directives.
  - Strict closed-object validation, `deepFreeze`, `defineEnum`, and 4-part
    JSDoc linter (`schema.ts`, `jsdoc-lint.ts`).
  - Redacting self-repairing diagnostics with `didYouMean` suggestions
    (`diagnostics.ts`).
  - Hop-by-hop anti-bounce symlink containment and 1:1 registry parity guards
    (`fs-guard.ts`).
  - Allowlisted atomic artifact emitter with pure read-only `--check`
    (`emit.ts`).
- **Built-in `PreToolUse` safety hooks (`lasso hook pre-tool-use`)** and
  portable `plugins/lasso-core` + `plugins/lasso-hooks` packages with dual
  `.claude-plugin/` and `.codex-plugin/` manifests.
- **Nix-first packaging**:
  - `packages.default`: hardened Nix wrapper isolating execution from untrusted
    repository `.env`, `bunfig.toml`, and `BUN_OPTIONS`, verified via live
    hostile-preload `installCheckPhase`.
  - `packages.standalone`: offline baseline `x86_64-linux` glibc single-file
    executable with zero `/nix/store/` runtime links.
- **Documentation website (`site/`) and GitHub Actions CI/Pages workflows**.

### Changed
- **Production-scale worktree GC performance**: live dry-run across 835
  concurrent Git worktrees completed in **4.66 s**, while preserving gitlink,
  reflog, `/proc` liveness, and pending-operation guards.
- `plugins/lasso-hooks/hooks/session-start-context.sh` automatically detects
  TypeScript workspace roots and Git worktree status across agent runtimes.
