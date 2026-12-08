---
name: verify-change
description: Verify workspace core changes, coordinated changes spanning multiple registered repositories, or closure of a durable work item with each owner's deterministic quality gate and risk-proportional review. For an ordinary single-project change, follow that project's nearest guidance directly.
---

# Verify change

Treat command evidence as the deterministic gate and review as independent
judgment. A stored status, plan checkbox, or archive action is never proof.

## Establish scope

1. Use this skill for workspace core changes, multi-repository changes, or
   durable work-item closure. For an ordinary single-project change, follow
   that project's nearest `AGENTS.md` directly.
2. Inspect the diff, identify every owning repository, preserve unrelated dirty
   changes, and verify each repository independently.
3. Classify risk using `references/risk.md` and the owning repository's review
   risk guidance.

## Run deterministic gates

Run the project-owned contract in this order:

1. Exact command documented in the nearest `AGENTS.md`.
2. `just verify` or `just check`.
3. Targeted native build, lint, and test commands when no aggregate recipe exists.

Run commands in the isolated worktree containing the diff, never in the stable
checkout. Do not accept a missing or skipped gate as success.

## Review proportionally

- **Low risk**: inspect the complete diff and targeted test evidence in the
  current session.
- **Medium / routine risk**: run the full gate plus an independent read-only
  review via the active runtime's native review surface or Cowboy managed review.
- **High risk**: after deterministic gates pass, request focused independent
  cross-vendor review citing concrete risks and source locations.

## Report

State repositories verified, commands run and outcomes, live checks performed,
review findings resolved or remaining, and any unverified boundary.
