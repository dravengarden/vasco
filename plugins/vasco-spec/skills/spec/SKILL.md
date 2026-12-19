---
name: spec
description: Right-size specification work, discover living requirements, update Living Specs directly on branches, review range-native contract diffs, and manage optional proposals in Vasco.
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

- **Default (Living-Spec-First / Branch-Native):** for routine changes, fixes,
  and single-PR features, edit the owning Living Spec directly on your branch
  alongside code and tests. Inspect the net contract delta and co-mutation
  flags with `vasco spec diff --base=<ref>` and validate with
  `vasco spec check --base=<ref> --strict` (fully compatible with Squash & Merge,
  Rebase, and Merge Commits; no `chg-*` package or per-commit trailers required).
- **Optional proposal package (multi-PR / cross-repo architecture):** when
  pre-code design alignment or multi-repo umbrella coordination is genuinely
  needed, create a lightweight draft package under
  `specs/changes/chg-<id>-<slug>/` via `vasco spec new`. Remove it once its
  Living Spec updates land on a branch, or abandon/retire it cleanly with
  `vasco spec drop <chg-id> --reason=...`.

No blocking edit hooks: triage is a workflow decision, not an edit lock.
Approval authority belongs to Forge `CODEOWNERS` / PR review (or the owning
orchestrator), not local receipts inside `spec.ts`. Use Living Specs as the
single current contract; avoid letting open change packages accumulate on the
default branch.

## Choose the workflow

| Work | Action and verification |
|---|---|
| Routine feature / contract update / bug fix | Update code, tests, and the owning Living Spec directly on the branch. Run `vasco spec diff --base=origin/main` and `vasco spec check --base=origin/main --strict`. |
| Anchor-only edit | Verify the test, update `Verified-by:`, and check `vasco spec diff --base=origin/main` (`contractDigest` stays unchanged). |
| Migration of existing behavior | Follow `spec-migrate`. Separate behavior changes from initial Living Spec adoption. |
| Cross-repo umbrella / heavy pre-code RFC | Optionally create `specs/changes/chg-<id>-<slug>/`; remove the package when Living Spec edits land, or exit cleanly with `vasco spec drop <chg-id> --reason=...` if abandoned. |

`vasco spec diff --base=origin/main` computes `ADDED`/`MODIFIED`/`REMOVED`
requirement deltas from `merge-base(base, HEAD)` to the working tree, an
anchor-invariant `contractDigest`, and bidirectional co-mutation review flags
(`CONTRACT_CHANGED_WITHOUT_TEST_CHANGE`,
`ANCHORED_TEST_CHANGED_WITHOUT_CONTRACT_CHANGE`, `ANCHOR_DOWNGRADED_TO_MANUAL`,
`CONTRACT_REMOVED`). Use `--format=markdown` for idempotent PR/MR review
summaries.

`vasco spec check --base=origin/main --strict` validates the net range
(Squash & Merge safe): two or more touched source files in a `requireSpec`
area are satisfied by a real normative Living Spec change in the range or a
touched matching change package — never by an untouched stale `chg-*` package
or cosmetic/anchor-only edits.

## Authoring requirements and anchors

- Place Living Specs under `specs/architecture/`, `specs/domains/`, or
  `specs/ui/` and durable ADRs under `specs/decisions/`. Register new paths
  under the owning area in `specs/vasco-spec.ts`.
- Use stable `### req-<6char>: Title` headings (six lowercase Crockford Base32
  symbols: `0-9`, `a-z` excluding `i`, `l`, `o`, `u`). Preserve requirement IDs
  when moving or splitting Living Specs.
- For language-specific test declarations, parameterized tests and recipe
  anchors see `authoring-for-agents.md` in `paths.conventions`. Run
  `vasco spec check-anchors --all` and the tests themselves. A resolving
  anchor proves only that Vasco found its target.

## Optional proposal packages

When creating an optional draft package with `vasco spec new <slug> --kind=<kind>`:

- Built-in kinds: `feature`, `bug`, `architecture`, `ops`, `other` (areas are
  independent of kinds; custom template kinds live in `specs/vasco-spec.ts`).
- Use `--target=specs/domains/transport.md` for Living Spec paths and
  `--ref=adr-a1b2c3` or `--ref=repo:chg-k9m2p4` for durable references.
- When abandoning, superseding, or relocating an unshipped proposal, run
  `vasco spec drop <chg-id> --reason="<why>"` and include the emitted
  `Vasco-Dropped: <chg-id>` trailer in the final contiguous trailer paragraph
  of the commit so inbound references see `dropped` rather than mistaking
  deletion for delivery.
- For legacy `Vasco-Closed:` commits in Git history, use read-only
  `vasco spec history <chg-id>` to inspect the historical `C^1` snapshot.

## Spec GC (Minor and Major)

One workflow owns both Minor and Major GC; decide from `vasco spec audit`
rather than waiting for a separate trigger:

- **Minor GC (per branch/PR):** integrate Living Spec updates directly on the
  branch, remove any completed optional `specs/changes/<dir>/` proposal, and
  note L1 bloat warnings without blocking delivery.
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
| `new <slug> --kind=<kind>` | Create optional draft proposal package |
| `drop <chg-id> [--reason=<why>]` | Abandon or exit any active change package (`Vasco-Dropped:`) |
| `index` | List living specs and active changes |
| `context <paths...>` | Find governing specs |
| `query <text>` | Find IDs, aliases, titles, areas or anchors |
| `status [<chg-id>] --json [--summary]` | Inspect active changes, digest, and cross-repo ref states |
| `diff --base=<ref> [--format=table\|json\|markdown]` | Range-native requirement diff, anchor-invariant digest, and co-mutation review flags |
| `history <chg-id>` | Read-only lookup of a historical `Vasco-Closed:` archive in Git |
| `check [--base=<ref>] [--strict] [--json --diagnostics-only]` | Validate specs, anchors, and range-native area coverage |
| `check-anchors [--all \| <anchor...>]` | Statically preflight `Verified-by:` anchors |
| `audit [--json --summary]` | Inspect stale changes, headroom and verification gaps |
| `eval-bundle --stdin` | Pure read-only evaluation of a preloaded JSON bundle |

Use `vasco spec --help` for exact flags.

## Scope routing (single-repo vs cross-repo)
- Single-repo work MUST live solely in the owning child repo's `specs/`.
- Work spanning two or more repos may use an optional umbrella proposal in the
  workspace root with `refs: ["repo-a:chg-...", "repo-b:chg-..."]`.
- From isolated worktrees, use explicit `--workspace <dir>` for peer lookup.
