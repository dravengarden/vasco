# Specification engine: validation and barriers

See [core and lifecycle](core-and-lifecycle.md) for normative block syntax,
digests and change integration.

### req-snhtjd: Safe live spec and Git evidence reads

Read specs relative to the owning Git root using a read-only Git adapter.

- **Files:** refuse symlinks in any component and invalid UTF-8 in spec files; pin committed baselines
  and read raw regular Git blobs.
- **Git:** use bounded explicit queries without optional index locks, prompts, lazy fetches,
  replacement objects, hooks, fsmonitor or external conversion/filter drivers.
- Do not modify repository configuration or index to inspect it. Treat a failed HEAD read
  as an error except on a genuinely unborn branch.

- Verified-by: `test:tests/spec-core.test.ts::inspection disables configured fsmonitor/diff/filter drivers without changing repo config or index`
- Verified-by: `test:tests/spec-core.test.ts::symlinked Living Specs and metadata cannot be read or mutated`
- Verified-by: `test:tests/anchor-check.test.ts::Living Specs and spec.ts retain strict UTF-8 and symlink failures`

### req-vffy70: Static verification anchors

Associate one Verified-by anchor per line with its containing normative block;
keep change-level verification distinct. Static resolution never establishes that a test was run or passed.

- **Tests:** resolve identities (optionally path-qualified) lexically in supported Rust, JS/TS,
  Go, Python and Swift sources; comments, strings and recognized disabled declarations are not evidence.
- **Other anchors:** resolve story exports, justfile recipes, package scripts or supplied check targets
  and nonempty manual notes.
- Missing or ambiguous identities fail validation.

- Verified-by: `test:tests/spec-core.test.ts::built-in delta templates guide requirement-level anchors separately from change-level checks`
- Verified-by: `test:tests/spec-core.test.ts::resolves qualified Rust/TS/Go test identities, story exports, and recipe/manual anchors`
- Verified-by: `test:tests/spec-core.test.ts::rejects comments, ignored tests, wrong identity namespaces and missing/invalid anchors`
- Verified-by: `test:tests/anchor-check.test.ts::resolves enabled declarations and skips comments, strings and disabled tests`

### req-swbvs2: Anchor preflight, safe evidence and relocation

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
- Verified-by: `test:tests/anchor-check.test.ts::all anchor inventory counts occurrences, ignores literals, and fails unresolved rows`
- Verified-by: `test:tests/anchor-check.test.ts::all anchor inventory includes active packages regardless of approval state and reports parse errors`

### req-k4t9kh: Repository and cross-repository references

Resolve local active/closed change IDs and ADR names or prefixes.

Resolve project-qualified refs against the named workspace root or registered
projects. Derive a deterministic per-ref observation from the local checkout
and its reachable Git history, without fetching or writing peer files.

| Observation | Evidence / validation |
|---|---|
| `active` | Active package; use its derived Draft, Approved or Amended state. |
| `closed` | Unique valid Git closure archive; report its closing commit SHA. |
| `dropped` | Git `Vasco-Dropped:` trailer in peer history; report its dropping commit SHA; error `DROPPED_SPEC_REF` (never treated as delivered). |
| `resolved_adr` | Existing ADR by name or prefix; no change lifecycle state. |
| `missing` | Unregistered prefix or absent ID in an intact local checkout; error `MISSING_SPEC_REF`. |
| `unavailable_locally` | Registered project with no local checkout (including locally unselected clones); warning `CROSS_REPO_REF_UNAVAILABLE_LOCALLY`. |
| `unchecked` | No attached or explicit workspace; warning `CROSS_REPO_REF_UNCHECKED`. |

- Distinguish registry membership (inline `projects` in `vasco.config.ts`) from
  checkout presence. Resolve peer paths through `vasco.config.ts` (`layout.root`
  and per-project `path`) and `.vasco/local.json` overlays rather than assuming
  a `projects/` prefix. An existing but broken checkout, invalid archive,
  retired `project-defs/` marker, or conflicting active/closed evidence is an
  error, not absence.
- Discover implicitly only at the workspace root or a registered child checkout
  whose canonical or resolved path matches an entry in the enclosing
  `vasco.config.ts`; explicit workspace selection follows the CLI scope
  contract. Never infer another workspace from ambient environment, unrelated
  cwd ancestry, or Git remotes.
