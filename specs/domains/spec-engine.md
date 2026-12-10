# Specification engine

Metadata follows the separate [DSL contracts](dsl-contracts.md); CLI result
shapes follow [API v3](cli-api-v3.md).

### req-8a00av: Repository-owned living and proposed contracts

Keep canonical English Living Specs and durable ADRs in the repository,
with optional `specs/vasco-spec.ts` registrations (including transitional
paths). Keep proposed changes in `specs/changes/chg-<6char>-<slug>/` with
inert spec.ts and spec.md; mint IDs disjoint from active and closed changes.
Init scaffolds missing directories, placeholders, map and config without
overwriting existing files. New changes use built-in or configured
inert Markdown templates. Never create a working-tree archive or persist
an execution workflow state; translations are presentation-only.

- Verified-by: `test:tests/spec-core.test.ts::init creates Git-trackable empty directories and starter config without overwriting existing content`
- Verified-by: `test:tests/spec-core.test.ts::zero-config init/new in an unborn repository; templates and custom kinds`
- Verified-by: `test:tests/spec-core.test.ts::required areas warn on uncovered multi-file changes and configured CI targets resolve`

### req-cn92rb: Stable normative Markdown blocks

Recognize document-level H3 headings of the form
`### req-<6char> (optional legacy alias): <title>` in Living Specs,
with unique lowercase Crockford Base32 IDs. Preserve aliases, full
Markdown and inclusive source spans (excluding separator blank lines).
Recognize ADDED deltas with the same ID/title syntax prefixed by ADDED;
MODIFIED and REMOVED also require `@ sha256:<12-hex>` before the colon.
Literal code/HTML blocks, quoted and list-contained headings cannot
introduce normative blocks.

- Verified-by: `test:tests/spec-core.test.ts::skips fences with mismatched closing markers/lengths, indentation, containers, and all HTML block classes`
- Verified-by: `test:tests/spec-core.test.ts::only live normative delta headings count, requiring baseline prefixes on updates/removals`
- Verified-by: `test:tests/examples.test.ts::spec-lifecycle: current draft, legacy alias and inline delta verification`

### req-37b66f: On-demand spec navigation

Index live spec sources in memory, without a committed index JSON or test
execution. Resolve context from source globs and direct spec/change
paths, including shared governing specs and changes targeting them but
not transitive sibling-area leakage. Query IDs, legacy aliases, titles,
areas and anchors. Ordinary doc navigation and link defects cannot change
spec index/evaluation results (see the
[parser isolation ADR](../decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md)).

- Verified-by: `test:tests/spec-core.test.ts::fast context/query index follows config areas/globs, legacy aliases, anchors and live edits`
- Verified-by: `test:tests/spec-core.test.ts::context includes shared architecture without importing sibling areas or their unrelated changes`
- Verified-by: `test:tests/doc-cli.test.ts::ordinary doc link/heading/marker defects never change populated spec results`

### req-x0sb7p: Pure bundle evaluation

Evaluate a pre-read map of clean repo-relative paths to UTF-8 text.
Accept optional committed headFiles, closedChanges, workspaceRefs,
blobOids, checkTargets, touchedPaths and now as evidence data. Omitted
HEAD evidence differs from an explicitly empty baseline. Return a
deterministic index, status, diagnostics, digests and anchor fixes.
Share parser, hash and validation logic with live checks; do not open
repository files, invoke Git, evaluate modules or execute recipes.

