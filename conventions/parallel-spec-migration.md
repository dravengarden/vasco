---
description: Partition parallel spec migration batches safely when multiple agents migrate one repository.
category: documentation
status: current
---

# Parallel spec migration

## Partition ownership before editing

- Inventory existing documentation, requirements, tests and area globs.
  Assign disjoint source areas and spec directories; shared contracts get
  one owner, with other agents linking rather than duplicating them.
- Allocate distinct `req-<prefix>*` namespaces per batch: for example,
  `req-a1xxxx` and `req-b2xxxx` (six Crockford Base32 characters total,
  excluding the prefix `req-`). Check existing IDs and aliases before
  allocating; preserve existing IDs regardless of namespace.
- Each agent edits only its owned area entries in `specs/vasco-spec.ts`.
  Coordinate shared config, ADRs, and cross-area moves with one integrator.
  Leave unvetted areas at `requireSpec: false`.

## Evidence and merge protocol

1. Work in separate Git worktrees. Audit live code and tests before moving
   legacy requirements; follow [doc-vs-code triage](doc-vs-code-triage.md).
2. Preflight proposed anchors with `vasco spec check-anchors <anchor...>`;
   run native tests and `vasco spec check --strict` in each batch.
3. Preserve aliases and pointers to migrated contracts. Avoid rewriting
   other agents' files or regenerating shared navigation in every batch.
4. Integrate one batch at a time. Resolve config conflicts by retaining
   each owned entry; check for overlapping globs, duplicate IDs and
   unresolved references across the combined tree.
5. Regenerate marker-managed navigation deterministically with
   `vasco fix --only=index` on merge; maintain hand-authored indexes by hand.
   Inspect the resulting diff, then run `vasco check --strict` and
   `vasco spec audit` on the combined tree before enabling new enforcement.

A green batch is not proof of a green merge. Commit the integrated index
and re-run the owning repository's full native gate.
