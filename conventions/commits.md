---
description: Write concise commit messages and structured specification trailers.
category: governance
status: current
---

# Commit messages

## Per project

Each project repo may have its own commit conventions. When working inside a checkout,
defer to the project's own `AGENTS.md` if it specifies something.
Otherwise, fall back to the rules below.

## Default rules

- Subject line ≤ 72 chars, imperative mood ("add foo", not "added foo")
- Body explains _why_, not _what_. Diff shows what.

## Spec trailers

`Vasco-Closed:`, `Vasco-Sync:`, and `Vasco-Editorial:` must appear in the
same final contiguous trailer paragraph as any other commit trailers, such as
`Co-Authored-By:`. Do not separate these trailers with a blank line:
`git interpret-trailers --parse` only reads the final trailer paragraph.

## Workspace registry commits

Workspace registry commits can follow a `<area>: <verb>` form:

- `registry: validate per-project manifests`
- `checkout: create ordinary clone during setup`
- `docs: clarify worktree ownership`
- `projects: register new-service`
