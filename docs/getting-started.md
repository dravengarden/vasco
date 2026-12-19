---
description: Set up, register, and work safely across Git repositories with Vasco.
---

# Getting Started with Vasco

New to Vasco? This guide explains what Vasco does, when to use it, and how to
set up a multi-repo workspace in a few minutes—with no prior background
required.

## What Vasco is (in plain English)

If you develop across multiple Git repositories—especially with AI coding
agents like Claude Code, Codex, Antigravity, Cursor, or OpenCode—your machine
quickly turns into a tangle of cloned folders, stale branches, leftover
worktrees, and agent-specific rules.

**Vasco** gives that multi-repo folder a clean, predictable structure:

- **One typed directory of your repos**: list every repository in small
  TypeScript files (`project-defs/<name>/project.ts`) instead of ad-hoc scripts
  or fragile YAML.
- **Automatic fences on clean checkouts**: install portable Git hooks so
  neither a human nor a fast-moving AI agent accidentally commits, stashes, or
  force-pushes onto a stable checkout.
- **Fast cross-repo worktrees**: create isolated task worktrees for any project
  and safely garbage-collect hundreds of stale worktrees across all repos in
  seconds.
- **Works with any coding agent**: safety lives in Git hooks and standard CLI
  commands first, plus optional plugins for harnesses that support skills and
  hooks.

## Prerequisites (Nix-first)

Vasco is designed **Nix-first**. With Nix and Flakes enabled, you do not need
to install Node, npm packages, Python, or Go.

```bash
# Try Vasco immediately without installing globally
nix run github:dravengarden/vasco -- version

# Or build it into ./result/bin/vasco
nix build github:dravengarden/vasco#default
```

On machines or CI runners where Nix is not installed, download a prebuilt
standalone binary (`vasco-linux-x64`, `vasco-linux-arm64`,
`vasco-darwin-arm64`, or `vasco-darwin-x64`) with `SHA256SUMS.txt` from GitHub
Releases, or build any target from source with Nix:

```bash
nix build github:dravengarden/vasco#standalone-linux-x64
nix build github:dravengarden/vasco#standalone-linux-arm64
nix build github:dravengarden/vasco#standalone-darwin-arm64
nix build github:dravengarden/vasco#standalone-darwin-x64
```

See [`ci-integration.md`](ci-integration.md) for checksum verification and
zero-Nix GitHub Actions / GitLab CI templates.

## Anatomy of a Vasco workspace

A Vasco workspace is just a Git repository containing typed definitions for all
the projects you work on together:

```text
workspace/
├── vasco.config.ts                 # Workspace name and active agent runtimes
├── project-defs/
│   ├── index.ts                    # Generated ProjectId union type
│   ├── api/project.ts              # External repo cloned into projects/api/
│   └── infra/project.ts            # Subdirectory project inside this repo
├── projects/
│   ├── api/                        # Primary checkout (guarded by Git hooks)
│   └── infra/                      # Tracked directly in workspace Git
└── schema/vasco-dsl/               # Mirrored copy of Vasco's src/dsl/
```

### 1. Define the workspace (`vasco.config.ts`)

```ts
import { defineWorkspace } from "./schema/vasco-dsl/contracts.ts";

export default defineWorkspace({
  version: 1,
  name: "example-workspace",
  runtimes: ["claude", "codex", "antigravity"],
});
```

### 2. Register projects (`project-defs/<name>/project.ts`)

External repositories are cloned independently into `projects/<name>/`:

```ts
import { defineProject } from "../../schema/vasco-dsl/contracts.ts";

export const project = defineProject({
  kind: "external",
  repo: "git@github.com:acme/api.git",
  defaultBranch: "main",
});
```

Subdirectory projects live directly inside your workspace repository:

```ts
import { defineProject } from "../../schema/vasco-dsl/contracts.ts";

export const project = defineProject({
  kind: "subdir",
});
```

### 3. Validate, bootstrap, and fence

```bash
# Check workspace discovery and toolchain
vasco doctor

# Validate all TypeScript contracts statically (no code is executed)
vasco validate --format=json

# Sync project-defs/index.ts so ProjectId matches every registered project
vasco project sync-index

# Clone missing external repos and install pure POSIX /bin/sh Git safety guards
vasco setup
```

After `vasco setup`, every registered primary checkout under `projects/` is
protected by Git hooks (`pre-commit`, `reference-transaction`, `pre-push`). If
any agent or shell tries to commit directly on a stable checkout or push a
stash, Git blocks it immediately with a clear message telling it to use a task
worktree instead.

## Working in isolated worktrees

Create a dedicated branch and worktree for any task—whether for yourself or an
agent session:

```bash
# Create an isolated worktree for project "api"
vasco worktree create fix-rate-limit --project api

# See every active worktree across every registered repository
vasco worktree list

# Preview stale worktree cleanup safely
vasco worktree gc --dry-run

# Apply conservative cleanup (never deletes dirty, unmerged, or active-process worktrees)
vasco worktree gc
```

## Start with a verified example

Pin Vasco by revision and check `vasco version --format=json` for the `spec`
feature. When `examples` is present, the output also includes
`paths.examples` and `paths.conventions`. Use the
[examples](../examples/README.md) to choose a single repository, monorepo, or
multi-repo layout. The source checkout examples work without network clones
of example projects.

Use `repo-bootstrap` for a new repository or `repo-toolchain-migrate` for
incremental tooling adoption. For specifications, run `vasco spec init`
inside the owning Git repository and follow the
[SDD workflow](design/spec-driven-development.md).

## Next steps

- Understand the [TypeScript DSL](ai-ts-dsl-spec.md) and why Vasco parses `.ts`
  files without executing user code.
- Explore [Plugins & Ecosystem](plugins-and-ecosystem.md) to connect
  `vasco-core` skills and `vasco-hooks` guardrails to your preferred AI agents.
- Review [Agent Runtimes](contracts/agent-runtimes.md) to see how Vasco stays
  vendor-neutral across coding tools.
