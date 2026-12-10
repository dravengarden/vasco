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

Check proposed anchors independently of spec config with read-only `spec check-anchors`.

- Skip unreadable, non-UTF-8 and symlinked evidence with non-blocking advisories; do not resolve identities from skipped files.
- A uniquely relocated file-hinted test produces a warning and replacement suggestion, not a guessed match among ambiguous identities.
- `spec check --fix-anchors` explicitly repairs the unique hint and rechecks.

- Verified-by: `test:tests/anchor-check.test.ts::preflight validates multiple proposed anchors without consulting or writing specs`
- Verified-by: `test:tests/anchor-check.test.ts::all supported source extensions skip unreadable/non-UTF-8/symlink evidence as advisories, even in strict`
- Verified-by: `test:tests/spec-core.test.ts::check --fix-anchors repairs only the relocated hint and --strict makes warnings fail`

### req-k4t9kh: Repository and cross-repository references

Resolve local active/closed change IDs and ADR names or prefixes.

Resolve project-qualified refs against the named workspace root or registered
projects. Derive a deterministic per-ref observation from the local checkout
and its reachable Git history, without fetching or writing peer files.

| Observation | Evidence / validation |
|---|---|
| `active` | Active package; use its derived Draft, Approved or Amended state. |
| `closed` | Unique valid Git closure archive; report its closing commit SHA. |
| `resolved_adr` | Existing ADR by name or prefix; no change lifecycle state. |
| `missing` | Unregistered prefix or absent ID in an intact local checkout; error `MISSING_SPEC_REF`. |
| `unavailable_locally` | Registered project with no local checkout; warning `CROSS_REPO_REF_UNAVAILABLE_LOCALLY`. |
| `unchecked` | No attached or explicit workspace; warning `CROSS_REPO_REF_UNCHECKED`. |

- Distinguish registry membership (authoritative project manifests under the
  workspace config) from checkout presence. An existing but broken checkout,
  invalid archive or conflicting active/closed evidence is an error, not absence.
- Discover implicitly only at the workspace root or a registered direct child
  checkout; explicit workspace selection follows the CLI scope contract.
  Never infer another workspace from ambient environment, cwd ancestry or Git remotes.
- Unavailable and unchecked warnings do not fail ordinary checks; preserve
  existing strict/allow-warning semantics. Missing local-only refs remain errors.
- Resolve only declared refs, not transitive dependencies; status changes with
  observed evidence, never with edits to the approved package digest.

- Verified-by: `test:tests/spec-core.test.ts::resolve peer references from workspace and registered child checkouts; warn in standalone repositories`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`
- Verified-by: `test:tests/spec-core.test.ts::observe child delivery states and guard umbrella closure before integration`

### req-xtmt55: Historical Living Spec write barrier

For a two-dot range, check every non-merge commit and nontrivial dense combined merge resolution
against protected paths from its own and parent configs.

- **Protected paths:** registered spec paths or default directories when none are registered;
  exclude the map, active change paths and scaffold placeholders.
- Require a qualifying structured final-paragraph trailer: `Vasco-Closed:` with verified archive,
  `Vasco-Sync:` with comma-separated requirement IDs, or `Vasco-Editorial:` with a nonempty reason.
- Clean merges need no synthetic trailer; prose mentions do not qualify.

- Verified-by: `test:tests/spec-core.test.ts::checks each non-merge commit, parses trailers only, and protects configured transitional paths`
- Verified-by: `test:tests/spec-core.test.ts::clean merges need no synthetic trailer, nontrivial combined conflict resolution does`
- Verified-by: `test:tests/spec-core.test.ts::same-file clean merge with independent hunks is not a nontrivial combined resolution`

### req-tpc1as: Live check and area coverage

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
- Under `spec check --strict`, warnings fail; advisories do not.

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

### req-7j2132: Spec health and maintenance

Report spec health as inspection findings, not automatic deletion or approval.

- **Check:** overlap, stale active changes (over 30 days) and L1 Living Spec bloat
  (configured limits, default 300 lines/25 requirements).
- **Audit:** additionally warn about missing requirement/ADDED/MODIFIED anchors, explicit manual
  verification, supplied runner inventory gaps and L2 bloat (over twice L1).
- Split large contracts while preserving IDs and review stale packages explicitly.

- Verified-by: `test:tests/spec-core.test.ts::drafts may name future targets, but only Living Spec paths; bloat and stale thresholds are deterministic`
- Verified-by: `test:tests/spec-core.test.ts::audit reports manual verification, unverified requirements, stale changes, and L2 thresholds`
