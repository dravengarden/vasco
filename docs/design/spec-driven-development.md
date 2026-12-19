---
description: Vasco's spec-driven development contracts, Git-backed change lifecycle, and portable integration.
---

# Vasco spec-driven development (SDD)

Vasco owns the portable specification engine, static contracts, Git archive
and deterministic validation. Coding agents, editors, and orchestrators own
live task state, review presentation, annotations, and execution. No
runtime-specific workflow or UI is part of the specification format.

The specification engine's Living Specs for
[core and lifecycle](../../specs/domains/spec-engine/core-and-lifecycle.md) and
[validation and barriers](../../specs/domains/spec-engine/validation-and-barriers.md)
are the canonical normative contracts for this design. This page explains
their intent and adoption rather than duplicating their rules.

## Motivation

- **Living truth, not dated plans:** Living Specs describe effective
  requirements. Active change packages describe proposed deltas. Closed
  changes live in Git history instead of accumulating stale archive folders.
- **Small changes stay small:** edit Living Specs directly on your branch
  alongside code and tests, then review net requirement deltas with
  `vasco spec diff --base=<ref>`. Use optional change packages only when
  multi-PR or cross-repo pre-code alignment is genuinely needed. There are no
  blocking edit hooks.
- **Portable data:** one canonical Markdown source enables human review and
  presentation across tools and languages.
- **Minimal dependencies:** a static DSL and a pure evaluator let external
  readers share the live CLI's model without duplicating validators.
- **Versioned API:** consumers discover capabilities through version JSON
  and use the stable [API contract](../../specs/domains/cli-api.md).

## Repository layout

```text
<repo>/
└── specs/
    ├── vasco-spec.ts       # Optional area, kind, visibility and bloat configuration
    ├── README.md           # Thin map to current truth
    ├── architecture/
    │   └── transport.md
    ├── domains/
    │   └── core.md
    ├── ui/                 # Optional, like any other area
    ├── decisions/
    │   └── adr-a1b2c3-static-contracts.md
    └── changes/
        └── chg-k9m2p4-add-retry-budget/
            ├── spec.md     # Reviewable Markdown delta
            ├── spec.ts     # Inert TS metadata
            └── evidence/   # Optional test or design evidence
```

Single-repo adoption can be zero-config. A monorepo keeps a single spec tree
with area-specific path globs. A multi-repo workspace keeps each repository's
specs at that repository's Git root. A registered child checkout can resolve
cross-repo references through the parent workspace's registry; a standalone
checkout without that context reports unchecked references rather than
consulting an unrelated ambient workspace.

## Configuration and change kinds

The optional `specs/vasco-spec.ts` maps product areas to their owning
Living Specs. For example:

```ts
import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    transport: {
      paths: ["src/transport/**"],
      specs: ["specs/architecture/transport.md"],
      requireSpec: false,
    },
  },
  bloatLimits: { maxLines: 300, maxReqs: 25 },
});
```

The helper import is parsed statically and does not require installing a
package. For compiler integration, consumers may mirror `src/dsl/` at a
pinned revision and map the import to that local mirror. See
[the DSL spec](../ai-ts-dsl-spec.md).

Areas describe which product modules a change affects; kinds describe the
nature of the work. For example, a feature and a bug can share the transport
area without sharing the same review template. Start with the built-in kinds
and add custom templates only when the repository needs them.
The [DSL contracts](../../specs/domains/dsl-contracts.md) define the metadata
shape; the engine's
[core and lifecycle](../../specs/domains/spec-engine/core-and-lifecycle.md) and
[validation and barriers](../../specs/domains/spec-engine/validation-and-barriers.md)
contracts define its lifecycle and validation meaning.

## Requirements, deltas and verification

A Living Spec is organized around stable requirements rather than growing
into a chronological log. A change package proposes additions, modifications
and removals against that truth. It carries test or other evidence alongside
the proposed behavior, so reviewers can understand what will be verified.

