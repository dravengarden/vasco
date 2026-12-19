<div align="center">
  <img src="site/assets/vasco-logo.png" alt="Vasco logo" width="104" height="104" />
  <h1>Vasco</h1>
  <p><strong>AI-first SDD &amp; continuous governance for repos &amp; monorepos — multi-language, multi-vendor AI (Codex, Claude, etc.), proven in practice on 10M+ LOC.</strong></p>
  <p>
    Keep specifications, implementation, and verification in sync with continuous governance that works across single repositories, monorepos, and multi-repo workspaces.
  </p>
  <p>
    <a href="https://dravengarden.github.io/vasco/"><strong>Website</strong></a> ·
    <a href="docs/getting-started.md">Getting Started</a> ·
    <a href="docs/ai-ts-dsl-spec.md">TypeScript DSL</a> ·
    <a href="docs/plugins-and-ecosystem.md">Plugins &amp; Ecosystem</a> ·
    <a href="docs/architecture.md">Architecture</a> ·
    <a href="SECURITY.md">Security</a>
  </p>
  <p>
    <code>AI-first SDD</code> · <code>Continuous governance</code> · <code>Multi-language</code> · <code>Multi-vendor AI</code> · <code>10M+ LOC</code> · <code>Apache-2.0</code>
  </p>
</div>

---

## Why Vasco?

Spec-driven development (SDD) gives agents a shared, durable contract for what they build. Vasco keeps that contract from rotting through digest-bound approval, verification anchors, and Git-backed specification history.

When you work across many Git repositories with multiple AI coding agents running in parallel (Claude Code, Codex, Antigravity, Cursor, OpenCode, Gemini CLI, and plain terminals), four problems show up immediately:

1. **Agents accidentally mutate clean main checkouts** — committing, stashing, or force-pushing straight onto primary branches instead of working inside isolated Git worktrees.
2. **Stale worktrees pile up everywhere** — dozens of repos quickly accumulate hundreds of abandoned worktrees that waste disk space and clutter Git operations.
3. **Config files silently drift** — hand-edited YAML, TOML, or JSON repo lists break silently on typos, stale paths, or mismatched project names.
4. **Vendor lock-in** — encoding workflow rules inside one coding agent's proprietary settings breaks the moment you switch tools or run multiple agents side by side.

**Vasco** solves this exact layer cleanly and stays out of your way. It manages your multi-repo registry, enforces Git-level safety fences, keeps worktrees tidy across every repository, and ships portable plugins—without trying to replace your editor, agent runtime, or build system.

## Battle-tested in production

Vasco is not a prototype. It runs daily in production across multi-machine NixOS and Linux engineering fleets:

- **10M+ lines of code** organized across dozens of active polyglot repositories (Rust, Go, TypeScript, Nix, Swift, Web).
- **835 concurrent live Git worktrees** inventoried and conservatively garbage-collected across repositories in **4.66 seconds** with zero false deletions (checking active `/proc` handles, reflogs, submodules/gitlinks, and in-progress rebases or merges before pruning).
- **Fail-closed safety in daily multi-agent runs** — blocking accidental commits on stable checkouts, stray stashes, force-pushes, and leaked credentials in diagnostics before they cause damage.

## Core design principles

### 1. Minimal dependencies
Vasco ships as a self-contained bundle with **zero third-party `node_modules` dependencies** and installs **pure POSIX `/bin/sh` Git hooks** into your repositories. Once installed, your Git safety guards run with zero external runtime overhead.

### 2. TypeScript DSL — strongly typed, statically parsed
Instead of brittle YAML or JSON manifests, Vasco lets you declare your workspace, repositories, and specification metadata in ordinary TypeScript (`defineWorkspace`, `defineProject`, `defineSpecConfig`, `defineSpecChange`):

- **Real IDE & compiler help**: autocomplete, hover JSDoc, refactoring, and an auto-synced `ProjectId` union (`project-defs/index.ts`) that catches invalid project references at compile time.
- **No arbitrary code execution**: Vasco parses your `.ts` contracts statically from the AST as pure data—never `eval`ing or running user code during `vasco validate`, `vasco setup`, or CI checks.
- **Self-repairing diagnostics**: closed-schema validation catches unknown keys, suggests closest typos (`didYouMean`), reports exact `file#field` paths, and automatically redacts accidental secrets or tokens.

```ts
// project-defs/api/project.ts
import { defineProject } from "../../schema/vasco-dsl/contracts.ts";

export const project = defineProject({
  kind: "external",
  repo: "git@github.com:org/api.git",
  defaultBranch: "main",
});
```