- Verified-by: `test:tests/spec-core.test.ts::working-tree integration works against HEAD, with a deterministic serializable index`
- Verified-by: `test:tests/spec-core.test.ts::drafts may name future targets, but only Living Spec paths; bloat and stale thresholds are deterministic`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`

### req-snhtjd: Safe live spec and Git evidence reads

Read specs relative to the owning Git root, refusing symlinks in any
component and invalid UTF-8 in spec files; pin committed baselines and
read raw regular Git blobs. The read-only Git adapter uses bounded
explicit queries without optional index locks, prompts, lazy fetches,
replacement objects, hooks, fsmonitor or external conversion/filter
drivers. Do not modify the repository configuration or index to inspect
it. Treat a failed HEAD read as an error except on a genuinely unborn
branch.

- Verified-by: `test:tests/spec-core.test.ts::inspection disables configured fsmonitor/diff/filter drivers without changing repo config or index`
- Verified-by: `test:tests/spec-core.test.ts::symlinked Living Specs and metadata cannot be read or mutated`
- Verified-by: `test:tests/anchor-check.test.ts::Living Specs and spec.ts retain strict UTF-8 and symlink failures`

### req-qkkk42: Delta baselines and conflicts

Delta-init stamps the hash of a unique committed HEAD requirement, adds
its target and refuses silently replacing an existing delta. MODIFIED
and REMOVED must match that baseline in a declared target; the working
tree may hold the unchanged requirement or the exact normative
integration. Preserve the legacy alias unless explicitly changed.
ADDED IDs must be absent from HEAD, and may appear in the working tree
only as an integrated addition. Reject duplicate Living IDs, duplicate
additions, competing MODIFIED/REMOVED claims, repeated operations
within a change and baseline drift.

- Verified-by: `test:tests/spec-core.test.ts::same-tree conflicting edits, duplicate additions and living IDs fail; exact integrated additions pass`
- Verified-by: `test:tests/spec-core.test.ts::manual integration with unchanged HEAD baseline passes check and close; baseline drift fails closed`
- Verified-by: `test:tests/spec-core.test.ts::delta-init stamps HEAD, --apply integrates added/modified/removed requirements, and close archives the exact checkpoint`

### req-vffy70: Static verification anchors

Associate one Verified-by anchor per line with its containing normative
block; keep change-level verification distinct. Resolve test identities
(optionally path-qualified) lexically in supported Rust, JS/TS, Go,
Python and Swift sources; comments, strings and recognized disabled
declarations are not evidence. Resolve story exports, justfile recipes,
package scripts or supplied check targets and nonempty manual notes.
Missing or ambiguous identities fail validation. Static resolution
never establishes that a test was run or passed.

- Verified-by: `test:tests/spec-core.test.ts::built-in delta templates guide requirement-level anchors separately from change-level checks`
- Verified-by: `test:tests/spec-core.test.ts::resolves qualified Rust/TS/Go test identities, story exports, and recipe/manual anchors`
- Verified-by: `test:tests/spec-core.test.ts::rejects comments, ignored tests, wrong identity namespaces and missing/invalid anchors`
- Verified-by: `test:tests/anchor-check.test.ts::resolves enabled declarations and skips comments, strings and disabled tests`

### req-swbvs2: Anchor preflight, safe evidence and relocation

Check proposed anchors independently of spec config with spec check-anchors.
Skip unreadable, non-UTF-8 and symlinked evidence with non-blocking
advisories, but do not resolve identities from skipped files. A uniquely
relocated file-hinted test produces a warning and replacement suggestion,
not a guessed match among ambiguous identities. Preflight is read-only;
spec check --fix-anchors explicitly repairs the unique hint and rechecks.

- Verified-by: `test:tests/anchor-check.test.ts::preflight validates multiple proposed anchors without consulting or writing specs`
- Verified-by: `test:tests/anchor-check.test.ts::all supported source extensions skip unreadable/non-UTF-8/symlink evidence as advisories, even in strict`
- Verified-by: `test:tests/spec-core.test.ts::check --fix-anchors repairs only the relocated hint and --strict makes warnings fail`

### req-k4t9kh: Repository and cross-repository references

Resolve local active/closed change IDs and ADR names or prefixes.
Resolve project-qualified refs via a workspace registry when at its root
or a registered child checkout. In standalone worktrees, warn that peer
refs are unchecked rather than borrow an unrelated ambient workspace.
Missing refs with available resolution context are errors.

- Verified-by: `test:tests/spec-core.test.ts::resolve peer references from workspace and registered child checkouts; warn in standalone repositories`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`

### req-hx99pe: Canonical hashes

Decode strict UTF-8; remove one leading BOM, normalize CRLF/CR to LF,
strip trailing ASCII spaces/tabs on each line and end with exactly one
LF. Preserve all other code points. Hash the full normalized requirement
block with SHA-256 and take its first 12 lowercase hex digits for baselines.
For change digest, hash the concatenation of the domain separator
`vasco-spec-v1\0`, canonical JSON (ordered id, kind, areas, targets, refs;
sorted arrays, absent refs treated as empty), NUL, and normalized
Markdown. Return `sha256:<64 lowercase hex>`. Exclude non-governance
metadata such as title, created and receipt fields.

- Verified-by: `test:tests/spec-core.test.ts::matches an independent SHA-256 vector and normalizes only allowed whitespace`
- Verified-by: `test:tests/spec-core.test.ts::all governance fields affect approval; non-governance receipt fields do not`

### req-5ez9g5: Explicit approval and derived state

Approve only an explicitly authorized reviewed digest matching the
current canonical snapshot; store the exact reviewed raw Markdown blob
OID and UTC/identity receipt. Draft has no approval; Approved requires
the matching digest with no amendment at or after receipt time;
otherwise state is Amended. Amend appends intent and prior digest
without replacing the approval. Fresh approval must be newer than
all amendments; never auto-supply a digest on a reviewer's behalf.

- Verified-by: `test:tests/spec-core.test.ts::approval pins exact bytes, rejects stale digest, logs amendment intent and needs fresh approval`
- Verified-by: `test:tests/spec-core.test.ts::all governance fields affect approval; non-governance receipt fields do not`

### req-y9t65h: Close requires a committed checkpoint

