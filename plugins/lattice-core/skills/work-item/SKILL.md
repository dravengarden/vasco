---
name: work-item
description: Decide whether engineering work needs a repository-auditable Lattice work item, then create, resume, block, or close its minimal metadata and recipe artifact. Use only when another runtime/person needs a durable Git handoff, external blocker record, migration plan, or formal decision.
disable-model-invocation: true
---

# Work item

A work item is durable coordination in Git, never an execution engine. Live
goals, plans, sessions, and transcripts stay owned by the active agent runtime
or session control plane.

## Decide whether to persist

Create an item only when the durable Git artifact itself has value:

- Another runtime, person, or future session needs a handoff beyond live state.
- An external blocker must stay visible outside ephemeral runtime sessions.
- A multi-step migration, risky runbook, or formal decision needs a Git record.
- The user explicitly requests an item under `work-items/`.

## Create / Resume / Close

- Inspect: `lattice work-item list --current --format=json`
- Create: `lattice work-item new --id=<id> --title=<outcome> --project=<project> --recipe=<recipe>`
- Validate: `lattice work-item validate`
- Resume: `lattice work-item show <id>` and `lattice work-item path <id>`, then read
  only the relevant durable artifact (`brief.md`, `investigation.md`,
  `findings.md`, `decision.md`, `migration.md`, or `runbook.md`).
- Close: promote lasting decisions into the owning project's docs, verify
  completion with deterministic gates, then run `lattice work-item rm <id> --yes`
  (Git history preserves the prior record; never create `work-items/archive`).
