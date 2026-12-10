---
description: Vasco's spec-driven development contracts, Git-backed change lifecycle, and portable integration.
---

# Vasco spec-driven development (SDD)

Vasco owns the portable specification engine, static contracts, Git archive
and deterministic validation. Coding agents, editors, and orchestrators own
live task state, review presentation, annotations, and execution. No
runtime-specific workflow or UI is part of the specification format.

## Motivation and invariants

- **Living truth, not dated plans:** Living Specs describe effective
  requirements. Active change packages describe proposed deltas. Closed
  changes live in Git history instead of accumulating stale archive folders.
- **Small changes stay small:** fix against an existing requirement directly
  when appropriate. Use scoped change packages and explicit approvals when
  behavior or architecture changes. There are no blocking edit hooks.
- **Portable data:** Markdown is the canonical English source of truth.
  Optional translations are presentation-only and must not become another
  specification or approval authority.
- **Minimal dependencies:** `src/dsl/` is self-contained, zero-dependency and
  statically parsed. `src/spec/` owns the spec engine; a pure bundle entrypoint
  shares its parser, digest and validator with the live CLI.
- **Versioned API:** consumers use `vasco version --format=json` and check
  `api_version: 3` and `spec-v1`. Repository spec configuration is separate
  from the closed workspace contract `vasco.config.ts`.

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
      requireSpec: true,
    },
  },
  bloatLimits: { maxLines: 300, maxReqs: 25 },
});
```

The helper import is parsed statically and does not require installing a
package. For compiler integration, consumers may mirror `src/dsl/` at a
pinned revision and map the import to that local mirror. See
[the DSL spec](../ai-ts-dsl-spec.md).

Areas (including UI) and change kinds are orthogonal. Built-in kinds:

| Kind | Purpose | Template sections | Living Spec delta on close |
|---|---|---|---|
| `feature` | New or changed behavior | Goal, Delta, Verification | Required |
| `bug` | Complex defect | Symptom & Reproduction, Root Cause, Fix & Regression Guard, Delta, Verification | Optional |
| `architecture` | Boundaries, decisions, migrations | Context, Options & Trade-offs, Decision & Invariants, Migration / Compatibility, Delta, Verification | Required |
| `ops` | Operations and tooling changes | Blast Radius, Pre-Flight Checks, Execution / Cutover Plan, Rollback Plan, Post-Deploy Receipt, Verification | Optional |
| `other` | Audits, experiments, other scoped work | Background / Goal, Done Criteria | Optional |

The optional `kinds` map can register a custom kind or override a built-in
with a repo-relative Markdown template, `requireApproval`, and
`requireLivingSpecDelta`. Approval is required by default. The
`requireSpec` area setting warns on multi-file or contract changes without a
matching active change. Adopt it per area after Living Specs are established.

`src/dsl/spec-contracts.ts` is the source of truth for schema fields. A
change package's `spec.ts` declares its version, stable `chg-` ID, title,
kind, areas, target paths, optional refs, and UTC creation timestamp.
`approved` and `amendments` are receipts, not mutable workflow status.

## Requirements, deltas and verification

Living Specs use ordinary Markdown with stable six-symbol lowercase
Crockford Base32 requirement IDs (no i/l/o/u). An existing requirement
identifier can remain searchable as a parenthesized legacy alias:

```markdown
# Transport

### req-a1b2c3 (RFC-001): No retry after success

A successful response does not require a retry.

- Verified-by: `test:tests/transport.test.ts::does not retry success`
```

The requirement parser ignores examples inside fenced/indented code, HTML
blocks and non-normative nested headings. Use `vasco spec query RFC-001` to
look up a legacy alias.

A change's Markdown declares normative deltas:

- `### ADDED req-<6char>: <title>`
- `### MODIFIED req-<6char> @ sha256:<12-hex>: <title>`
- `### REMOVED req-<6char> @ sha256:<12-hex>: <title>`

`vasco spec delta-init` stamps the baseline hash of each committed
requirement block. Both check and close compare baselines against committed
`HEAD:` Living Specs, not the already-edited working tree. If another
change updates that requirement and is merged, the outdated baseline fails
closed. While HEAD matches, the working tree may contain the original
requirement or the exact integrated delta. A new ID must not exist in HEAD
or be claimed by another active addition.

Put requirement-level `Verified-by:` anchors inside the requirement or
ADDED/MODIFIED block, not only in the change-level Verification section:

| Anchor | Static validation |
|---|---|
| `test:<identity>` or `test:<path>::<test-name>` | Resolve a real non-ignored test declaration by identity, optionally with file hint |
| `story:<path>::<export>` | Resolve an exported story |
| `check:<recipe>` | Resolve a justfile recipe, package script, or configured check target |
| `manual:<note>` | Non-empty note for explicit human verification |

File-hinted tests moved to a unique new location produce a warning;
`vasco spec check --fix-anchors` repairs the hint. Missing or ambiguous
symbols are errors. Static resolution does not prove a test passed: run the
owning repository's actual quality gate. Never fabricate a test anchor or
mark an untested requirement as verified.

Refs identify local active/closed change IDs or ADRs, optionally prefixed
with a registered project identifier (e.g. `core:adr-a1b2c3`). Closed changes
are resolved through structured Git trailers.

## Approval digest and lifecycle

One canonicalizer (`src/spec/digest.ts`) serves both CLI and pure readers.

