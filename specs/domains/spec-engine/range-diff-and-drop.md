# Specification engine: range-native diff and non-shipped drop

See [core and lifecycle](core-and-lifecycle.md) for normative Markdown syntax
and [validation and barriers](validation-and-barriers.md) for live area checks
and cross-repo reference resolution.

### req-4d7p9m: Non-shipped change drop and single-package error isolation

Provide `vasco spec drop <chg-id> [--reason=<why>]` to remove any active change
package without requiring approval, a committed checkpoint, or baseline
alignment (including malformed or drifted packages).

- Stage deletion via `git rm -rf` for tracked package files and remove any
  remaining untracked package directory cleanly; never create a commit
  automatically.
- Emit `Vasco-Dropped: <chg-id>`, report sorted `removedPaths` and local
  `inboundRefs`, and reserve dropped IDs against reuse by `spec new`.
- Distinguish `Vasco-Dropped:` from `Vasco-Closed:` in local and cross-repo
  reference checks: referencing a dropped change produces `DROPPED_SPEC_REF`
  (never treated as delivered, and never bypassed by `--allow-open-refs`).
- Isolate package-scoped errors belonging to unrelated sibling `chg-*` packages
  so a broken or drifted proposal never blocks `approve`, `amend`, `delta-init`,
  `close`, or `drop` on another valid change, while preserving direct ID and
  concurrent-delta conflicts.

- Verified-by: `test:tests/spec-core.test.ts::dropSpec exits any active package state without approval, reports inbound refs, and marks refs dropped`
- Verified-by: `test:tests/spec-core.test.ts::cross-repo dropped child refs are observed as dropped and rejected instead of treated as closed`
- Verified-by: `test:tests/spec-core.test.ts::single-package error isolation prevents an unrelated broken proposal from blocking approve, amend, delta-init, or close`
- Verified-by: `test:tests/spec-cli.test.ts::spec drop CLI removes active packages without approval, emits Vasco-Dropped, and reports inbound refs`

### req-8r2f5k: Range-native Living Spec diff and co-mutation review flags

Provide `vasco spec diff --base=<ref> [--json | --format=json|table|markdown]`
(and pure `diffSpecs` / `formatSpecDiffMarkdown`) to derive Living Spec
requirement deltas directly from `merge-base(base, HEAD)` to the working tree,
compatible with Squash & Merge, Rebase, and Merge Commits.

- Classify requirement-level changes as `ADDED`, `MODIFIED` (distinguishing
  normative edits, verbatim file moves, and anchor-only edits), or `REMOVED`,
  along with per-requirement anchor additions, removals, and downgrades.
- Compute a canonical `contractDigest` (`sha256:<64-hex>` with domain separator
  `vasco-spec-diff-v1\0`) over normative requirement text excluding
  `Verified-by:` anchor lines, so anchor updates and verbatim moves do not
  invalidate contract review digests.
- Emit deterministic bidirectional co-mutation review flags:
  - `CONTRACT_CHANGED_WITHOUT_TEST_CHANGE`: normative requirement changed while
    none of its hinted `test:` anchor files changed in the range.
  - `ANCHORED_TEST_CHANGED_WITHOUT_CONTRACT_CHANGE`: a hinted `test:` anchor
    file changed while none of the requirements anchored to it changed
    normatively.
  - `ANCHOR_DOWNGRADED_TO_MANUAL`: executable verification was downgraded to
    `manual:` or removed without replacement.
  - `CONTRACT_REMOVED`: an existing Living Spec requirement was removed.
- Support `--format=markdown` to emit a deterministic PR/MR comment body
  prefixed with `<!-- vasco:spec-diff -->` so CI templates can upsert a single
  review summary without external formatting scripts.

- Verified-by: `test:tests/spec-core.test.ts::specDiff computes requirement deltas, anchor-invariant contractDigest, and bidirectional co-mutation review flags`
- Verified-by: `test:tests/spec-core.test.ts::pure diffSpecs is deterministic without Git`
- Verified-by: `test:tests/spec-core.test.ts::formatSpecDiffMarkdown renders idempotent PR/MR summary with escaped cells and empty state`
- Verified-by: `test:tests/spec-cli.test.ts::spec diff and range-native spec check CLI report requirement deltas, co-mutation flags, and pass on Squash & Merge`
- Verified-by: `test:tests/spec-cli.test.ts::spec diff --format=markdown renders PR/MR comment output and rejects invalid formats`
