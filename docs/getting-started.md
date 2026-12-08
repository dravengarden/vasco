# Getting Started with Lattice

New to Lattice? This guide explains what Lattice does, when to use it, and how to
set up a multi-repo workspace in a few minutes—with no prior background
required.

## What Lattice is (in plain English)

If you develop across multiple Git repositories—especially with AI coding
agents like Claude Code, Codex, Antigravity, Cursor, or OpenCode—your machine
quickly turns into a tangle of cloned folders, stale branches, leftover
worktrees, and agent-specific rules.

**Lattice** gives that multi-repo folder a clean, predictable structure:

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

Lattice is designed **Nix-first**. With Nix and Flakes enabled, you do not need
to install Node, npm packages, Python, or Go.

```bash
# Try Lattice immediately without installing globally
nix run github:dravengarden/lattice -- version

# Or build it into ./result/bin/lattice
nix build github:dravengarden/lattice#default
```

On minimal Linux hosts where Nix is not installed, build the standalone binary
once on a Nix machine and copy it over:

```bash
nix build github:dravengarden/lattice#standalone
# Produces ./result/bin/lattice (x86_64-linux glibc binary, no /nix/store links)
```

## Anatomy of a Lattice workspace

A Lattice workspace is just a Git repository containing typed definitions for all
the projects you work on together:

```text
workspace/
├── lattice.config.ts                 # Workspace name and active agent runtimes
├── project-defs/
│   ├── index.ts                    # Generated ProjectId union type
│   ├── api/project.ts              # External repo cloned into projects/api/
│   └── infra/project.ts            # Subdirectory project inside this repo
├── projects/
│   ├── api/                        # Primary checkout (guarded by Git hooks)
│   └── infra/                      # Tracked directly in workspace Git
├── work-items/
│   ├── dsl.ts                      # Typed WorkItem<ProjectId> helper
│   └── active/<id>/item.ts         # Optional durable cross-session handoffs
└── schema/lattice-dsl/               # Mirrored copy of Lattice's src/dsl/
```

### 1. Define the workspace (`lattice.config.ts`)

```ts
import { defineConfig } from "./schema/lattice-dsl/contracts.ts";

export const config = defineConfig({
  workspace: {
    name: "acme-fleet",
  },
  runtimes: ["claude", "codex", "antigravity"],
});
```

### 2. Register projects (`project-defs/<name>/project.ts`)

External repositories are cloned independently into `projects/<name>/`:

```ts
import { defineProject } from "../../schema/lattice-dsl/contracts.ts";

export const project = defineProject({
  kind: "external",
  repo: "git@github.com:acme/api.git",
  defaultBranch: "main",
});
```

Subdirectory projects live directly inside your workspace repository:

```ts
import { defineProject } from "../../schema/lattice-dsl/contracts.ts";

export const project = defineProject({
  kind: "subdir",
  path: "projects/infra",
});
```

### 3. Validate, bootstrap, and fence

```bash
# Check workspace discovery and toolchain
lattice doctor

# Validate all TypeScript contracts statically (no code is executed)
lattice validate --format=json

# Sync project-defs/index.ts so ProjectId matches every registered project
lattice project sync-index

# Clone missing external repos and install pure POSIX /bin/sh Git safety guards
lattice setup
```

After `lattice setup`, every registered primary checkout under `projects/` is
protected by Git hooks (`pre-commit`, `reference-transaction`, `pre-push`). If
any agent or shell tries to commit directly on a stable checkout or push a
stash, Git blocks it immediately with a clear message telling it to use a task
worktree instead.

## Working in isolated worktrees

Create a dedicated branch and worktree for any task—whether for yourself or an
agent session:

```bash
# Create an isolated worktree for project "api"
lattice worktree create fix-rate-limit --project api

# See every active worktree across every registered repository
lattice worktree list

# Preview stale worktree cleanup safely
lattice worktree gc --dry-run

# Apply conservative cleanup (never deletes dirty, unmerged, or active-process worktrees)
lattice worktree gc
```

## Next steps

- Understand the [TypeScript DSL](ai-ts-dsl-spec.md) and why Lattice parses `.ts`
  files without executing user code.
- Explore [Plugins & Ecosystem](plugins-and-ecosystem.md) to connect
  `lattice-core` skills and `lattice-hooks` guardrails to your preferred AI agents.
- Review [Agent Runtimes](contracts/agent-runtimes.md) to see how Lattice stays
  vendor-neutral across coding tools.
