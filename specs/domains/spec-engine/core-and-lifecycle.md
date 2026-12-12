# Specification engine: core and lifecycle

Metadata follows the separate [DSL contracts](../dsl-contracts.md); CLI result
shapes follow [CLI API](../cli-api.md). See
[validation and barriers](validation-and-barriers.md) for live checks and
evidence policy.

### req-8a00av: Repository-owned living and proposed contracts

Keep canonical English Living Specs and durable ADRs in the repository,
with optional `specs/vasco-spec.ts` registrations (including transitional paths).

- **Proposals:** keep changes in `specs/changes/chg-<6char>-<slug>/` with inert spec.ts and spec.md;
  mint IDs disjoint from active and closed changes.
- **Scaffold:** init creates missing directories, placeholders, map and config without overwriting
  existing files; new changes use built-in or configured inert Markdown templates.
  Zero-byte .gitkeep placeholders are valid; a fresh init must emit no whitespace findings
  caused by its generated scaffold (req-spswrc).
- **Boundary:** never create a working-tree archive or persist an execution workflow state;
  translations are presentation-only.

- Verified-by: `test:tests/spec-core.test.ts::init creates Git-trackable empty directories and starter config without overwriting existing content`
- Verified-by: `test:tests/spec-core.test.ts::zero-config init/new in an unborn repository; templates and custom kinds`
- Verified-by: `test:tests/spec-core.test.ts::required areas warn on uncovered multi-file changes and configured CI targets resolve`
- Verified-by: `test:tests/unified-check.test.ts::init placeholders are clean but nonempty placeholders and empty documents still get whitespace findings`

### req-cn92rb: Stable normative Markdown blocks

Recognize normative blocks by their document-level H3 headings.

- **Living Specs:** `### req-a1b2c3 (RFC-001): Title` illustrates an optional legacy alias and a unique ID
  with six lowercase Crockford Base32 symbols after `req-` (0-9, a-z excluding i, l, o, u).
- **Deltas:** recognize ADDED deltas with the same ID/title syntax prefixed by ADDED;
  MODIFIED and REMOVED also require `@ sha256:<12-hex>` before the colon.
- Preserve aliases, full Markdown and inclusive source spans (excluding separator blank lines).
- Literal code/HTML blocks, quoted and list-contained headings cannot introduce normative blocks.

- Verified-by: `test:tests/spec-core.test.ts::skips fences with mismatched closing markers/lengths, indentation, containers, and all HTML block classes`
- Verified-by: `test:tests/spec-core.test.ts::only live normative delta headings count, requiring baseline prefixes on updates/removals`
- Verified-by: `test:tests/examples.test.ts::spec-lifecycle: current draft, legacy alias and inline delta verification`

### req-37b66f: On-demand spec navigation

Index live spec sources in memory, without a committed index JSON or test execution.

- **Context:** resolve from source globs and direct spec/change paths, including shared governing specs
  and changes targeting them but not transitive sibling-area leakage.
- **Query:** IDs, legacy aliases, titles, areas and anchors.
- Ordinary doc navigation and link defects cannot change spec index/evaluation results (see the
  [parser isolation ADR](../../decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md)).

- Verified-by: `test:tests/spec-core.test.ts::fast context/query index follows config areas/globs, legacy aliases, anchors and live edits`
- Verified-by: `test:tests/spec-core.test.ts::context includes shared architecture without importing sibling areas or their unrelated changes`
- Verified-by: `test:tests/doc-cli.test.ts::ordinary doc link/heading/marker defects never change populated spec results`

### req-x0sb7p: Pure bundle evaluation

Evaluate a pre-read map of clean repo-relative paths to UTF-8 text,
sharing parser, hash and validation logic with live checks.

- **Optional evidence:** committed headFiles, closedChanges, workspaceRefs, blobOids, checkTargets,
  touchedPaths and now. Omitted HEAD evidence differs from an explicitly empty baseline.
- **Reference evidence:** keep the public workspaceRefs project-to-ID-array input
  and its existence-only semantics unchanged. Live evaluation may supply structured
  per-ref observations separately as pre-read evaluator context; do not fabricate
  lifecycle state from legacy IDs or require new public bundle fields.
- **Output:** deterministic index, status, diagnostics, digests and anchor fixes.
- Do not open repository files, invoke Git, evaluate modules or execute recipes.

