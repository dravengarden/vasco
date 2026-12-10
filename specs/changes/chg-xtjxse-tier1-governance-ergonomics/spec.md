# Tier-1 Large-Repo Governance & Ergonomics Improvements

## Goal

Friction across five repository migrations motivates one additive API v3
change: inventory every verification anchor in one read-only pass, enforce
spec governance before hundreds of legacy docs are clean, permit explicitly
scoped host-operations documentation, stop init-generated whitespace noise
and expose area-map blind spots without imposing new gates.

This is a draft for review, not approval or implementation. Existing error,
write-barrier and approval semantics remain intact.

## Delta

<!--
Describe changes using one of:
### ADDED req-<6char>: <title>
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>

### MODIFIED req-<6char> @ sha256:<12-hex>: <title>
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>

### REMOVED req-<6char> @ sha256:<12-hex>: <title>

Choose one anchor form per Verified-by bullet.
Use vasco spec delta-init for committed baseline hashes.
-->


### MODIFIED req-v25mk3 @ sha256:c2dd0dae4dff: Exit and diagnostic contracts

Use the API's exit meanings: 0 success, 1 validation or operational failure, 2 invalid invocation.
Retain command-specific error/format behavior captured in the v3 fixtures, including legacy exceptions.

- Usage diagnostics identify the argument or flag problem and offer a registry-based correction
  where possible; supported structured operation diagnostics remain machine-readable.
- Both unified `check` and `spec check` accept repeatable `--allow-warning=<CODE>`
  (equals or separated value); accumulate and deduplicate codes, each fully matching
  `[A-Z][A-Z0-9_]*` case-sensitively. Reject empty, malformed, comma-list or wildcard values (exit 2).
- On `spec check`, also reject codes not in the known spec-check warning inventory (exit 2),
  independent of findings in this run. Preserve unified check's existing well-formed unknown-code no-op.
- **Unified strictness:** `--strict` promotes all non-allowed warnings; boolean `--strict-specs`
  promotes only non-allowed warnings from the selected spec sub-check (including workspace validation).
  Classify by originating sub-check, not path or code prefix. Both true means full strict;
  false/default changes nothing. Do not select spec implicitly when excluded by `--only`.
- **Spec strictness:** `spec check --strict` fails on non-allowed warnings, retaining existing
  diagnostic severities. Without applicable strictness, allowances do not affect success.
- Keep findings in human/JSON output, never downgrade errors or escalate advisories.
  Declare flags in registry-derived help/schema: strict-specs only on unified check,
  allow-warning on both; retain API version 3.

