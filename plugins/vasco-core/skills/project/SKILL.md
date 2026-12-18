---
name: project
description: Register, update, or remove a project in vasco.config.ts and manage its stable checkout. Use when registering, updating, or retiring a repository.
disable-model-invocation: true
---

# Manage a registered project

Use `vasco project --help` as the exact CLI contract.

## Register a project

1. Confirm the lowercase slug, concise single-line description, and (for clones)
   remote URL; verify no collision with `vasco project list --all --format=json`.
2. Run `vasco project add --project="$NAME" --source=clone --repo-url="$URL" --description="$DESC"`
   (or `--source=inline` for a workspace-tracked directory, plus optional `--path` / `--tag`).
3. To clone a registered repository, reconcile `.gitignore`, and install Git guards, run
   `vasco setup --only="$NAME"`; omit this for a registry-only add.
4. Run `vasco validate` and the workspace's owning registry gate. Do not modify
   a third-party repository merely to satisfy workspace conventions.

## Inspect coverage and paths

Run `vasco context --format=json` to inspect selection, external overlays,
read-only boundaries, and unverifiable projects; use `vasco project path "$NAME"`
for exact checkout resolution.

## Update stable checkouts

Run `vasco project update --all-projects` (or `--project="$NAME"`). Dirty,
detached, read-only, or wrong-branch checkouts are reported and left untouched.

## Remove a project

Confirm there are no active worktrees or workspace references, then run
`vasco project rm --project="$NAME" --yes`. Never delete external remotes or
uncommitted local work without explicit approval.