- Unavailable and unchecked warnings do not fail ordinary checks; preserve
  existing strict/allow-warning semantics. Missing local-only refs remain errors.
- Resolve only declared refs, not transitive dependencies; status changes with
  observed evidence, never with edits to the approved package digest.

- Verified-by: `test:tests/spec-core.test.ts::resolve peer references from workspace and registered child checkouts; warn in standalone repositories`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`
- Verified-by: `test:tests/spec-core.test.ts::observe child delivery states and guard umbrella closure before integration`
- Verified-by: `test:tests/spec-core.test.ts::cross-repo dropped child refs are observed as dropped and rejected instead of treated as closed`

### req-xtmt55: Historical Living Spec write barrier

For an explicit `vasco spec check-diff <base>..HEAD` two-dot range, check every non-merge commit and nontrivial dense combined merge resolution
against protected paths from its own and parent configs.

- **Protected paths:** registered spec paths or default directories when none are registered;
  exclude the map, active change paths and scaffold placeholders.
- Require a qualifying structured final-paragraph trailer: `Vasco-Closed:` with verified archive,
  `Vasco-Sync:` with comma-separated requirement IDs, or `Vasco-Editorial:` with a nonempty reason.
- Clean merges need no synthetic trailer; prose mentions do not qualify.

- Verified-by: `test:tests/spec-core.test.ts::checks each non-merge commit, parses trailers only, and protects configured transitional paths`
- Verified-by: `test:tests/spec-core.test.ts::clean merges need no synthetic trailer, nontrivial combined conflict resolution does`
- Verified-by: `test:tests/spec-core.test.ts::same-file clean merge with independent hunks is not a nontrivial combined resolution`

### req-tpc1as: Live check and range-native area coverage

Report missing area specs unless a registered file/prefix has an existing Living Spec or active planned target.

- **Coverage trigger:** with opt-in `requireSpec`, two or more touched source paths require coverage.
  Direct Living Spec edits do not trigger `SPEC_AREA_REQUIRES_CHANGE`; editing the map alone is not a contract touch.
- **Coverage evidence:** satisfy an area via any of:
  - A normative requirement delta in the area's Living Spec (relative to `HEAD`, or across `merge-base(base, HEAD)` to working tree under `--base`). Cosmetic or anchor-only edits without normative deltas do not satisfy coverage.
  - A matching active `chg-*` package that is itself touched in the current diff/range; untouched stale packages never satisfy coverage.
  - A verified `Vasco-Closed:` archive in range matching the area or target prefix.
- **Range-native base checks:** `vasco spec check --base=<ref>` evaluates the net range via `specDiff` without enforcing the legacy per-commit write barrier, preserving full compatibility with Squash & Merge, Rebase, and Merge Commits.
- **Root:** live checks enforce spec root presence with `--require-specs` and reject loss of a spec root
  containing files in the Git baseline (explicit base or HEAD).
- Under `spec check --strict`, non-allowed warnings fail; advisories do not (req-v25mk3).

- Verified-by: `test:tests/spec-core.test.ts::missing area spec warnings distinguish typos, existing specs and active planned targets`
- Verified-by: `test:tests/spec-core.test.ts::required areas warn on uncovered multi-file changes and configured CI targets resolve`
- Verified-by: `test:tests/unified-check.test.ts::root is optional without baseline files; require-specs checks absence even on an unborn branch`
- Verified-by: `test:tests/unified-check.test.ts::specs/README.md is neither a protected write-barrier path nor a contract touch`
- Verified-by: `test:tests/spec-core.test.ts::verified closure archives cover declared areas and target prefixes after package deletion`
- Verified-by: `test:tests/spec-core.test.ts::missing and invalid closure archives cannot cover required areas`
- Verified-by: `test:tests/spec-core.test.ts::direct Living Spec edits and Squash & Merge branches cover required areas without trailers`
- Verified-by: `test:tests/spec-core.test.ts::untouched stale active changes and cosmetic-only spec edits never satisfy required area coverage`
- Verified-by: `test:tests/spec-cli.test.ts::spec check warning allowances validate known codes and preserve warning severity`

### req-7j2132: Spec health and maintenance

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
- Verified-by: `test:tests/spec-core.test.ts::live audit area inventory is sorted, capped, distinct, and informational`
- Verified-by: `test:tests/spec-cli.test.ts::live audit prints informational area inventory in JSON and human output`
