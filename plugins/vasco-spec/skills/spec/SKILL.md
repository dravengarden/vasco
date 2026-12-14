---
name: spec
description: Right-size specification work, discover living requirements, draft and obtain user approval of scoped changes, and verify and close Git-backed Vasco specs.
---

# Spec-driven development

English Markdown in Git is always the sole source of truth. Users may read
translations or annotate in other languages; map feedback against canonical
English quotes and write all edits in English. Do not maintain translated
spec copies or mirror live agent task state.

Use `vasco version --format=json` (`paths.examples`) for built-in spec examples.
Optionally consult user-named reference repos (tracked blobs at a recorded SHA only).
Follow `paths.conventions` / `exemplars.md`; if paths are absent, never scan arbitrary directories.

## Triage before editing

- **Tier 1 — trivial or existing-contract fix:** fix directly, add regression
  verification and update affected living requirements with a
  `Vasco-Sync: req-<id>` commit trailer. For anchor-only additions
  (`Verified-by:`), use `Vasco-Editorial: <reason>`.
- **Tier 2 — scoped change:** create a package under
  `specs/changes/chg-<id>-<slug>/` with English `spec.md` and static
  `spec.ts`. Obtain user approval, commit the approval checkpoint,
  implement and verify, then run `vasco spec close`.
- **Tier 3 — cross-module architecture:** use an architecture change package
  covering boundaries, alternatives, invariants, migration and compatibility;
  request design review before approval and implementation.

No blocking edit hooks: triage is a workflow decision, not an edit lock.
Use living specs for durable requirements and change packages only for
in-flight changes.

## Choose the workflow

| Work | Action and commit evidence |
|---|---|
| Existing-contract fix | Tier 1. Add a regression test. When syncing wording, commit the changed Living Spec with `Vasco-Sync: req-ab12cd` using the actual ID. |
| Anchor-only edit | Verify the test and use `Vasco-Editorial: refresh anchors`. |
| Migration of existing behavior | Follow spec-migrate. For reviewed, unchanged meaning use `Vasco-Editorial: Initial Living Spec adoption`. Separate any behavior change. |
| New behavior | Tier 2. Draft, obtain digest approval, commit the checkpoint, verify, close and commit the emitted trailer. |
| Architecture change | Tier 3. Review the design and migration in an architecture package before approval and implementation. |

Put all trailers together in the final paragraph after a blank line.
`vasco spec check` inspects the working tree. Two touched source paths or a
registered contract edit in a required area can warn without a matching
active package. `vasco spec check-diff origin/main..HEAD` checks committed
trailers and archives. `vasco spec check --base=origin/main` also considers
area coverage from verified closures or a Sync ID in a surviving area spec
changed in that same commit. Editorial satisfies the write barrier only.
A source-only Sync cannot cover an area. Review each warning before enabling
`--strict` and use the actual branch base.

## Place deltas before close

Use `--target=specs/domains/transport.md` for a Living Spec path and
`--ref=adr-a1b2c3` for an ADR (or a change ID such as `repo:chg-k9m2p4`).
Cite requirement IDs and link background documents in spec.md.

- Declare every target before approval. Create each missing Living Spec by
  hand before close. Update the owning area's `specs` in `specs/vasco-spec.ts`
  if its existing prefixes do not cover the file. An active target can
  justify early registration. Close creates neither files nor registrations.
- `vasco spec close chg-k9m2p4 --apply` appends an outstanding ADDED block
  only with exactly one declared target. Order gives no priority. With zero
  or multiple targets, unresolved placement fails with
  `AMBIGUOUS_DELTA_TARGET`. For multiple targets put the block in exactly
  one, remove `ADDED ` from the heading and preserve ID, alias, title, body
  and anchors. The new ID must be absent from HEAD. See the packaged
  `spec-lifecycle` example.
- For MODIFIED/REMOVED, run `vasco spec delta-init chg-k9m2p4 req-a1b2c3`
  on a fresh draft. It adds the unique HEAD requirement's path and stamps
  the baseline. Edit the generated MODIFIED block, or change the operation
  to REMOVED and drop its body. Apply replaces or removes the matching
  block by ID in that file. Duplicate IDs, stale hashes and conflicting
  local edits require reconciliation.
- Keep integrated blocks uncommitted until close. Exact integrations are
  skipped. Without `--apply`, integrate every delta manually. A successful
  close stages package deletion. Stage the Living Specs too and commit
  with the emitted trailer.

For language-specific test declarations, parameterized tests and recipe
anchors see `authoring-for-agents.md` in `paths.conventions`. Run
`vasco spec check-anchors --all` and the tests themselves. A resolving
anchor proves only that Vasco found its target.

## Choose a kind

