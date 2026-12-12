# Preview spec close without repository writes

## Motivation and scope

During chg-67tk9j, four stale test references and a relative link that
broke only in the destination Living Spec prompted an agent to build a
temporary checkout. Another agent read vasco.js to discover where ADDED
blocks land. Show the actual placement, patch and expected findings before
any write, including when renamed tests invalidate the old target.

This is a Tier 2 lifecycle feature. The live command can reuse close planning
and run the existing document checks separately on projected files. It
preserves the parser isolation decision, authority boundaries, approval
model and archive format. No Tier 3 migration or new architecture is needed.

## Compatibility and non-goals

Keep existing JSON defaults byte-compatible, including real close success
and error responses. The downstream controller's `spec eval-bundle --stdin` and
`version` contracts remain unchanged. No draft approval bypass, automatic
link rewrite, test execution, target creation, persistent preview, Git
checkout, simulated closing commit or guarantee against later I/O failures.

## Acceptance

Use the planned tests below on identical snapshots including HEAD, index,
working files, evidence, workspace observations and clock.

- Compare JSON and human previews with a real close using --apply on a
  disposable twin. Applying the preview patch must reproduce every resulting
  file byte and deletion, including the managed map and extra package files.
  Check the real staged deletions separately. Include manual placement,
  removals, alias preservation and ambiguous multi-target additions.
- Rename four tests. Replace stale anchors in the delta, retain an unrelated
  broken link and introduce a link valid only at the source. Compare both
  diagnostic snapshots with independent checks before and after real close.
  Cross both bloat thresholds. Repeat with an unresolved surviving anchor
  and compare the actual rejection. Verify invalid flags and output keys.
- On success and failure, instrument writes and compare worktree contents,
  modes, untracked and ignored files, raw Git index, HEAD, refs, objects and
  approval receipts before and after. Include stale approval, dirty package,
  open child refs with and without override and conflicting target edits.

## Delta

### MODIFIED req-6b69re @ sha256:35fa8bc7e12e: Integrate deltas before closing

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

### ADDED req-7y2m9j: Read-only close preview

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