If an agent or human writes `defaultBrnch: "main"`, `vasco validate` returns a deterministic, single-turn fix:

```text
[UNKNOWN_KEY] project-defs/api/project.ts#defaultBrnch
  message:  Undeclared property on closed contract object.
  got:      "defaultBrnch"
  expected: keys in ["kind", "repo", "defaultBranch"]
  suggest:  defaultBranch
  fix:      Rename "defaultBrnch" to "defaultBranch" or remove it.
```

See the full walkthrough and specification in [`docs/ai-ts-dsl-spec.md`](docs/ai-ts-dsl-spec.md).

### 3. Vendor-neutral across AI coding agents
Vasco refuses to lock your team into a single AI vendor. Safety and workspace discovery work across **Claude Code, Codex, Antigravity, Cursor, OpenCode, Gemini CLI, Grok Build**, and ordinary human shell sessions because enforcement is layered from the bottom up:

1. **Git layer (universal)**: pure POSIX `/bin/sh` hooks (`pre-commit`, `reference-transaction`, `pre-push`) protect every checkout regardless of which agent, IDE, or shell invokes `git`.
2. **CLI & JSON contract**: predictable commands with `--format=json` and structured exit codes that any agent or script can call directly.
3. **Portable conventions & optional native hooks**: standard `AGENTS.md` / `SKILL.md` skills for every agent, plus optional `PreToolUse` / `SessionStart` adapters where a harness supports them.

See [`docs/contracts/agent-runtimes.md`](docs/contracts/agent-runtimes.md).

### 4. Nix-first
Vasco treats **Nix** as a first-class foundation:

- **Reproducible by default**: pinned Flake outputs (`packages.default`, `devShells.default`, `packages.bun`) ensure every developer machine, CI runner, and headless agent host runs the exact same toolchain with zero drift.
- **Hardened wrapper**: the Nix package isolates startup from untrusted repo `.env`, `bunfig.toml`, and `BUN_OPTIONS`.
- **Standalone binaries when Nix isn't present**: tagged releases publish prebuilt Linux (`x86_64`, `arm64`) and macOS (`arm64`, `x86_64`) standalone binaries with `SHA256SUMS.txt`, alongside drop-in GitHub Actions and GitLab CI templates (`examples/ci-templates/`) so teams can run `vasco spec check --base=...` and automated PR/MR `vasco spec diff --format=markdown` comments without installing Nix or Vasco locally. See [`docs/ci-integration.md`](docs/ci-integration.md).

### 5. Plugins & composable ecosystem
Vasco stays intentionally slim so it fits naturally inside larger engineering stacks:

| Component | Role |
|---|---|
| `vasco` CLI | Multi-repo registry, Git guards, cross-repo worktrees & GC, Git-backed specifications, contract validation |
| `plugins/vasco-core` | Reusable agent skills (`project`, `repo-bootstrap`, `repo-toolchain-migrate`, `verify-change`) packaged for `.claude-plugin/` and `.codex-plugin/` |
| `plugins/vasco-hooks` | Early defense-in-depth `PreToolUse` and `SessionStart` hooks that block unsafe commands before they even reach Git |
| `plugins/vasco-spec` | Portable spec authoring and brownfield migration skills |
| `examples/`, `conventions/` | CI-verified reference repositories and reusable engineering conventions |
| `src/dsl/` | Reusable zero-dependency TypeScript DSL & diagnostic toolkit that consuming workspaces can mirror directly with zero package-manager overhead |

Because Vasco never takes over chat history, agent orchestration, cloud provisioning, or build graphs, it pairs cleanly with NixOS host fleets, external orchestrators, and custom repository schemas. See [`docs/plugins-and-ecosystem.md`](docs/plugins-and-ecosystem.md).

## Quick start

### Install or run with Nix (recommended)

```bash
# Run directly from the flake
nix run github:dravengarden/vasco -- doctor

# Build the hardened Nix package
nix build github:dravengarden/vasco#default

# Build a standalone x86_64-linux binary for non-Nix servers
nix build github:dravengarden/vasco#standalone
```

### Daily workspace workflow

```bash
# 1. Inspect workspace root discovery and environment health
vasco doctor

# 2. Validate TypeScript contracts and ProjectId index parity (read-only)
vasco validate --format=json

# 3. Clone missing repositories and install POSIX Git safety guards
vasco setup

# 4. Create an isolated task worktree for a registered project
vasco worktree create feat-auth --project api

# 5. Clean up stale worktrees safely across all repositories
vasco worktree gc
```