- Verified-by: `test:tests/spec-core.test.ts::working-tree integration works against HEAD, with a deterministic serializable index`
- Verified-by: `test:tests/spec-core.test.ts::drafts may name future targets, but only Living Spec paths; bloat and stale thresholds are deterministic`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`

### req-qkkk42: Delta baselines and conflicts

Delta-init stamps the hash of a unique committed HEAD requirement,
adds its target and refuses silently replacing an existing delta.

- **MODIFIED/REMOVED:** must match that baseline in a declared target; the working tree may hold
  the unchanged requirement or the exact normative integration. Preserve the legacy alias unless explicitly changed.
- **ADDED:** IDs must be absent from HEAD; their working-tree presence requires an integrated addition.
- Reject duplicate Living IDs, duplicate additions, competing MODIFIED/REMOVED claims,
  repeated operations within a change and baseline drift.

- Verified-by: `test:tests/spec-core.test.ts::same-tree conflicting edits, duplicate additions and living IDs fail; exact integrated additions pass`
- Verified-by: `test:tests/spec-core.test.ts::manual integration with unchanged HEAD baseline passes check and close; baseline drift fails closed`
- Verified-by: `test:tests/spec-core.test.ts::delta-init stamps HEAD, --apply integrates added/modified/removed requirements, and close archives the exact checkpoint`

### req-hx99pe: Canonical hashes

Decode strict UTF-8 and hash canonical data with SHA-256.

- **Text:** remove one leading BOM, normalize CRLF/CR to LF, strip trailing ASCII spaces/tabs
  on each line and end with exactly one LF; preserve all other code points.
- **Baseline:** hash the full normalized requirement block; take the first 12 lowercase hex digits.
- **Change digest:** hash the concatenation of `vasco-spec-v1\0` (domain separator),
  canonical JSON (ordered id, kind, areas, targets, refs; sorted arrays, absent refs treated as empty),
  NUL and normalized Markdown. Return `sha256:<64 lowercase hex>`.
  Exclude non-governance metadata such as title, created and receipt fields.
- **Persisted grammar:** archived change packages are verified with the current engine, so
  Markdown parsing, requirement hashes, change digests and the `vasco-spec-v1` domain
  separator stay byte-stable. `tests/fixtures/spec-grammar/` records them with a complete
  integrity inventory and is never recaptured to hide drift.

- Verified-by: `test:tests/spec-core.test.ts::matches an independent SHA-256 vector and normalizes only allowed whitespace`
- Verified-by: `test:tests/spec-core.test.ts::all governance fields affect approval; non-governance receipt fields do not`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted grammar fixture integrity: exact bytes and complete file inventory without Git`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted Markdown parsing and canonical hashes match the recorded grammar`

### req-5ez9g5: Explicit approval and derived state

Approve only an explicitly authorized reviewed digest matching the current canonical snapshot;
store the exact reviewed raw Markdown blob OID and UTC/identity receipt.

- **Draft:** no approval.
- **Approved:** matching digest with no amendment at or after receipt time.
- **Amended:** a recorded approval not satisfying Approved.
- Amend appends intent and prior digest without replacing the approval. Fresh approval must be
  newer than all amendments; never auto-supply a digest on a reviewer's behalf.

- Verified-by: `test:tests/spec-core.test.ts::approval pins exact bytes, rejects stale digest, logs amendment intent and needs fresh approval`
- Verified-by: `test:tests/spec-core.test.ts::all governance fields affect approval; non-governance receipt fields do not`

### req-y9t65h: Close requires a committed checkpoint

All kinds require spec.md and spec.ts exactly matching HEAD
and no uncommitted package content (including ignored evidence).

- **Approval:** require current approval if the kind requires it under either current or HEAD config,
  or if a receipt is present.
- **Kind defaults:** approval is required; a meaningful Living Spec delta is required for feature
  and architecture. Explicit kind config may override either default.
- **Targets:** future Living Spec targets are valid drafts, but every declared target must exist at close.
- **Child delivery guard:** before any integration or staging, reject cross-repo
  child change refs observed as active (any derived state). Also reject change
  refs that are unavailable locally or unchecked until verified or explicitly
  overridden. List all such refs with their observations in an error diagnostic
  `OPEN_CROSS_REPO_REFS` (exit 1).
- **Override:** close-only `--allow-open-refs` (default false) bypasses only this
  guard, not missing-ref errors, invalid evidence, approvals, baselines or anchors.
  Keep the successful close payload unchanged. Cross-host umbrellas can use this
  explicit override when peer delivery cannot be observed on the current host.
- **Direction:** refs to the named workspace from child packages are umbrella
  backlinks, not child dependencies; exempt them from the guard when that
  identity is resolved. Other project-qualified child changes are guarded.
  Local-only refs, ADRs and verified closed refs retain existing behavior.
  For unattached worktrees with qualified change refs, supply `--workspace` to
  resolve direction, or explicitly override unchecked refs. No recursive closure.

- Verified-by: `test:tests/spec-core.test.ts::all kinds need committed checkpoints; optional approval, missing target and archived downstream ref`
- Verified-by: `test:tests/spec-core.test.ts::required kinds cannot close no-op deltas or stale approvals; parent config cannot be bypassed`
- Verified-by: `test:tests/spec-core.test.ts::a built-in kind can explicitly override both approval and delta requirements`
- Verified-by: `test:tests/spec-core.test.ts::observe child delivery states and guard umbrella closure before integration`

### req-6b69re: Integrate deltas before closing

Validate baselines, approval and planned integrated tree, including anchors.
Keep integration uncommitted until close.
Share a read-only plan with close preview. Only real close may execute
the following writes.

- Require manual integration in the worktree or explicit `--apply`; automatically place additions
  only with a unique target and do not overwrite unrelated edits.
- Retain snapshot checks for HEAD, config, package and targets.
- Apply edits (including an opted-in map refresh when a target changes from HEAD), then stage
  package deletion; roll back applied text edits on failure.
- Emit the close trailer and checkpoint; never create the commit automatically.

- Verified-by: `test:tests/spec-core.test.ts::delta-init stamps HEAD, --apply integrates added/modified/removed requirements, and close archives the exact checkpoint`
- Verified-by: `test:tests/spec-core.test.ts::close applies normative deltas and refreshes the managed map in the same rollback transaction`
- Verified-by: `test:tests/spec-core.test.ts::close preview matches apply placement and patch on identical input`
- Verified-by: `test:tests/spec-core.test.ts::close preview performs zero writes on success and rejection`

### req-6z4c5p: Git-backed immutable archive

Commit package deletion and Living Spec integration with a structured `Vasco-Closed:` trailer
naming one change ID.

- The closing commit's first parent must retain the complete package and current approval if required or recorded.
- Verify deletion and receipt validity, including for approval-exempt kinds with receipts.
- History resolves a unique closure trailer and reads its first-parent snapshot; preserve the
  checkpoint and closing commit rather than squash them away.

- Verified-by: `test:tests/spec-core.test.ts::rejects squashed/missing archives, invalid approvals, undeleted packages and non-trailer prose`
- Verified-by: `test:tests/spec-core.test.ts::optional approval does not legitimize a stale recorded receipt in a closed archive`

### req-7y2m9j: Read-only close preview

Register `vasco spec close <chg-id> --dry-run [--json]` in help and schema.
Keep close mutation-capable with no confirmation. Boolean dry-run defaults
false. True previews `close --apply` even when apply is omitted. Accept
explicit true, reject explicit false with dry-run true (usage exit 2).
Honor root, workspace and allow-open-refs exactly as real close does.

Reuse the same checkpoint, approval, reference, baseline, integration,
map guard and snapshot checks. Defer obsolete target anchor errors exactly
as apply does and validate the integrated tree with the package still
present. Stop before text writes and Git removal. Never mutate worktree,
index, Git objects, refs, approval or peers, even temporarily or on failure.

For a complete plan, JSON (also `--format=json`) returns exactly
`{id, checkpointCommit, ok, mappings, files, preExisting, resulting, blockers}`.
Use the change ID and full HEAD SHA. Human output shows the same labeled
data and patches. Use empty arrays for empty lists.

- In delta order emit `{reqId, operation, source, destination, integrated}`.
  Each location is `{path, line, endLine}` with repo-relative paths and
  one-based inclusive spans. Source is the delta. Destination is the
  projected Living block, or the HEAD block being deleted for REMOVED.
  Use uppercase delta operations. Boolean integrated means already present
  as intended before planning, including an already completed removal.
  Append new ADDED blocks only to a sole target. Never guess among targets.
- In ascending repo-relative path order emit `{path, action, diff}` for
  changed files only. Use `modify` for targets and managed map, `delete`
  for all tracked package files. Diff against working bytes in unified
  format with three context lines, a/ and b/ paths, /dev/null for deletion
  and missing-final-newline markers. For binary deletion use the Git
  binary-files-differ line. Never invoke external diff drivers.
- preExisting and resulting are complete Diagnostic arrays before and
  after, respectively. Persistent findings occur in both. Compare the
  working tree with the virtual tree after edits and package deletion,
  before any closing commit. In each, report static Verified-by findings,
  L1 and audit L2 bloat for Living Specs, then DocGraph broken local links
  and fragments across the repository in native check order. Resolve from
  each containing file in that snapshot, including destination paths and
  incoming links. Keep DocGraph outside pure evaluation.
- blockers contains real close validation errors in engine order. Boolean
  ok equals blockers being empty (exit 0, otherwise 1). Keep a computed
  plan visible on integrated validation failure. Link findings and bloat
  alone never veto close. If preconditions, planning or inspection fail
  before a complete preview is available, return the usual structured
  diagnostic array and exit 1. Invalid invocation retains exit 2.

- Verified-by: `test:tests/spec-cli.test.ts::close dry run separates destination links renamed anchors and bloat from blockers`
