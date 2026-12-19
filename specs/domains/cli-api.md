# CLI API

### req-0gagxy: Version and capability discovery

`vasco version --format=json` reports version, build_revision, runtime and
ordered unversioned feature names without loading a workspace. There is no
numeric API generation: consumers detect features by name and pin Vasco by
revision. Advertise only supported capabilities. Optional examples and paths follow
the [distribution discovery contract](../architecture/packaging-and-isolation.md).

- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`

### req-q41wxc: One typed command registry

The ordered command tree in [src/cli/registry.ts](../../src/cli/registry.ts)
is the source of command lookup, flags, defaults, argument shapes, help,
mutation/confirmation metadata and schema introspection. Each dispatchable
leaf has a handler and no undeclared route is dispatchable. Keep help and
schema consistent with the registry rather than maintain another inventory.

- Verified-by: `test:tests/cli-registry.test.ts::complete ordered command tree with explicit mutation and confirmation metadata`
- Verified-by: `test:tests/cli-registry.test.ts::all supported CLI help is rendered from registry metadata`

### req-v5dp62: Explicit argument and flag shapes

Use declared positional arity (including optional and variadic arguments)
and named flags for secondary scope. In particular, worktree creation has
one name positional and a project flag, not two positional identifiers.
The standard flag parser supports separated and equals values, boolean
negation and explicit boolean values, and repeatable declared list flags;
unknown flags produce repair diagnostics. Preserve declared defaults. Every
leaf uses the standard parser except the hook command, which reads its
runtime envelope and keeps its own argument handling.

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
- Declare `--allow-open-refs` as a boolean on `spec close` only. Register
  `spec drop <chg-id> [--reason=<why>]` with standard spec JSON/table output
  flags, and `spec diff --base=<ref>` in registry-derived help and schema with
  `--json` and `--format=json|table|markdown` output choices.

- Verified-by: `test:tests/cli-registry.test.ts::registry argument shapes drive existing arity checks, including optional and variadic args`
- Verified-by: `test:tests/cli-registry.test.ts::dispatch parses each declared flag and default through the same registry`
- Verified-by: `test:tests/workspace-and-cli.test.ts::runCli returns version discovery and guides 2-positional worktree create mistakes`
- Verified-by: `test:tests/spec-cli.test.ts::explicit workspace selection from isolated worktrees, flags and invalid roots`

### req-dp2feb: Read-only schema introspection

`vasco schema [cmd] [sub]` defaults to JSON, supports human output and
never invokes the target or requires workspace discovery. Root JSON
contains features, global_flags, exit_codes and commands.
A targeted response equals the corresponding registry node, including
usage, args, flags, mutation and confirmation, exitCodes and help policy.
Unknown targets fail with a registry-derived diagnostic and suggestion
when meaningful.

- Verified-by: `test:tests/cli-registry.test.ts::default JSON is deterministic, complete, read-only and independent of workspace discovery`
- Verified-by: `test:tests/cli-registry.test.ts::human root, command, and subcommand schemas describe their metadata`
- Verified-by: `test:tests/cli-registry.test.ts::unknown targets exit 2 with registry-based UNKNOWN_COMMAND diagnostics and suggestions`

### req-j8r6bx: Dispatch semantics

Extract global root flags before command parsing; the last occurrence wins.
Support the root help and version aliases. Every command answers `--help`
with its registry-derived help; no leaf ignores `--help` or trailing
arguments.

- **Read-only doc root:** for `doc find`, `doc show`, `doc outline` and `doc refs`, resolve `--root`
  (or cwd) to the owning Git root when present; otherwise use the selected directory itself.
  Interpret relative targets and report file paths relative to that root.
- **Consistency:** both modes use the same filters, symbol resolution, exact Markdown slices,
  line spans, human/JSON output shapes and exit meanings (0 success, 1 missing/conflict/operational
  failure, 2 invalid invocation). Keep the four existing leaves.
- **Scope:** no new top-level command, workspace registration or write path. Do not broaden root
  requirements for spec lifecycle, check, fix, doc new/mv or other commands.

- Verified-by: `test:tests/cli-registry.test.ts::every leaf answers help and rejects trailing arguments through the registry`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less find composes filters and ranks symbols identically from cwd and --root`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less show, outline and refs preserve exact Markdown, normative spans and structural edges`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less exploration preserves missing, ambiguous and invalid invocation exits`
- Verified-by: `test:tests/doc-cli.test.ts::the selected Git-less directory is the root even when nested, and the last root flag wins`
- Verified-by: `test:tests/doc-cli.test.ts::check, fix, doc mutations and live spec commands remain Git-only`
- Verified-by: `test:tests/doc-cli.test.ts::schema/version retain the four read-only leaves alongside doc new and mv; human and JSON are supported`

### req-v25mk3: Exit and diagnostic contracts

Use the API's exit meanings: 0 success, 1 validation or operational failure, 2 invalid invocation.
An enumerated flag such as `--format` accepts only its declared choices; any other value,
including an empty one, is a usage error (exit 2) that lists the choices.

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
  allow-warning on both.
- On `worktree gc`, declare repeatable `--legacy-root=<dir>` in registry-derived help
  and schema and reject invalid `--legacy-root` or `--prune-ignored-path` values with
  usage exit 2 before planning.

