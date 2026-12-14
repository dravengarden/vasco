# Deterministic monotonic ratchets: DSL, snapshots, comparison and governed transitions

## Goal

Implement the first child change of `chg-yzyq8b` (`req-7k4m2p` / LR-7): a
portable, zero-dependency contract for human-owned monotonic improvement
ratchets over deterministic Git tree snapshots.

Vasco owns the inert manifest grammar, Git-tracked baseline file, read-only
tree-addressed snapshot selection (`commit` and `staged`), built-in metrics over
Vasco-owned assets, bound external metric result verification, comparison
against the base revision in `vasco check`, ungoverned tightening, and explicit
human-approved governed transitions (`relax`, `redefine`, `remove`). Vasco never
executes project commands from the DSL and never measures untracked files or
host-dependent timing metrics.

Repositories without `vasco.ratchets.ts` in both the candidate snapshot and
comparison base observe zero new diagnostics.

## Target placement

- `req-r7c4k2` integrates into `specs/domains/dsl-contracts.md`.
- `req-r7a3v8` integrates into `specs/domains/cli-api.md`.
- `req-r7s2m9`, `req-r7b6n4` and `req-r7t8p5` integrate into a new Living Spec
  `specs/domains/ratchets.md`, registered under a new `ratchet` area
  (`paths: ["src/ratchet/**"]`, `specs: ["specs/domains/ratchets.md"]`,
  `requireSpec: true`) in `specs/vasco-spec.ts` before close.

## Delta

### ADDED req-r7c4k2: Inert ratchet manifest and baseline contracts

Optional repository-root `vasco.ratchets.ts` declares improvement ratchets
through `defineRatchets` in `src/dsl/ratchet-contracts.ts` (re-exported from
`vasco/dsl`), parsed solely by `parseInertTsContract` with pure literal
grammar, closed objects, frozen factories and full JSDoc with `@example`.

- **RatchetConfig (version 1):** requires `baseline` (clean repo-relative POSIX
  JSON path outside `.git` and `specs/changes/`) and a non-empty `ratchets` map
  keyed by lowercase kebab-case identifiers (`/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/`).
- **RatchetDefinition:** requires `direction` (`"lower"` or `"higher"`, derived
  via `defineEnum`), optional non-empty single-line `description`, and a closed
  `source` union:
  - Built-in: `{ kind: "builtin", metric }` for `"spec.unverified_requirements"`,
    `"spec.bloat_findings"`, `"spec.max_lines"` or `"doc.broken_links"`, or
    `{ kind: "builtin", metric: "file.lines", paths }` with unique non-empty
    clean repo-relative POSIX globs using area-glob grammar.
  - External: `{ kind: "external", resultFile, metric }` with a clean
    repo-relative POSIX path outside `.git` and a non-empty single-line key.
- **Baseline file:** closed JSON `{ version: 1, baselines, transitions? }` at
  `config.baseline`. `baselines` maps every declared ratchet ID 1-to-1 to a
  finite JSON number (rejecting missing or orphan entries, `NaN`, `Infinity`
  and `-0`).
- **Transition record:** closed object `{ ratchet, action, oldBound, newBound,
  oldDefinitionDigest, newDefinitionDigest, transitionDigest, reason, at, by }`,
  with `action` in `"relax" | "redefine" | "remove"`. `newBound` and
  `newDefinitionDigest` are `null` iff `action === "remove"`. `reason` and `by`
  are non-empty single-line strings; `at` is RFC 3339 UTC.
- **Canonical digests:** compute `definitionDigest` as
  `sha256("vasco-ratchet-def-v1\0" + canonicalJson({ id, direction, source }))`
  (sorted `paths`, excluding `description`), and `transitionDigest` as
  `sha256("vasco-ratchet-transition-v1\0" + canonicalJson({ ratchet, action,
  oldBound, newBound, oldDefinitionDigest, newDefinitionDigest }))`.

- Verified-by: `test:tests/dsl.test.ts::ratchet contracts enforce closed inert shapes, parity and canonical digests`

### ADDED req-r7s2m9: Tree-addressed snapshots and metric sources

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

### ADDED req-r7b6n4: Base comparison and governed monotonic transitions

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

### ADDED req-r7t8p5: Ratchet CLI, tightening and unified check integration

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

### ADDED req-r7a3v8: Ratchet commands and capability advertisement

Register the `vasco ratchet` command group (`snapshot`, `check`, `tighten`,
`approve`) and unified `check` flags (`--only` choice `ratchet`,
`--ratchet-snapshot=commit|staged`) in `src/cli/registry.ts` with explicit
mutation and confirmation metadata (`dry_run` on `tighten`). Advertise the
unversioned `"ratchet"` feature in `vasco version --format=json` and root
`vasco schema` (full ratchet semantics in `specs/domains/ratchets.md`).

- Verified-by: `test:tests/cli-registry.test.ts::ratchet command group and check flags are registered in dispatch, help and schema`

## Verification

- Verified-by: `check:verify`