All kinds require spec.md and spec.ts exactly matching HEAD and no
uncommitted package content (including ignored evidence). Require current
approval if the kind requires it under either current or HEAD config,
or if a receipt is present. Approval defaults to required; a meaningful
Living Spec delta defaults to required for feature and architecture.
Explicit kind config may override either default. Future Living Spec
targets are valid drafts, but every declared target must exist at close.

- Verified-by: `test:tests/spec-core.test.ts::all kinds need committed checkpoints; optional approval, missing target and archived downstream ref`
- Verified-by: `test:tests/spec-core.test.ts::required kinds cannot close no-op deltas or stale approvals; parent config cannot be bypassed`
- Verified-by: `test:tests/spec-core.test.ts::a built-in kind can explicitly override both approval and delta requirements`

### req-6b69re: Integrate deltas before closing

Validate baselines, approval and planned integrated tree, including
anchors. Keep integration uncommitted until close. Require manual
integration in the worktree or explicit --apply; automatically place
additions only with a unique target and do not overwrite unrelated edits. Retain snapshot checks for HEAD,
config, package and targets. Apply edits (including an opted-in map
refresh when a target changes from HEAD), then stage package deletion;
roll back applied text edits on failure. Emit the close trailer and
checkpoint, never create the commit automatically.

- Verified-by: `test:tests/spec-core.test.ts::delta-init stamps HEAD, --apply integrates added/modified/removed requirements, and close archives the exact checkpoint`
- Verified-by: `test:tests/spec-core.test.ts::close applies normative deltas and refreshes the managed map in the same rollback transaction`

### req-6z4c5p: Git-backed immutable archive

Commit package deletion and Living Spec integration with a structured
Vasco-Closed trailer naming one change ID. The closing commit's first
parent must retain the complete package and current approval if required
or recorded. Verify deletion and receipt validity, including for
approval-exempt kinds with receipts. History resolves a unique closure
trailer and reads its first-parent snapshot; preserve the checkpoint
and closing commit rather than squash them away.

- Verified-by: `test:tests/spec-core.test.ts::rejects squashed/missing archives, invalid approvals, undeleted packages and non-trailer prose`
- Verified-by: `test:tests/spec-core.test.ts::optional approval does not legitimize a stale recorded receipt in a closed archive`

### req-xtmt55: Historical Living Spec write barrier

For a two-dot range, check every non-merge commit and nontrivial dense
combined merge resolutions against protected paths from its own and
parent configs. Use registered spec paths or default directories when
none are registered; exclude the map, active change paths and scaffold
placeholders. Require a qualifying structured final-paragraph trailer:
Vasco-Closed with verified archive, Vasco-Sync with comma-separated
requirement IDs, or Vasco-Editorial with a nonempty reason.
Clean merges need no synthetic trailer; prose mentions do not qualify.

- Verified-by: `test:tests/spec-core.test.ts::checks each non-merge commit, parses trailers only, and protects configured transitional paths`
- Verified-by: `test:tests/spec-core.test.ts::clean merges need no synthetic trailer, nontrivial combined conflict resolution does`
- Verified-by: `test:tests/spec-core.test.ts::same-file clean merge with independent hunks is not a nontrivial combined resolution`

### req-tpc1as: Live check and area coverage

Report missing area specs unless a registered file/prefix has an
existing Living Spec or active planned target. Opt-in requireSpec
warns for two or more touched source paths or a touched registered
contract without a matching active change; editing the map alone is
not a contract touch. Live checks also enforce root presence with
--require-specs and reject loss of a spec root containing files in
the Git baseline (explicit base or HEAD). Base checks include the
historical barrier. Warnings fail under --strict; advisories do not.

- Verified-by: `test:tests/spec-core.test.ts::missing area spec warnings distinguish typos, existing specs and active planned targets`
- Verified-by: `test:tests/spec-core.test.ts::required areas warn on uncovered multi-file changes and configured CI targets resolve`
- Verified-by: `test:tests/unified-check.test.ts::root is optional without baseline files; require-specs checks absence even on an unborn branch`
- Verified-by: `test:tests/unified-check.test.ts::specs/README.md is neither a protected write-barrier path nor a contract touch`

### req-7j2132: Spec health and maintenance

Check overlap, stale active changes (over 30 days) and L1 Living
Spec bloat (configured limits, default 300 lines/25 requirements).
Audit additionally warns about missing requirement/ADDED/MODIFIED
anchors, explicit manual verification, supplied runner inventory gaps
and L2 bloat (over twice L1). These are inspection findings, not
automatic deletion or approval; split large contracts while preserving
IDs and review stale packages explicitly.

- Verified-by: `test:tests/spec-core.test.ts::drafts may name future targets, but only Living Spec paths; bloat and stale thresholds are deterministic`
- Verified-by: `test:tests/spec-core.test.ts::audit reports manual verification, unverified requirements, stale changes, and L2 thresholds`