- Verified-by: `test:tests/cli-registry.test.ts::schema usage errors preserve CLI parsing conventions`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`
- Verified-by: `check:verify`
- Verified-by: `test:tests/unified-check.test.ts::strict warning allowances retain findings, preserve errors and never block advisories`
- Verified-by: `test:tests/unified-check.test.ts::warning allowances reject empty, comma-separated, wildcard and malformed codes with usage errors`
- Verified-by: `check:test`

### MODIFIED req-f98n72 @ sha256:b252a52ba02e: Preserve the frozen v3 contract

Keep the `tests/fixtures/contract-freeze-v3/` fixtures
byte-exact, with complete integrity inventory. Maintain captured invocation
results (exit code, stdout and stderr), externally consumed JSON field names
and shapes, and normative parser/digest/anchor semantics. Permit only the
explicitly declared additive expectations covered by the compatibility tests;
do not recapture fixtures to hide drift.

- For the workspace lookup and open-ref flags, permit exact additive help/usage
  and diagnostic flag-list changes only on their registered commands (including
  parent spec help and the close arity repair usage). Extend the expected-side
  compatibility matcher for these literal additions; never relax comparison
  of actual output or alter fixture bytes.
- Frozen status/check rows contain no qualified refs; retain their exact JSON,
  including strict-check failure findings. Preserve all frozen close success
  keys, wire consumer results and legacy pure bundle inputs. Test new qualified
  ref projections and close failures separately.
- For strict-specs, spec check allow-warning and check-anchors --all, permit only exact
  registry-derived additions to help/usage, argument/flag metadata and diagnostic flag lists
  (including parent help and usage repair). Update expected-side matching only;
  preserve positional anchor results and existing invocations, except the declared new mode.
- Audit may append only the optional area inventory fields defined by req-7j2132;
  omit absent information. If a frozen audit case has findings, match only its exact new
  expected fields. Existing configs without docRules retain their exact shape and behavior;
  only the specified empty-placeholder whitespace findings may disappear.

- Verified-by: `test:tests/contract-freeze-integrity.test.ts::API v3 fixture integrity: exact bytes and complete file inventory without Git`
- Verified-by: `check:verify`

### MODIFIED req-2750y0 @ sha256:3254a530c400: Independent repository spec configuration

SpecConfig version 1 optionally declares public/private visibility, area
maps, kind registrations and positive integer bloat thresholds. Areas
declare unique repo-relative source globs and Living Spec paths or
directory prefixes, plus optional requireSpec. Kinds register Markdown
templates and optional approval/delta requirements; built-in kinds are
feature, bug, architecture, ops and other. Area targets and templates must
not refer to active change or archive paths.

- Optional `docRules?: { allowHostPaths?: string[] }` in defineSpecConfig accepts only
  a closed inert literal object with an optional unique array of nonempty clean repo-relative
  POSIX globs, using the same grammar/matching as area source globs. Reject invalid shapes,
  absolute/traversal paths and unknown keys. Omitted/empty rules grant no exemption;
  never materialize defaults in existing parsed or emitted configs. Keep version 1 and the
  zero-dependency DSL boundary.

- Verified-by: `test:tests/dsl.test.ts::built-ins, custom kinds, frozen factories, and documented contracts`
- Verified-by: `test:tests/dsl.test.ts::nested objects are closed and path, ID, timestamp, receipt and array invariants hold`

### MODIFIED req-ddbc2v @ sha256:51921d7bb92f: Document hygiene checks

Validate local links and images against the repository snapshot; do not fetch external links.

- Validate local paths (including repo-root-relative), headings, explicit anchors and one-based line ranges;
  report missing/escaping targets, broken fragments, unclosed fences and machine paths/local file URLs.
- Require nonempty description frontmatter for non-spec docs/ pages (warning, error under full strict).
- Current inert docRules.allowHostPaths globs match the owning repo-relative document path; suppress only
  DOC_HOST_PATH (text and URL findings), never other checks. Absent/empty rules exempt nothing.
- Keep document diagnostics out of spec evaluation.

- Verified-by: `test:tests/unified-check.test.ts::doc check reports broken local links, malformed fragments, leaked paths and unclosed fences`
- Verified-by: `test:tests/unified-check.test.ts::missing descriptions warn by default and become errors only under strict`

### MODIFIED req-spswrc @ sha256:4a41eb3a559b: Formatting without changing spec meaning

Check four-step whitespace normalization (req-hx99pe) in ordinary docs/ pages and the spec map.

- For Spec Set text differences report advisories, even under strict.
- Exclude binary evidence and zero-byte regular .gitkeep files (SPEC_WHITESPACE / DOC_WHITESPACE);
  other empty text and nonempty placeholders retain existing normalization rules.
- Validate canonical change spec.ts by inert semantic round-trip, not raw layout or external formatter.

- Verified-by: `test:tests/unified-check.test.ts::fmt excludes the HEAD/current dynamic Spec Set, validates inert metadata, and checks the map`

### MODIFIED req-8a00av @ sha256:98eb631006b7: Repository-owned living and proposed contracts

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

### MODIFIED req-swbvs2 @ sha256:b524806d50d7: Anchor preflight, safe evidence and relocation

Read-only `spec check-anchors` accepts either one or more positional anchors or boolean
`--all` (true), never both or neither (exit 2). Preserve the exact positional mode,
including config independence, output, diagnostics, relocation warnings and exits.

- **All mode:** use the live spec inventory and normative anchor parser to enumerate every
  real Verified-by occurrence in Living Specs (including registered transitional paths)
  and active change Markdown, including change-level verification. Exclude closed archives,
  ordinary docs and literal examples. Count occurrences, not distinct values.
- Resolve statically with existing safe evidence rules, no execution, repair or writes.
  Malformed anchors, missing/ambiguous evidence and relocated hints fail their row;
  retain relocation warnings/suggestions. Report spec discovery/read/parse failures as
  errors, never a silently successful partial inventory.
- **JSON:** retain ok, diagnostics, anchorFixes and optional advisories; add anchors
  (one row per occurrence: anchor string, raw payload if malformed; repo-relative file,
  one-based line, reqId or null outside a requirement/delta, boolean ok), and summary
  (total, passed, failed). Sort by file then line, with total = passed + failed.
  Human mode shows the same rows and totals, including zero anchors.
  Exit 0 if all resolve and discovery succeeds; exit 1 otherwise. A pass is lexical
  resolution only, not evidence of execution or manual completion.

- Skip unreadable, non-UTF-8 and symlinked evidence with non-blocking advisories; do not resolve identities from skipped files.
- A uniquely relocated file-hinted test produces a warning and replacement suggestion, not a guessed match among ambiguous identities.
- `spec check --fix-anchors` explicitly repairs the unique hint and rechecks.

- Verified-by: `test:tests/anchor-check.test.ts::preflight validates multiple proposed anchors without consulting or writing specs`
- Verified-by: `test:tests/anchor-check.test.ts::all supported source extensions skip unreadable/non-UTF-8/symlink evidence as advisories, even in strict`
- Verified-by: `test:tests/spec-core.test.ts::check --fix-anchors repairs only the relocated hint and --strict makes warnings fail`

### MODIFIED req-tpc1as @ sha256:43c806880211: Live check and area coverage

Report missing area specs unless a registered file/prefix has an existing Living Spec or active planned target.

- **Coverage trigger:** with opt-in `requireSpec`, two or more touched source paths or a touched
  registered contract require coverage; editing the map alone is not a contract touch.
  Warn if neither a matching active change nor qualifying range evidence covers the area.
- **Range evidence:** live `--base` checks also accept qualifying evidence from `base..HEAD`:
  - `Vasco-Closed:` — a verified archive with matching areas or targets.
  - `Vasco-Sync:` — a valid trailer naming a requirement in the area's Living Spec, with that spec changed by the same commit.
- Unrelated or invalid trailers, `Vasco-Editorial:`, prose mentions and out-of-range trailers never count.
  Evidence for one area must not clear another area's warning. Without qualifying range evidence
  retain the active-change rule; pure evaluation never reads Git.
- **Root:** live checks enforce spec root presence with `--require-specs` and reject loss of a spec root
  containing files in the Git baseline (explicit base or HEAD).
- Base checks include the historical barrier; write-barrier failures remain errors.
- Under `spec check --strict`, non-allowed warnings fail; advisories do not (req-v25mk3).

- Verified-by: `test:tests/spec-core.test.ts::missing area spec warnings distinguish typos, existing specs and active planned targets`
- Verified-by: `test:tests/spec-core.test.ts::required areas warn on uncovered multi-file changes and configured CI targets resolve`
- Verified-by: `test:tests/unified-check.test.ts::root is optional without baseline files; require-specs checks absence even on an unborn branch`
- Verified-by: `test:tests/unified-check.test.ts::specs/README.md is neither a protected write-barrier path nor a contract touch`
- Verified-by: `test:tests/spec-core.test.ts::verified closure archives cover declared areas and target prefixes after package deletion`
- Verified-by: `test:tests/spec-core.test.ts::missing and invalid closure archives cannot cover required areas`
- Verified-by: `test:tests/spec-core.test.ts::same-commit syncs cover modified and added specs but not unrelated areas or later ranges`
- Verified-by: `test:tests/spec-core.test.ts::unrelated IDs, missing requirements, source-only, invalid, editorial and prose trailers do not cover areas`
- Verified-by: `test:tests/spec-core.test.ts::sync evidence is resolved in the exact commit, not later contract edits or the worktree`
- Verified-by: `test:tests/spec-core.test.ts::range coverage does not suppress historical write-barrier errors`
- Verified-by: `test:tests/spec-core.test.ts::merge sync evidence requires an actual combined spec resolution, not a clean import`

### MODIFIED req-7j2132 @ sha256:2133b811f266: Spec health and maintenance

Report spec health as inspection findings, not automatic deletion or approval.

- **Check:** overlap, stale active changes (over 30 days) and L1 Living Spec bloat
  (configured limits, default 300 lines/25 requirements).
- **Audit:** additionally warn about missing requirement/ADDED/MODIFIED anchors, explicit manual
  verification, supplied runner inventory gaps and L2 bloat (over twice L1).
- **Area inventory (live audit only):** with configured areas, inspect existing regular tracked
  paths outside specs/, docs/, the HEAD/current Spec Set and Markdown documents; include
  build/config files, exclude symlinks, deleted paths and untracked files. Use current area
  source glob semantics regardless of requireSpec. Count distinct area IDs, not matching globs.
- Add optional top-level `overlappingFiles`: rows { file, areas } with at least two matching
  area IDs, sorted by repo-relative path and sorted area IDs, first 100 rows; compact human
  output indicates truncation when present.
- Add `uncoveredAreas` and `uncoveredSummary`: group zero-match files by first directory
  component (root files under "."), sorted by directory. Rows { directory, fileCount },
  first 100 groups; summary { totalFiles, totalDirectories } counts all uncovered paths/groups.
  Include compact counts and grouped human output.
- Omit overlap when empty; omit both uncovered fields when empty; omit all three when no
  areas are configured. Inventory is informational, not diagnostics/advisories and never
  escalated by strict checking. Keep existing audit keys, source projections and exit codes;
  no new strict audit flag or pure bundle inputs.
- Split large contracts while preserving IDs and review stale packages explicitly.

- Verified-by: `test:tests/spec-core.test.ts::drafts may name future targets, but only Living Spec paths; bloat and stale thresholds are deterministic`
- Verified-by: `test:tests/spec-core.test.ts::audit reports manual verification, unverified requirements, stale changes, and L2 thresholds`

## Verification

Implementation acceptance (not yet executed; add focused requirement-level test
anchors when the tests exist, retaining still-applicable regression anchors and
replacing the obsolete unified-only flag assertion):

- Anchor CLI: mixed Living Specs/transitional paths and Draft/Approved/Amended
  packages, repeated anchors, malformed/missing/ambiguous/relocated identities,
  change-level rows, literal examples, unreadable/symlink specs and empty inventory;
  assert exact deterministic rows/counts, exit 2 for both/neither, positional
  byte-parity and read-only behavior.
- Unified check: a brownfield fixture with 500+ legacy description-less pages and
  a spec warning; exercise strict-specs alone, full strict, both, explicit false,
  allow-warning repeats and --only excluding spec, --changed and --base.
  Preserve hard errors, advisories, severity and workspace validation provenance.
- Spec check: known absent/present warning codes, duplicate and invalid/unknown
  values, no strict, strict and anchor repair; preserve range barriers and exact
  JSON severity. Registry help/schema and dispatch cover both flag forms.
- DSL/doc checks: absent rules byte-parity; valid and invalid inert rules including
  nested unknown keys; matching and neighboring nonmatching paths with host
  text/URLs, broken links/fragments, missing descriptions and whitespace together.
  Exercise full strict and changed scope without bypassing other checks.
- Init/fmt: fresh unborn and tracked scaffolds, zero-byte .gitkeep under protected
  and ordinary paths; nonempty placeholders and other empty text remain checked.
- Audit: multi-glob same-area versus multi-area matches, tracked/untracked/deleted
  and spec/doc exclusions, uncovered root paths/groups, >100 rows and groups,
  deterministic omission/order/counts, human output and unchanged exit semantics.
- Run the complete repository gate and frozen v3 integrity/wire-consumer tests;
  never recapture fixtures. Any expected-side additions must be exact and limited
  to req-f98n72. No implementation or approval in this draft.

- Verified-by: `check:verify`

<!--
Requirement-level Verified-by: anchors belong inside each ### ADDED / ### MODIFIED
block so vasco spec audit associates them with the req-* ID.
Use this section for end-to-end/change-level checks (especially for ops changes):
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>
-->
