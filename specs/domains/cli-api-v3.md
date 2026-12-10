# CLI API v3

### req-0gagxy: Version and capability discovery

`vasco version --format=json` reports version, integer api_version (3),
build_revision, runtime and ordered features without loading a workspace.
Preserve existing features, including spec-v1 and legacy-toml, and advertise
only supported capabilities. Optional examples-v1 and paths follow the
[distribution discovery contract](../architecture/packaging-and-isolation.md).

- Verified-by: `test:tests/examples.test.ts::API v3 discovers source examples independently of cwd and rejects the retired command`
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
- Verified-by: `test:tests/spec-cli.test.ts::explicit workspace selection from isolated worktrees, flags and invalid roots`

### req-dp2feb: Read-only schema introspection

`vasco schema [cmd] [sub]` defaults to JSON, supports human output and
never invokes the target or requires workspace discovery. Root JSON
contains api_version, features, global_flags, exit_codes and commands.
A targeted response equals the corresponding registry node, including
usage, args, flags, mutation and confirmation, exitCodes and help policy.
Unknown targets fail with a registry-derived diagnostic and suggestion
when meaningful.

- Verified-by: `test:tests/cli-registry.test.ts::default JSON is deterministic, complete, read-only and independent of workspace discovery`
- Verified-by: `test:tests/cli-registry.test.ts::human root, command, and subcommand schemas describe their metadata`
- Verified-by: `test:tests/cli-registry.test.ts::unknown targets exit 2 with registry-based UNKNOWN_COMMAND diagnostics and suggestions`

### req-j8r6bx: Preserve compatibility dispatch semantics

Extract global root flags before command parsing; the last occurrence wins.
Preserve root help and version aliases, including their existing handling of trailing arguments.

- Keep frozen legacy help/parser policies explicit in the registry (including ignored trailing arguments
  for project sync-index and the hook command's distinct help precedence and argument errors).
- **Read-only doc root:** for `doc find`, `doc show`, `doc outline` and `doc refs`, resolve `--root`
  (or cwd) to the owning Git root when present; otherwise use the selected directory itself.
  Interpret relative targets and report file paths relative to that root.
- **Compatibility:** both modes use the same filters, symbol resolution, exact Markdown slices,
  line spans, human/JSON output shapes and exit meanings (0 success, 1 missing/conflict/operational
  failure, 2 invalid invocation). Keep the four existing leaves and API version 3.
- **Scope:** no new top-level command, workspace registration or write path. Do not broaden root
  requirements for spec lifecycle, check, fix, doc new/mv or other commands.

- Verified-by: `test:tests/cli-registry.test.ts::legacy help, root extraction and parser precedence remain explicit`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less find composes filters and ranks symbols identically from cwd and --root`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less show, outline and refs preserve exact Markdown, normative spans and structural edges`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less exploration preserves missing, ambiguous and invalid invocation exits`
- Verified-by: `test:tests/doc-cli.test.ts::the selected Git-less directory is the root even when nested, and the last root flag wins`
- Verified-by: `test:tests/doc-cli.test.ts::check, fix, doc mutations and live spec commands remain Git-only`
- Verified-by: `test:tests/doc-cli.test.ts::schema/version retain the four read-only leaves alongside doc new and mv; human and JSON are supported`

### req-v25mk3: Exit and diagnostic contracts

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
- Verified-by: `test:tests/cli-registry.test.ts::warning allowances and strict-specs are registered in dispatch, help, and schema`
- Verified-by: `test:tests/unified-check.test.ts::strict-specs gates spec warnings without gating brownfield docs`
- Verified-by: `test:tests/spec-cli.test.ts::spec check warning allowances validate known codes and preserve warning severity`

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
  rows. Successful `spec close` retains exactly id, trailer, checkpointCommit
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

### req-f98n72: Preserve the frozen v3 contract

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
