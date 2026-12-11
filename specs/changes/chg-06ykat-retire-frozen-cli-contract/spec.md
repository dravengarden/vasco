# Retire the frozen CLI contract and legacy parser modes

## Context

First child of the approved architecture change `chg-fsj9dy` (single current
contract, branch `arch/single-current-contract`). It must land before any
other child breaks captured behavior.

`req-f98n72` keeps `tests/fixtures/contract-freeze-v3/` byte-exact and
forbids recapturing it. The fixture mixes two different things:

- `markdown.json` records Markdown parsing, requirement hashes and change
  digests. Archived change packages are re-verified with the current engine,
  so this is persisted grammar that must stay stable.
- `cli.json`, `wire.json` and `anchors.json` record CLI invocations, JSON
  consumer responses and anchor resolution as they were at one historical
  commit, including quirks. The registry keeps matching legacy modes: leaves
  that ignore `--help` (`help: "ignored"`), `project sync-index` ignoring all
  trailing arguments (`parser: "ignored"`), and `--format` accepting `yaml`
  and an empty value.

## Scope

1. Move `markdown.json` to `tests/fixtures/spec-grammar/` with its own
   integrity manifest and a test that replays its parsing and hashing cases.
   This fixture stays byte-exact.
2. Delete `cli.json`, the expected-side matcher `tests/contract-freeze-match.ts`,
   the capture script and the frozen CLI invocation suite. Current CLI
   behavior is covered by the existing registry, spec, doc and workspace CLI
   tests, extended below.
3. Keep the wire and anchor cases as ordinary current-behavior tests under
   unversioned names (`tests/fixtures/cli-wire.json`,
   `tests/fixtures/anchor-cases.json`); they may be updated deliberately when
   behavior changes. Rename `tests/contract-freeze-support.ts` to
   `tests/cli-sandbox.ts`.
4. Normalize the registry: remove the `ignored` help mode and parser, so every
   leaf prints its usage for `--help` and rejects unexpected arguments with a
   usage diagnostic; restrict `--format` to `table|json`; drop the schema's
   per-command `help` field and the legacy notes. The hook command keeps its
   envelope parser.
5. Rename the Living Spec `cli-api-v3.md` to `cli-api.md` (structure only).

`api_version` and the advertised `-v1` features stay until child 3; the
historical workspace forms stay until child 2.

## Delta

### REMOVED req-f98n72 @ sha256:dc2742049242: Preserve the frozen v3 contract

### MODIFIED req-j8r6bx @ sha256:b984f6960804: Dispatch semantics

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

### MODIFIED req-v25mk3 @ sha256:c7a9587f247e: Exit and diagnostic contracts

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
  allow-warning on both; retain API version 3.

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

### MODIFIED req-v5dp62 @ sha256:4a915f34a654: Explicit argument and flag shapes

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
- Declare `--allow-open-refs` as a boolean on `spec close` only. Both additions
  appear in registry-derived help and schema without changing API version.

- Verified-by: `test:tests/cli-registry.test.ts::registry argument shapes drive existing arity checks, including optional and variadic args`
- Verified-by: `test:tests/cli-registry.test.ts::dispatch parses each declared flag and default through the same registry`
- Verified-by: `test:tests/workspace-and-cli.test.ts::runCli returns version API 3 and guides 2-positional worktree create mistakes`
- Verified-by: `test:tests/spec-cli.test.ts::explicit workspace selection from isolated worktrees, flags and invalid roots`

### MODIFIED req-hx99pe @ sha256:8e94509b5790: Canonical hashes

Decode strict UTF-8 and hash canonical data with SHA-256.

- **Text:** remove one leading BOM, normalize CRLF/CR to LF, strip trailing ASCII spaces/tabs
  on each line and end with exactly one LF; preserve all other code points.
- **Baseline:** hash the full normalized requirement block; take the first 12 lowercase hex digits.
- **Change digest:** hash the concatenation of `vasco-spec-v1\0` (domain separator),
  canonical JSON (ordered id, kind, areas, targets, refs; sorted arrays, absent refs treated as empty),
  NUL and normalized Markdown. Return `sha256:<64 lowercase hex>`.
  Exclude non-governance metadata such as title, created and receipt fields.
- **Persisted grammar:** archived change packages are verified with the current engine, so
  Markdown parsing, requirement hashes, change digests and the `vasco-spec-v1` domain
  separator stay byte-stable. `tests/fixtures/spec-grammar/` records them with a complete
  integrity inventory and is never recaptured to hide drift.

- Verified-by: `test:tests/spec-core.test.ts::matches an independent SHA-256 vector and normalizes only allowed whitespace`
- Verified-by: `test:tests/spec-core.test.ts::all governance fields affect approval; non-governance receipt fields do not`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted grammar fixture integrity: exact bytes and complete file inventory without Git`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted Markdown parsing and canonical hashes match the recorded grammar`

## Verification

- Verified-by: `check:verify`
