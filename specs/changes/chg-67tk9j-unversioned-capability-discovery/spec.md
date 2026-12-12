# Unversioned capability discovery

## Context

Third and last child of the approved architecture change `chg-fsj9dy`
(single current contract, branch `arch/single-current-contract`). Children
`chg-06ykat` and `chg-478rz1` retired the frozen CLI contract and the
historical workspace forms.

Discovery still advertises a numeric protocol generation: `vasco version`,
`vasco doctor` and the root of `vasco schema` report `api_version: 3`, the
human version, doctor and schema output print `API 3`, and seven features
carry a `-v1` suffix (`dsl-v1`, `spec-v1`, `cli-schema-v1`, `doc-graph-v1`,
`doc-index-v1`, `check-fix-v1`, `examples-v1`). The Nix install checks, CI,
README, AGENTS.md, docs, conventions, examples and skills tell consumers to
check `api_version == 3` and the suffixed names. Invariant 2 of `chg-fsj9dy`
replaces this with unversioned feature names and pinning by revision.

## Scope

1. Remove `api_version` from `vasco version --format=json`,
   `vasco doctor --format=json` and the root JSON of `vasco schema`, and drop
   the `API <n>` text from their human output. Delete `API_VERSION` and the
   `apiVersion` parameter of the schema builder.
2. Rename the advertised features without the suffix, keeping their order:
   `dsl`, `spec`, `cli-schema`, `doc-graph`, `doc-index`, `check-fix` and the
   optional `examples`. Unsuffixed features (`bun-ts`, `ts-contracts`,
   `validate`, `doctor`, `worktree-print-path`) stay. Old names are not
   emitted as aliases.
3. **Persisted grammar stays byte-stable** (invariant 5 of `chg-fsj9dy`): the
   DSL `version: 1` literal and the `vasco-spec-v1` change-digest domain are
   not capability names and do not change, so archived change packages keep
   their digests.
4. Update the wrapped and standalone Nix install checks and CI to require the
   unsuffixed features and the absence of `api_version`; the standalone check
   still requires that `examples` is not advertised.
5. Update tests and the `cli-wire.json` fixture; rename the tests whose names
   mention `API v3` / `API 3`, and drop the "without changing API version" and
   "retain API version 3" clauses from the CLI Living Spec.
6. Update README, AGENTS.md, CHANGELOG, docs, conventions, examples and the
   spec-migrate skill so they tell consumers to check feature names and pin
   Vasco by revision.

### Downstream consumers (CHANGELOG)

Matrix workspace discovery, the Controller's spec-review evaluator (whose
decoder requires `api_version`) and workspace wrapper scripts read this
output. They must stop requiring `api_version` and switch to the unsuffixed
feature names in the same pin advance that adopts this change. This
repository does not change them.

### Out of scope

- The decision record `adr-tgtp0w` keeps its historical wording.
- `chg-fsj9dy` lists `dsl` and `doc-graph` as areas of this child; no code
  under `src/dsl/` or `src/doc/` advertises a versioned name, so neither area
  changes.

## Delta

### MODIFIED req-0gagxy @ sha256:b34aeb9283e5: Version and capability discovery

`vasco version --format=json` reports version, build_revision, runtime and
ordered unversioned feature names without loading a workspace. There is no
numeric API generation: consumers detect features by name and pin Vasco by
revision. Advertise only supported capabilities. Optional examples and paths follow
the [distribution discovery contract](../architecture/packaging-and-isolation.md).

- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`

### MODIFIED req-v5dp62 @ sha256:3ad48d20ac07: Explicit argument and flag shapes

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
  appear in registry-derived help and schema.

- Verified-by: `test:tests/cli-registry.test.ts::registry argument shapes drive existing arity checks, including optional and variadic args`
- Verified-by: `test:tests/cli-registry.test.ts::dispatch parses each declared flag and default through the same registry`
- Verified-by: `test:tests/workspace-and-cli.test.ts::runCli returns version discovery and guides 2-positional worktree create mistakes`
- Verified-by: `test:tests/spec-cli.test.ts::explicit workspace selection from isolated worktrees, flags and invalid roots`

### MODIFIED req-dp2feb @ sha256:152d4e6b6506: Read-only schema introspection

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

### MODIFIED req-v25mk3 @ sha256:f07eb17bb509: Exit and diagnostic contracts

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

### MODIFIED req-hrk10x @ sha256:a579df90bbe6: Knowledge-base discovery

The wrapped distribution includes `examples/` and `conventions/` beside
the bundled script in `share/vasco/`. The standalone binary need not
include them. Advertise the `examples` feature and the knowledge-base `paths`
in version JSON only when both directories are available at the
distribution's discovery location, independent of cwd or pinned-source
environment hints.

- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/examples.test.ts::bundle discovery requires both sibling directories and ignores env/cwd decoys`

### MODIFIED req-8n3mfw @ sha256:ff4966b12712: Portable, right-sized spec skills

Provide spec for day-to-day specification work and spec-migrate for
incremental brownfield adoption. Require the CLI `spec` capability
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

- Verified-by: `test:tests/spec-cli.test.ts::spec skill scope routing is exact and child-first`

### MODIFIED req-88xsnn (LR-1) @ sha256:f1cf33930951: Runtime and orchestrator ownership

Live conversations, plans, reviews, memories and session execution belong to
agent runtimes and external orchestrators. Vasco owns repository contracts
and Git-backed change history, not mirrors of ephemeral execution state.
The retired work-item command stays outside the product command surface.

- Verified-by: `test:tests/cli-registry.test.ts::complete ordered command tree with explicit mutation and confirmation metadata`
- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`

## Verification

- Verified-by: `check:verify`
- Verified-by: `manual:nix build of the wrapped and standalone packages passes their install checks for unsuffixed features without api_version`