The [transport example](../../examples/spec-lifecycle/specs/architecture/transport.md)
shows a living requirement with a legacy alias and real test anchor.
Its [draft change](../../examples/spec-lifecycle/specs/changes/chg-k9m2p4-add-retry-budget/spec.md)
illustrates a change delta. Normative heading syntax and baseline semantics
live in the [core and lifecycle contract](../../specs/domains/spec-engine/core-and-lifecycle.md).
Reference and anchor rules live in
[validation and barriers](../../specs/domains/spec-engine/validation-and-barriers.md).

## Branch-native diffs and optional proposals

The primary workflow is Living-Spec-First and branch-native:

1. Edit the owning Living Spec directly on your branch alongside code and
   tests (no `chg-*` package or per-commit trailers required).
2. Inspect requirement-level changes, the anchor-invariant `contractDigest`,
   and bidirectional co-mutation review flags with
   `vasco spec diff --base=origin/main` (or `--format=markdown` in PR/MR CI).
3. Validate the net range with `vasco spec check --base=origin/main --strict`
   (fully compatible with Squash & Merge, Rebase, and Merge Commits).
4. Review and approve through your Forge's `CODEOWNERS` and PR/MR workflow
   (or external orchestrator control plane).
5. When multi-PR or cross-repo pre-code coordination is needed, draft an
   optional proposal under `specs/changes/` with `vasco spec new`. Remove it
   once delivered, or abandon it cleanly with `vasco spec drop <chg-id>`
   (`Vasco-Dropped:`). Legacy `Vasco-Closed:` commits remain inspectable via
   read-only `vasco spec history <chg-id>`.

The [core and lifecycle contract](../../specs/domains/spec-engine/core-and-lifecycle.md)
and [range diff and drop contract](../../specs/domains/spec-engine/range-diff-and-drop.md)
define digest computation, requirement diffing, co-mutation flags, non-shipped
drops, and read-only historical archive lookup.

## Check, audit and maintenance

Use `vasco spec context` to find the governing requirements before editing,
`vasco spec diff --base=<ref>` for net contract review, and
`vasco spec check --base=<ref> --strict` for range-native validation.
Periodically run `spec audit` to identify verification gaps, oversized specs
and stale drafts. Audit is a prompt for maintenance, not a garbage collector
or a reason to grow another state database.

Adopt the spec gate alongside the repository's ordinary tests. Start with
read-only checks and tighten area coverage once the Living Specs are
established. The engine's exact diagnostics, thresholds and reference checks
are specified in [validation and barriers](../../specs/domains/spec-engine/validation-and-barriers.md).

## Read-only integration boundary

External readers can use the pre-read JSON bundle evaluated by
`vasco spec eval-bundle --stdin` without a local checkout. This enables
review and presentation surfaces that do not own file writes. Feedback
and review refer to the canonical Markdown; translations can aid
understanding without becoming a second approval surface.

See [core and lifecycle](../../specs/domains/spec-engine/core-and-lifecycle.md)
for the bundle contract,
[validation and barriers](../../specs/domains/spec-engine/validation-and-barriers.md)
for the live reader invariants, the [parser isolation decision](../../specs/decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md)
for the document/spec boundary, and [CLI API](../../specs/domains/cli-api.md)
for the wire contract. Discover current commands and flags with
`vasco spec --help` or `vasco schema spec --format=human`.

## Adoption and tested examples

Use the `spec` skill for day-to-day changes and `spec-migrate` for staged
adoption into an existing repository: inventory existing guidance, migrate
living requirements with real tests, retain runbooks in docs, and tighten
areas and CI incrementally. Locate the built-in knowledge base via
`vasco version --format=json` and its optional `paths.examples`.

The [spec lifecycle example](../../examples/spec-lifecycle/README.md)
shows an ADR, a living requirement with a legacy alias, and a valid draft
with a requirement-level test anchor. See all
[five examples](../../examples/README.md) for repository layout patterns.
