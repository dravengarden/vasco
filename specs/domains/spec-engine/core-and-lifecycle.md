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

Optional active change packages may declare `ADDED`, `MODIFIED`, or `REMOVED`
deltas against committed HEAD Living Specs.

- **MODIFIED/REMOVED:** must match the unique committed HEAD requirement hash
  in a declared target; the working tree may hold the unchanged requirement or
  the exact normative integration. Preserve the legacy alias unless explicitly
  changed.
- **ADDED:** IDs must be absent from HEAD; their working-tree presence requires
  an integrated addition.
- Reject duplicate Living IDs, duplicate additions, competing MODIFIED/REMOVED
  claims, repeated operations within a change and baseline drift.

- Verified-by: `test:tests/spec-core.test.ts::same-tree conflicting edits, duplicate additions and living IDs fail; exact integrated additions pass`
- Verified-by: `test:tests/spec-core.test.ts::manual integration with unchanged HEAD baseline passes check; baseline drift fails closed`

### req-hx99pe: Canonical hashes

Decode strict UTF-8 and hash canonical data with SHA-256.

- **Text:** remove one leading BOM, normalize CRLF/CR to LF, strip trailing ASCII spaces/tabs
  on each line and end with exactly one LF; preserve all other code points.
- **Baseline:** hash the full normalized requirement block; take the first 12 lowercase hex digits.
- **Change digest:** hash the concatenation of `vasco-spec-v1\0` (domain separator),
  canonical JSON (ordered id, kind, areas, targets, refs; sorted arrays, absent refs treated as empty),
  NUL and normalized Markdown. Return `sha256:<64 lowercase hex>`.
  Exclude non-governance metadata such as title and created.
- **Persisted grammar:** historical archived change packages remain readable with the current engine, so
  Markdown parsing, requirement hashes, change digests and the `vasco-spec-v1` domain
  separator stay byte-stable. `tests/fixtures/spec-grammar/` records them with a complete
  integrity inventory and is never recaptured to hide drift.

- Verified-by: `test:tests/spec-core.test.ts::matches an independent SHA-256 vector and normalizes only allowed whitespace`
- Verified-by: `test:tests/spec-core.test.ts::all governance fields affect canonical digest; title and created do not`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted grammar fixture integrity: exact bytes and complete file inventory without Git`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted Markdown parsing and canonical hashes match the recorded grammar`

### req-6z4c5p: Read-only historical archive lookup

Retain read-only `vasco spec history <chg-id>` to inspect historical
`Vasco-Closed:` commits in Git ancestry without enforcing approval receipts or
per-commit write barriers.

- Resolve a unique `Vasco-Closed: <chg-id>` trailer in `HEAD` ancestry and read
  the first-parent (`C^1`) `spec.md` and `spec.ts` snapshot (tolerating retired
  historical receipt or kind-policy fields in `C^1` metadata).
- Verify that `C^1` contains the complete package and the closing commit `C`
  deleted it; report `CLOSURE_ARCHIVE_MISSING` or `CLOSURE_NOT_DELETED` when
  the historical archive is incomplete or squashed away.

- Verified-by: `test:tests/spec-core.test.ts::readClosedArchive and specHistory read historical C^1 snapshots and reject squashed or undeleted archives`