1. Decode Markdown as strict UTF-8, strip one leading BOM, convert CRLF/CR
   to LF, strip trailing ASCII spaces and tabs from each line, and normalize
   trailing newlines to exactly one LF. Preserve all other code points.
2. Encode canonical JSON with ordered fields `id`, `kind`, `areas`, `targets`,
   `refs` (each array sorted; missing refs treated as empty).
3. Hash `"vasco-spec-v1\0" + canonicalMetaJson + "\0" + normalizedMarkdown`
   with SHA-256, returned as `sha256:<64-hex>`.

Approval records the reviewed digest, exact Markdown Git blob OID, UTC
timestamp and approver identity. Approve only the digest actually reviewed
and explicitly authorized by the user. State is derived:

- **Draft**: no approval receipt.
- **Approved**: receipt matches the canonical digest and no later amendment
  supersedes it.
- **Amended**: changed governance or Markdown invalidates the digest, or an
  amendment at or after the approval timestamp supersedes the receipt.

`vasco spec amend` records intent without approving. Never auto-supply the
latest digest on a user's behalf.

Every kind, including approval-exempt kinds, requires a committed pre-close
checkpoint:

1. Draft with `vasco spec new`, review the proposal and use
   `vasco spec approve <chg-id> --digest=<approved-digest>` when required.
2. Commit the package, including any approval receipt. Its files must match
   HEAD at close. Verify the implementation, required targets, and deltas.
3. Run `vasco spec close <chg-id>` (with `--apply` for mechanical delta
   integration). It validates the checkpoint, required/current approval,
   committed baselines, working-tree integration and anchors, then removes
   the package. Do not commit Living Spec deltas before close.
4. Commit integration and deletion with the emitted
   `Vasco-Closed: chg-<6char>` trailer. Verify the closing commit with
   `vasco spec check-diff`. For closing commit C, the retained first parent
   C^1 must hold the package and any required valid approval.
5. `vasco spec history <chg-id>` locates C by structured trailer and reads
   C^1. Never squash away the checkpoint and closing commit; merge or use a
   commit-preserving rebase. Do not create a working-tree spec archive.

## Check, audit and write barrier

`vasco spec check` validates static schema, unique IDs, references, delta
baselines, conflicts, and verification anchors. Hard errors fail the check;
warnings fail only with `--strict`. Warnings include unchecked cross-repo
refs in standalone worktrees, relocated test hints, overlapping changes,
missing area specs, uncovered required areas, oversized Living Specs and
active changes older than 30 days.

`vasco spec check-diff <base>..HEAD` checks each commit's protected paths
(configured area specs and default Living Spec directories). A change to a
protected spec needs a structured trailer:

- `Vasco-Closed: chg-<6char>` — verify checkpoint, approval when applicable
  and deletion.
- `Vasco-Sync: req-<6char>[, req-...]` — right-sized direct requirement sync.
- `Vasco-Editorial: <reason>` — prose-only clarification or anchor updates.

Nontrivial conflict resolutions in merge commits are subject to the same
check; clean merges do not need synthetic trailers. Trailer discovery uses
Git's structured trailer parsing, not message substring matching.

Index, context and query scan live data; no index JSON is committed.
`vasco spec audit` adds unanchored requirement, manual verification and
major bloat warnings. Minor GC happens at close; periodic major GC splits
oversized specs while preserving IDs and normative meaning, and reviews
stale drafts. Semantic changes and deletion of active packages need user
approval, not automatic garbage collection.

## Read-only integration boundary

External readers may obtain an inert, pre-read JSON bundle and call
`vasco spec eval-bundle --stdin`. Its input contains repo-relative files,
optional HEAD files, closed IDs, workspace reference IDs, blob OIDs,
touched paths and an optional clock. It never invokes Git, opens repository
files, or evaluates user code. The CLI live adapter collects the same data
using contained regular file reads and a hardened Git reader (no optional
locks, network lazy fetching, hooks, or repository filters during reads).

Consumers should pin the source snapshot for display and deliver feedback
against canonical Markdown (including when displaying a translation).
Only an explicit digest-bound approval may affect lifecycle metadata.
Review or presentation surfaces need not write spec files at all; use the
owning repository's agent workflow to apply reviewed edits and the CLI to
validate the resulting history.

## CLI reference

| Command after `vasco spec` | Purpose |
|---|---|
| `init` | Scaffold spec directories and config |
| `new <slug> --kind=<kind>` | Create an active change; supply areas, targets and refs as needed |
| `delta-init <chg-id> <req-id>...` | Stamp committed baseline hashes |
| `index` | List Living Specs and active packages |
| `context <paths...>` | Find governing areas, specs and changes |
| `query <term>` | Find IDs, aliases, titles, areas or anchors |
| `status --json` | Active changes, state, digest and blob OID |
| `approve <chg-id> --digest=<approved-digest>` | Record explicit approval |
| `amend <chg-id> --reason=<why>` | Supersede an approval |
| `close <chg-id> [--apply]` | Check checkpoint and integrate a change |
| `history <chg-id>` | Retrieve the closed package from Git |
| `check [--strict] [--fix-anchors]` | Validate specs and anchors |
| `check-diff <base>..HEAD` | Verify Git write barrier and archives |
| `eval-bundle --stdin` | Pure JSON evaluation |
| `audit` | Inspect stale changes, bloat and verification gaps |

Use `vasco spec --help` for exact flags. Prefer structured JSON for tools
and automation.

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
