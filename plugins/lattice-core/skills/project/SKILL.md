---
name: project
description: Register, update, or remove a project in the Lattice registry (project-defs) and manage its stable checkout. Use when onboarding, syncing, or retiring a repository.
disable-model-invocation: true
---

# Manage a registered project

Use `lattice project --help` as the exact CLI contract.

## Register an external repository

1. Confirm the lowercase slug and remote URL, and verify no collision:
   `lattice project list --format=json` and `test ! -e "project-defs/$NAME"`.
2. Run `lattice project add --project="$NAME" --repo-url="$URL"` (use `--no-clone`
   only for an intentional registry-only add).
3. Install Git safety guards on the new stable checkout:
   `lattice guard install --only="$NAME"`.
4. Run the workspace's owning registry gate. Do not modify a third-party
   repository merely to satisfy workspace conventions.

## Update stable checkouts

Run `lattice project update --all-projects` (or `--project="$NAME"`). Dirty,
detached, or wrong-branch checkouts are reported and left untouched.

## Remove a project

Confirm there are no active worktrees or workspace references, then run
`lattice project rm --project="$NAME" --yes`. Never delete external remotes or
uncommitted local work without explicit approval.
