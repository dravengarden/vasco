# Changelog

All notable changes to Vasco (formerly Lattice and Lasso) are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

## [Unreleased]

- Renamed Lattice to Vasco, retaining Lattice and Lasso compatibility for CLI aliases, manifests, DSL imports, environment variables and managed Git guards.

### Changed
- Every command now answers `--help` and rejects unexpected positional
  arguments; `project sync-index` no longer ignores trailing arguments.
- `--format` accepts only its declared choices (`table|json`); `yaml` and empty
  values are usage errors (exit 2, `INVALID_FLAG_VALUE`). The schema no longer
  reports a per-command `help` field.

### Removed
- The frozen API v3 CLI fixtures and capture tooling. Markdown parsing and
  digest stability remain guarded by `tests/fixtures/spec-grammar/`.

### Added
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

## [1.0.0] — 2026-12-02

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