- `feature`: new capabilities or changed behavior; living spec delta.
- `bug`: complex defect, reproduction, cause, fix and regression guard.
- `architecture`: boundaries, protocols, migrations and decisions.
- `ops`: blast radius, pre-flight, cutover, rollback and post-deploy receipt.
- `other`: explicit escape hatch only when the first four do not apply.

Areas (including UI) are independent of kinds. Custom kinds and their
templates and approval/delta requirements belong in `specs/vasco-spec.ts`.

## Approval and close

- Use `vasco spec delta-init` to stamp `@ sha256:<12-hex>` baselines for
  modified or removed requirements against committed living specs.
- Present the canonical draft and digest from `vasco spec status` for
  review. Never self-compute or self-supply `--digest` without explicit
  user approval of that exact digest. Use only the digest explicitly
  approved by the user. Amendments require fresh approval; amend alone
  does not restore approval.
- Commit the approval checkpoint immediately after approval. Every kind,
  including approval-exempt custom kinds, requires a committed pre-close
  checkpoint matching the package on disk.
- Integrate the living spec deltas and attach meaningful `Verified-by:`
  anchors; run the owning repository's gate and `vasco spec check`.
  Do not commit living spec deltas before close: baselines compare to HEAD.
- Preview closure with `vasco spec close <chg-id> --dry-run --json` before
  applying changes when destination placement or post-close links are non-trivial.
- Close the change, commit the integrated specs and package deletion with
  the emitted `Vasco-Closed:` trailer, and run `vasco spec check-diff`.
  Never squash branches containing `Vasco-Closed:` commits: the first
  parent preserves the archived package. Use merge or commit-preserving
  rebase instead.

Put `Vasco-Closed:`, `Vasco-Sync:`, and `Vasco-Editorial:` in the same final
contiguous trailer paragraph as any other commit trailers, such as
`Co-Authored-By:`. Do not separate them with a blank line:
`git interpret-trailers --parse` only reads the final trailer paragraph.

## Spec GC (Minor and Major)

One workflow owns both Minor and Major GC; decide from `vasco spec audit`
rather than waiting for a separate trigger:

- **Minor GC (per change):** handled automatically during `vasco spec close`
  (integrate deltas, remove `specs/changes/<dir>/`, and note L1 bloat
  warnings without blocking delivery).
- **Major GC (periodic or on-demand):** run `vasco spec audit --json` when
  checking spec health or when L2 bloat, stale changes, or unverified
  requirements accumulate.
  - **Structure-only edits (no human approval required):** split oversized
    Living Specs into focused modules while keeping every `req-<id>` and its
    normative text verbatim, update `specs/vasco-spec.ts` area mappings, and
    repair or backfill accurate `Verified-by:` anchors. Verify with
    `vasco spec check` and commit with a clear summary.
  - **Semantic or destructive edits (explicit user approval required):**
    never delete or abandon stale `specs/changes/` packages, or remove,
    merge, or alter the meaning of existing `req-<id>` requirements without
    first presenting a concise list and receiving explicit user approval.

## CLI quick reference

| Command (after `vasco spec`) | Purpose |
|---|---|
| `init` | Scaffold specs |
| `new <slug> --kind=<kind>` | Create change package; add areas and targets as needed |
| `delta-init <chg-id> <req-id>...` | Stamp baseline hashes |
| `index` | List living specs and active changes |
| `context <paths...>` | Find governing specs |
| `query <text>` | Find IDs, aliases, titles, areas or anchors |
| `status [<chg-id>] --json [--summary]` | Inspect active changes, state and digest (`--summary` omits the full index) |
| `approve <chg-id> --digest=<user-approved-digest>` | Record explicit approval |
| `amend <chg-id> --reason=<why>` | Record amendment intent |
| `close <chg-id> [--dry-run] [--apply]` | Preview or apply deltas, validate checkpoint, remove package |
| `history <chg-id>` | Retrieve closed package from Git |
| `check [--json --diagnostics-only]` | Validate specs, baselines and anchors |
| `check-diff <base>..HEAD` | Verify commit trailers and write barrier |
| `audit [--json --summary]` | Inspect stale changes, headroom and verification gaps |

Use `vasco spec --help` for exact flags.

## Scope routing (single-repo vs cross-repo)
- Single-repo work MUST live solely in the owning child repo's `specs/`.
- Work spanning two or more repos uses one umbrella change in the workspace
  root with `refs: ["repo-a:chg-...", "repo-b:chg-..."]`.
- Each child owns its implementation change, linking back with
  `refs: ["<workspace>:chg-..."]`; close children before the umbrella.
- From isolated worktrees, use explicit `--workspace <dir>` for peer lookup.
