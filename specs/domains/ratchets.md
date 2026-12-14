# Deterministic monotonic ratchets

The ratchet engine lives in [src/ratchet/](../../src/ratchet/index.ts) and
evaluates the inert manifest declared in
[Static TypeScript DSL contracts](dsl-contracts.md#req-r7c4k2-inert-ratchet-manifest-and-baseline-contracts).

### req-r7s2m9: Tree-addressed snapshots and metric sources

Evaluate every ratchet solely over a tree-addressed Git snapshot (`"commit"`
for `HEAD^{tree}`, `"staged"` for the Git index tree); never measure untracked
files or unstaged working-tree edits.

- **Read-only Git snapshots:** `"commit"` resolves `HEAD^{tree}` via hardened
  read-only Git queries (failing cleanly on an unborn branch). `"staged"` reads
  `git ls-files --stage -z`, rejects unmerged conflict stages (`stage !== 0`)
  and computes the exact Git tree OID in pure TypeScript (matching
  `git write-tree` for SHA-1 and SHA-256 repositories) without writing
  `.git/objects` or taking an index lock. Read `vasco.ratchets.ts` and
  `config.baseline` from the selected snapshot's blobs.
- **Built-in metrics:** compute purely from regular tracked blobs in the
  selected snapshot:
  - `spec.unverified_requirements`: Living Spec requirements with zero
    `Verified-by:` anchors.
  - `spec.bloat_findings`: Living Spec L1 bloat findings (`maxLines`/`maxReqs`).
  - `spec.max_lines`: maximum line count across Living Specs (`0` when none).
  - `doc.broken_links`: DocGraph broken local links and fragments.
  - `file.lines`: total line count across regular tracked files matching
    `source.paths` (`0` when none match; non-UTF-8 matched blob fails closed).
- **Bound external results:** read `source.resultFile` from the worktree via
  contained regular-file checks (no symlinks or path escape) as strict UTF-8
  closed JSON `{ version: 1, tree, metrics }` where `tree` is a 40- or
  64-lowercase-hex OID and `metrics` maps keys to finite numbers. Vasco never
  executes project commands from the DSL. Missing file, malformed JSON, missing
  metric key or `tree !== snapshotTreeOid` fails closed with structured errors
  (`RATCHET_RESULT_MISSING`, `RATCHET_RESULT_INVALID`,
  `RATCHET_RESULT_TREE_MISMATCH`).

- Verified-by: `test:tests/ratchet.test.ts::staged snapshot tree OID matches git write-tree read-only and ignores untracked files`
- Verified-by: `test:tests/ratchet.test.ts::built-in metrics evaluate snapshot blobs and external results require matching tree OID`

### req-r7b6n4: Base comparison and governed monotonic transitions

Compare candidate measurements against the candidate baseline and compare the
candidate manifest and baseline against the comparison base.

- **Comparison base:** use `--base=<ref>` (`<ref>^{commit}`) when supplied
  (including merge-time CI checks against the target branch). When omitted,
  `"staged"` compares against `HEAD` (when present) and `"commit"` performs a
  steady-state check against its own committed baseline.
- **Regression check:** require `measured <= bound` for `"lower"` and
  `measured >= bound` for `"higher"`; emit `RATCHET_REGRESSION` on failure.
- **Transition classification:** for each ratchet declared in the base tree:
  - Absent in candidate (including removal of `vasco.ratchets.ts`): `remove`.
  - Different `definitionDigest` (direction reversal, scope narrowing or any
    source change): `redefine`.
  - Worse bound (`newBound > oldBound` for `"lower"`, `newBound < oldBound` for
    `"higher"`): `relax`.
  - Unchanged definition with tighter or equal bound, or a newly added ratchet:
    ungoverned.
- **Governed approval:** every `relax`, `redefine` or `remove` transition
  requires a newly added `RatchetTransitionRecord` in the candidate baseline
  file (absent from base, preventing replay) whose fields and
  `transitionDigest` match exactly. In `"commit"` mode with `--base`, verify
  across `base..HEAD` that the commit introducing the governed change adds that
  matching record in the same commit. When `vasco.ratchets.ts` is removed, look
  up the removal record at the base's `config.baseline` path; deleting both
  fails closed. Unapproved transitions emit
  `RATCHET_TRANSITION_APPROVAL_REQUIRED` including the computed
  `transitionDigest`.

- Verified-by: `test:tests/ratchet.test.ts::tightening is ungoverned while relax, redefine and remove require a same-commit transition approval`
- Verified-by: `test:tests/ratchet.test.ts::base comparison catches regressions, manifest deletion and replayed transition records`

### req-r7t8p5: Ratchet CLI, tightening and unified check integration

Provide deterministic CLI commands for snapshot discovery, checking,
tightening and explicit human approval, and integrate ratchets into
`vasco check`.

- `vasco ratchet snapshot [--snapshot=commit|staged] [--format=table|json]`
  (read-only): emit `{ snapshot, tree }` for external gate scripts.
- `vasco ratchet check [--base=<ref>] [--snapshot=commit|staged] [--format=table|json]`
  (read-only): evaluate ratchets and base transitions; emit
  `{ ok, snapshot, tree, base, results, pendingTransitions, diagnostics }` and
  exit 0 on pass, 1 on validation/regression/unapproved transition, 2 on usage
  error.
- `vasco ratchet tighten [--snapshot=commit|staged] [--ratchet=<id>]... [--dry-run] [--format=table|json]`
  (mutating, `dry_run` confirmation): tighten strictly improved bounds in the
  working-tree baseline file using atomic writes and canonical sorted JSON
  keys while preserving existing `transitions`. Never relax a bound; honor
  `--dry-run` with zero writes.
- `vasco ratchet approve <id> --digest=<sha256:...> --reason=<text> [--by=<identity>] [--base=<ref>] [--snapshot=commit|staged] [--format=table|json]`
  (mutating): verify `<id>` has a pending governed transition matching
  `--digest` and atomically append its `RatchetTransitionRecord` to the
  working-tree baseline file. Never self-compute or auto-supply `--digest`.
- **Unified `vasco check`:** add `"ratchet"` to `--only` (included by default)
  and `--ratchet-snapshot=commit|staged` (default `"commit"`). Repositories
  without `vasco.ratchets.ts` in both candidate and base emit zero ratchet
  diagnostics. Ratchet findings are repo-level and never hidden by `--changed`.

- Verified-by: `test:tests/ratchet.test.ts::ratchet CLI tighten, approve, snapshot and unified check integration`