For a step-by-step zero-background tutorial, read [`docs/getting-started.md`](docs/getting-started.md).

## Workspace layout

```text
my-workspace/
├── vasco.config.ts               # Workspace identity & active agent runtimes
├── project-defs/
│   ├── index.ts                  # Auto-generated ProjectId union (drift-checked)
│   └── <name>/project.ts         # External repo or subdirectory project definition
├── projects/<name>/              # Clean primary checkouts guarded by Git hooks
└── schema/vasco-dsl/             # Local mirror of Vasco src/dsl/
```

## CLI reference

| Command | Purpose |
|---|---|
| `vasco doctor [--format=json]` | Check workspace root discovery, config format, and toolchain health |
| `vasco validate [--typecheck] [--format=json]` | Statically validate contracts, `ProjectId` index parity, and symlink containment |
| `vasco setup [--only=a,b] [--no-guards]` | Clone missing external projects and install POSIX Git safety hooks |
| `vasco guard install\|status\|remove [--only=a,b]` | Manage `pre-commit`, `reference-transaction`, and `pre-push` Git guards |
| `vasco project list\|path\|add\|update\|rm\|sync-index` | Register repositories, resolve paths, and safely fast-forward primary checkouts |
| `vasco worktree create\|list\|remove\|gc` | Create, inspect, and conservatively garbage-collect worktrees across all repos |
| `vasco spec <command>` | Author and verify Living Specs, requirement deltas, approvals, and Git-backed history |
| `vasco hook pre-tool-use [--policy=combined\|git\|worktree]` | Run fail-closed `PreToolUse` safety checks for hook-capable agent harnesses |
| `vasco version [--format=json]` | Print CLI version, build revision, and runtime metadata |

## Spec-driven development and examples

Use `vasco spec init` in any Git repository, including a single repository
outside a Vasco workspace. Living Specs describe current requirements;
active change packages describe proposed deltas. The canonical workflow is
`vasco spec` and the [SDD guide](docs/design/spec-driven-development.md).

Pin Vasco by revision. Check the `features` array in `vasco version --format=json`
for the names you need, such as `spec` for specification workflows.
The wrapped bundle and source checkout also
report `"examples"` and absolute `paths.examples` / `paths.conventions`
when both directories are present. Standalone distributions without them omit
the feature and paths.

Explore the [five verified examples](examples/README.md) and
[safe exemplar borrowing conventions](conventions/exemplars.md) before
scaffolding or migrating a repository. Use the interactive `repo-bootstrap`
or `repo-toolchain-migrate` skill for a scoped, approved engineering plan.

## Development

```bash
nix develop -c just verify      # format, lint, skills, typecheck, tests, docs, examples, site
nix develop -c just build       # build local ./bin/vasco wrapper
nix flake check                # example shells and offline Rust gates
nix build .#default             # Nix package + hostile-environment isolation check
nix build .#standalone          # standalone x86_64-linux binary
```

## Documentation

- [Getting Started](docs/getting-started.md) — zero-background walkthrough from Nix setup to multi-agent daily use
- [TypeScript DSL Guide & Spec](docs/ai-ts-dsl-spec.md) — why TypeScript, how static AST parsing works, and diagnostic rules
- [Plugins & Ecosystem](docs/plugins-and-ecosystem.md) — `vasco-core`, `vasco-hooks`, harness integration, and composing with larger stacks
- [Architecture](docs/architecture.md) — module boundaries, Nix packaging, and consumer mirror model
- [Agent Runtimes](docs/contracts/agent-runtimes.md) — vendor-neutral support across coding agents
- [Normative Requirements](docs/contracts/requirements.md) — core scope boundaries and invariants
- [Documentation Index](docs/INDEX.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

## License

[Apache License 2.0](LICENSE)

### Retired workspace forms

Vasco installs only the `vasco` executable and reads only `vasco.config.ts`,
TypeScript project manifests under `project-defs/`, the `vasco-dsl` helper
import paths and the `VASCO_ROOT`, `VASCO_WORKTREE_ROOT` and
`VASCO_SESSION_WORKTREE_ROOT` variables. Retired Lattice/Lasso config files,
TOML manifests, and retired `LATTICE_*`, `LASSO_*` or host-prefixed root variables fail
closed with `RETIRED_SELECTOR` instead of being read; a retired variable is
ignored when its `VASCO_*` counterpart is set. Optional agent hooks use the
public Vasco configuration and environment.
