---
name: repo-toolchain-migrate
description: Interactively audit and incrementally improve an existing repository's engineering toolchain, filling missing quality checks in an isolated worktree without replacing equivalent tools.
---

# Migrate an existing repository's toolchain

Use for brownfield engineering onboarding, not greenfield scaffolding
(`repo-bootstrap`), registry changes (`/project`), or documenting existing
behavior (`spec-migrate`).

## 1. Read-only audit, then bounded interview

First inspect Git status, owning `AGENTS.md`, tracked manifests and locks,
dev shell, task runner, CI, formatter, linter, type/build checks, test
commands and existing SDD configuration. Do not edit, install, or run
reference scripts during the audit. Summarize existing tools and uncovered
check categories. An equivalent gate (for example Biome for formatting and
linting) is not a gap: never silently replace it with a different tool.

Ask one round of 3–5 load-bearing choices, with recommended defaults, only
where the audit has not already answered them:

- Scope/topology and languages to migrate (default: existing repository
  structure); default shell and tools to retain.
- Missing checks to add and gate strictness (default: fill gaps only).
- Built-in exemplar (default: matching example from
  `vasco version --format=json` / `paths.examples` and `paths.conventions`)
  or optional user-named reference. Follow
  [exemplar borrowing](references/exemplar-borrowing.md).
- Baseline ratchet for existing violations (default: prevent regressions
  while keeping existing failures visible); optional SDD adoption.

## 2. Versioned plan and explicit approval

Present **Plan v1** in conversation: audit results, gap table, retained
tools, exact new files and changes, base branch, ordered small commits,
baseline/ratchet, migration risks, rollback, and executable gate. Revise as
Plan v2, Plan v3, etc. in response to feedback; bind approval to the latest
revision only.

If SDD is already established and the user opts in to a durable draft,
create the isolated worktree from the agreed base (Phase 3) before writing
the draft with `vasco spec new <slug> --kind=ops`. Require explicit
confirmation before writing any reference-derived plan into a potentially
public repository's `specs/changes/`. If the user explicitly requests a standalone plan file, use only
`mktemp -d "${TMPDIR:-/tmp}/vasco-plan-XXXXXX"` and delete that directory
when done; never write into `.git/`.

Do not start implementation until explicit approval of the latest plan.
For SDD, obtain and commit the exact digest-bound approval via the `spec`
skill. Never self-approve or silently expand the scope.

## 3. Isolated and incremental execution

Fetch the default branch without changing the target's stable checkout.
Resolve the base from `origin/HEAD` (symbolic remote default); otherwise
use the registered `defaultBranch` if applicable. Fall back to `HEAD` when
there is no usable remote default; report the chosen base and commit SHA
and do not claim remote freshness when unavailable. Create a dedicated
branch and isolated Git worktree from that base, preserving any dirty
original checkout (or reuse the worktree selected for the SDD draft).

Run the existing gates to record the baseline. Work in small stages, each
with its own verification and clean, revertible commit:

1. Pin or complete the dev shell using the existing ecosystem. For Nix
   exemplars, copy using `cp -R --no-preserve=mode`.
2. Fill only missing check categories. Preserve existing equivalent tools,
   lockfiles and CI behavior unless the approved plan explicitly migrates
   them.
3. Introduce a baseline ratchet where legacy violations make a strict gate
   impossible: record the existing violations, fail new violations, and
   reduce the baseline monotonically. Do not blanket-ignore files, lower
   existing coverage or report a failing baseline as green.
4. Add or extend discoverable task recipes, tests and thin `AGENTS.md`;
   wire the aggregate gate into existing CI without dropping checks.

If new evidence requires a materially different migration or destructive
cutover, return to Phase 2 and seek approval of the revised plan before
continuing.

## 4. Verify and hand off

Execute retained and new gates in the isolated worktree, including the
aggregate gate and spec checks where configured. Close any approved
ops change using the `spec` skill's checkpoint, trailer and verification
workflow. Report baseline vs current violations, test results, commit SHAs,
and anything unverified. Leave the
stable checkout unchanged and give the worktree/branch for integration.
Delete temporary plan files. Do not push or delete worktrees without
authorization. Hand off optional documentation migration to `spec-migrate`
or registration to `/project`; neither is an implicit side effect.
