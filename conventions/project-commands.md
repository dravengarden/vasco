---
description: Discover and run the owning project's native development and verification commands.
category: workflow
status: current
---

# Project-owned commands

A workspace registry identifies repositories; it does not declare their
install, build, lint, test, run, deploy, API, or health commands.

For a registered project, resolve the checkout first:

```bash
checkout="$(vasco project path <name>)"
```

Read the owning repository's nearest `AGENTS.md` before selecting a gate.
Prefer a small project-owned `justfile` (or equivalent native task runner)
with conventional recipes where useful:

- `setup` or `install`
- `build`
- `fmt` (apply formatting) and `format-check` (read-only)
- `lint` and `typecheck` where applicable
- `test`
- `verify` or `check` (aggregate deterministic gate)
- `dev`

These names are conventions, not a registry schema. Keep aggregate checks
non-mutating except for disposable build/test output. Prefer pinned toolchains
and lockfiles; do not replace equivalent tools merely for naming consistency.
Choose a [built-in exemplar](exemplars.md) for new repositories.

Deployment remains with the owning project or host configuration. The
`verify-change` skill selects the documented gate, with targeted native
commands as fallback. A missing aggregate recipe is not a successful skip.
