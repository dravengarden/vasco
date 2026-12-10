# cross repo spec tracking

## Goal

Track cross-repo delivery from live specs and Git history, not a persisted
progress mirror. Make umbrella closure conditional on child delivery and allow
isolated worktrees to select the peer lookup root explicitly. Keep API v3,
the existing approval digest, Git archive model and local-only workflows intact.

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


### MODIFIED req-k4t9kh @ sha256:210fdf5dc367: Repository and cross-repository references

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

### MODIFIED req-x0sb7p @ sha256:498973fbf1ef: Pure bundle evaluation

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

### MODIFIED req-y9t65h @ sha256:87250422d1c5: Close requires a committed checkpoint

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

### MODIFIED req-v5dp62 @ sha256:1228c7a30f7a: Explicit argument and flag shapes

Use declared positional arity (including optional and variadic arguments)
and named flags for secondary scope. In particular, worktree creation has
one name positional and a project flag, not two positional identifiers.
The standard flag parser supports separated and equals values, boolean
negation and explicit boolean values, and repeatable declared list flags;
unknown flags produce repair diagnostics. Preserve declared defaults and
the documented exceptions to ordinary parsing.

- **Spec lookup scope:** declare `--workspace <dir>` only on `spec status`,
  `spec check`, `spec close` and unified `check`. Accept separated and equals
  forms; resolve relative paths from invocation cwd. Explicit selection takes
  precedence over implicit discovery.
- Require an intact Git workspace root with a valid inert `vasco.config.ts`
  and readable authoritative project registry. Reject empty/missing arguments
  (exit 2), non-roots, absent/invalid config or invalid registry (exit 1),
  even when no refs are present or unified check excludes spec checks.
- `--root` still selects the operation's owning Git repository. Workspace
  selection is read-only reference context, never a change of write target,
  registration, checkout, fetch or configuration execution. Anchor repair and
  close may write only in the selected owning repo.
- Declare `--allow-open-refs` as a boolean on `spec close` only. Both additions
  appear in registry-derived help and schema without changing API version.

- Verified-by: `test:tests/cli-registry.test.ts::registry argument shapes drive existing arity checks, including optional and variadic args`
- Verified-by: `test:tests/cli-registry.test.ts::dispatch parses each declared flag and default through the same registry`
- Verified-by: `test:tests/workspace-and-cli.test.ts::runCli returns version API 3 and guides 2-positional worktree create mistakes`

### MODIFIED req-dzcbwd @ sha256:ba8f0cbb1a40: Spec JSON projections

Live spec commands with an index or change response return metadata-only
JSON by default, omitting raw source fields (including requirement/delta
markdown and body) without stripping similarly named arbitrary map keys.
Where declared, --include-text requests the complete response; --json
is the supported shorthand on the spec commands that declare it.
Spec eval-bundle --stdin always returns the full pure evaluation, works
outside Git and does not require a workspace.

- **Live reference projection:** add optional `refStates` to each existing
  status row, in declared qualified-ref order. Each entry has `ref` (the
  original string) and `state` (observation from reference validation);
  include `changeState` only for active refs and `closingCommit` (full Git SHA)
  only for closed refs. Do not include peer source or receipt contents.
- Omit the field entirely for rows without qualified refs and for pure input
  with legacy existence-only evidence. Apply the same live projection to
  `spec status` and `spec check` in both JSON source modes. Human status
  appends a compact ref table keyed by owning change ID, only when needed.
- Preserve the existing `digest` field, top-level response keys and local-only
  rows. Successful `spec close` retains exactly id, trailer, checkpointCommit
  and appliedPaths; failures use existing structured diagnostic arrays.

- Verified-by: `test:tests/spec-cli.test.ts::spec CLI defaults to metadata-only JSON, supports full source on demand and renders compact tables`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`

### MODIFIED req-f98n72 @ sha256:9c78c57927f6: Preserve the frozen v3 contract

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

- Verified-by: `test:tests/contract-freeze-integrity.test.ts::API v3 fixture integrity: exact bytes and complete file inventory without Git`
- Verified-by: `check:verify`

### MODIFIED req-8n3mfw @ sha256:beee28ed22c8: Portable, right-sized spec skills

Provide spec for day-to-day specification work and spec-migrate for
incremental brownfield adoption. Require the CLI spec-v1 capability
rather than a second spec engine or blocking edit hooks. Teach direct
requirement fixes versus scoped change packages, explicit digest-bound
approval, real verification and commit-preserving history. Keep plans
and execution state owned by the runtime; durable product contracts
belong to the spec tree.

The spec skill adds the following section (at most eight lines, including heading):

> ## Scope routing (single-repo vs cross-repo)
> - Single-repo work MUST live solely in the owning child repo's `specs/`.
> - Work spanning two or more repos uses one umbrella change in the workspace
>   root with `refs: ["repo-a:chg-...", "repo-b:chg-..."]`.
> - Each child owns its implementation change, linking back with
>   `refs: ["<workspace>:chg-..."]`; close children before the umbrella.
> - From isolated worktrees, use explicit `--workspace <dir>` for peer lookup.

## Verification

<!--
Requirement-level Verified-by: anchors belong inside each ### ADDED / ### MODIFIED
block so vasco spec audit associates them with the req-* ID.
Use this section for end-to-end/change-level checks (especially for ops changes):
- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>
-->

Implementation acceptance (add regression tests before close; these are planned,
not evidence of implemented behavior):

- **Reference cases:** real workspace and children spanning all active states,
  verified closed SHA, ADR name/prefix, missing ID, unregistered project,
  registered but absent checkout, broken checkout and standalone warnings.
  Check normal/strict exits, stable digest and metadata-only/full JSON.
- **Close:** committed approved umbrella with multiple open children fails
  before any target/index edit, with or without apply; explicit override
  succeeds only when all other checks pass. Cover absent/unchecked children,
  ADRs, local refs, closed children, missing IDs and child backlinks so no
  circular closure dependency is introduced.
- **Explicit scope:** all four leaves work from isolated worktrees; explicit
  workspace beats implicit lookup, invalid roots fail even without refs,
  ambient paths are ignored and peer Git/config/worktree bytes remain unchanged.
  Include separated/equals flags, registry/help/schema and unsupported leaves.
- **Compatibility:** run the byte-integrity, CLI freeze and external wire tests
  with only the exact declared flag additions to expected help/diagnostics.
  Assert exact existing JSON for absent/local-only refs and close success.
- **Skill and GC:** validate the scope-routing section, child-first lifecycle
  and projected Living Spec line/requirement counts against 250/20 limits.

- Verified-by: `check:verify`