- Verified-by: `test:tests/cli-registry.test.ts::schema usage errors preserve CLI parsing conventions`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`
- Verified-by: `check:verify`
- Verified-by: `test:tests/cli-registry.test.ts::format flags accept only declared choices and reject empty values`
- Verified-by: `test:tests/unified-check.test.ts::strict warning allowances retain findings, preserve errors and never block advisories`
- Verified-by: `test:tests/unified-check.test.ts::warning allowances reject empty, comma-separated, wildcard and malformed codes with usage errors`
- Verified-by: `check:test`
- Verified-by: `test:tests/cli-registry.test.ts::warning allowances and strict-specs are registered in dispatch, help, and schema`
- Verified-by: `test:tests/unified-check.test.ts::strict-specs gates spec warnings without gating brownfield docs`
- Verified-by: `test:tests/spec-cli.test.ts::spec check warning allowances validate known codes and preserve warning severity`
- Verified-by: `test:tests/workspace-and-cli.test.ts::validateLegacyRoots and CLI reject every invalid legacy-root as a usage error`

### req-s7tarr: Complete structured output and compact tables

For supported JSON modes, keep stdout parseable and separate status messages
from the payload. Complete pending stdout/stderr writes at CLI shutdown,
including large pipe responses; tolerate an early-closing reader without
a spurious diagnostic. Normalize multiline/tabular cell text before sizing
columns and avoid padding the final column.

- Verified-by: `test:tests/spec-cli.test.ts::spec check and eval-bundle drain complete large JSON via real pipes, including early-closing readers`
- Verified-by: `test:tests/spec-cli.test.ts::table cells normalize line breaks and tabs before measuring widths and never pad the last column`

### req-dzcbwd: Spec JSON projections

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
  rows. Successful mutating `spec close` retains exactly id, trailer, checkpointCommit
  and appliedPaths; failures use existing structured diagnostic arrays.

- Verified-by: `test:tests/spec-cli.test.ts::spec CLI defaults to metadata-only JSON, supports full source on demand and renders compact tables`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`
- Verified-by: `test:tests/spec-cli.test.ts::explicit workspace selection from isolated worktrees, flags and invalid roots`

### req-wa8xrz: Mutation confirmation metadata

Declare mutation capabilities and confirmation modes in the registry.
Require --yes for removing a project registration, worktree or managed
Git guards. Worktree GC plans without --yes. Document new/move and fix
support an explicit read-only --dry-run. Commands with conditional
mutation (such as spec check with anchor repair) advertise that capability
even when the default path is read-only.

- Verified-by: `test:tests/cli-registry.test.ts::complete ordered command tree with explicit mutation and confirmation metadata`
- Verified-by: `check:verify`

### req-3w6q8p: Compact live spec responses

Register these opt-in forms in help and schema. Each returns one JSON
object with exactly the fields below plus optional `advisories` as in the
ordinary response. Retain full top-level `diagnostics` in original order.
Reuse the same evaluation, flags, side effects and exit decision, including
workspace, base, strictness, allowances and repair where supported.
Filtering status never suppresses repository errors.

- `vasco spec status --json --summary` returns `{status, diagnostics}`.
  Copy the ordinary status array unchanged, including digest and optional
  refStates. An empty array is valid.
- `vasco spec status <chg-id> --json` returns the same shape with exactly
  one active row by exact ID. Malformed, missing from the active set,
  archived or nonunique IDs yield the usual structured `CHANGE_NOT_FOUND`
  error array and exit 1.
- `vasco spec check --json --diagnostics-only` returns
  `{ok, diagnostics, anchorFixes, fixedAnchors}` from the ordinary result.
- `vasco spec audit --json --summary` returns `{diagnostics, headroom}`
  plus `overlappingFiles`, `uncoveredAreas` and `uncoveredSummary` exactly
  when present, preserving order, caps and totals. In Living Spec index
  order emit one headroom row `{path, remainingLines, remainingReqs}`
  per file. Subtract lineCount and requirements.length respectively from
  L1 maxLines and maxReqs (defaults 300 and 25 independently). Keep signed
  integers, including zero and negative values.

Accept `--format=json` like `--json`. Both new boolean flags default false.
Reject a projection with table output, enabled `--include-text`, status ID
plus summary, extra positionals or flags on other commands with usage exit
2 before any writes. Preserve all unprojected output and pure bundle data.

- Verified-by: `test:tests/spec-cli.test.ts::compact status preserves digests and selects one active change`
- Verified-by: `test:tests/spec-cli.test.ts::diagnostics only preserves check decisions and validates before repair`
- Verified-by: `test:tests/spec-cli.test.ts::audit summary preserves coverage and signed headroom without wire drift`

### req-r7a3v8: Ratchet commands and capability advertisement

Register the `vasco ratchet` command group (`snapshot`, `check`, `tighten`,
`approve`) and unified `check` flags (`--only` choice `ratchet`,
`--ratchet-snapshot=commit|staged`) in `src/cli/registry.ts` with explicit
mutation and confirmation metadata (`dry_run` on `tighten`). Advertise the
unversioned `"ratchet"` feature in `vasco version --format=json` and root
`vasco schema` (full ratchet semantics in `specs/domains/ratchets.md`).

- Verified-by: `test:tests/cli-registry.test.ts::ratchet command group and check flags are registered in dispatch, help and schema`

### req-c6x4p9: Workspace context and project CLI registration

Register the read-only `vasco context` command (`[--format=table|json]`) in
`src/cli/registry.ts` and advertise the unversioned `"context"` feature in
`vasco version --format=json` and root `vasco schema`. Remove
`vasco project sync-index`. Update `vasco project add` to accept
`--source=clone|inline` (default `clone`), required `--description`, optional
`--path`, repeatable `--tag`, `--repo-url`, and `--default-branch`. Update
`vasco project list` to accept `--all` (default), `--selected`,
`--state=present|not_cloned|not_selected|broken`,
`--access=read-write|read-only`, and `--format=table|json|paths0` (rejecting
conflicting `--all` with `--selected` as usage exit 2). Update
`vasco project path <name>` to accept `--format=plain|json`.

- Verified-by: `check:verify`
