---
description: Review code and design using scoped judgment and deterministic verification evidence.
category: workflow
status: current
---

# Review convention

Follow the owning repository's guidance. Deterministic gates run before
review; review adds scoped judgment and never replaces a failing or missing
gate. Review only the requested diff, preserve unrelated dirty changes, cite
concrete file locations, and ignore style preferences enforced mechanically.

A reviewer runs read-only. Review should be reproducible from the requested
diff, relevant tracked guidance, and executable evidence, not a verdict
retained from an earlier review.

## Code review

Prioritize correctness, security, behavioral regressions and missing
high-value tests. Trace affected execution paths. Do not edit files or rerun
broad implementation work. If no material finding exists, say so and name
any untested boundary.

## Design review

Compare the change with repository guidance, durable specifications, and the
stated acceptance outcome. Prefer native tool capabilities over duplicated
policy or execution state. Justify the extension boundary and identify
conditions under which it can be removed. Check compatibility, rollout
ordering, rollback, failure modes, and whether documentation matches
behavior. Do not turn optional improvements into blockers.
