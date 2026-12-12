# Compact JSON projections for spec agents

## Motivation and scope

With 44 Living Specs, the top-level index in `vasco spec status --json`
truncated an agent's view before it could read the change digest. Agents
saved large responses to temporary files and used jq filters such as
`del(.evaluation)` and `keys, .summary, .overlaps, .uncoveredAreas`.
The actual audit field is `overlappingFiles`, and check has a top-level index.

This Tier 2 feature projects existing live results at the CLI boundary.
Audit can compute headroom from lineCount, requirements and config in the
same evaluation. Exclude doc find count and path-prefix summaries because
they need separate DocGraph queries. No new evaluation mode, pagination,
persistent cache, unified check flags or changes to validation policy.

## Compatibility and acceptance

The downstream controller consumes `spec eval-bundle --stdin` and `version`.
Keep both wire contracts unchanged. Preserve byte-for-byte default and
full-source JSON for identical inputs. Only registry help and schema need
to reflect the new arguments. The planned tests below must compare projected
values and exits with ordinary responses on the same fixtures.

- Exercise 44 Living Specs, zero and multiple changes, qualified refs,
  an unknown ID and unrelated errors. Assert exact keys and full digests.
- Exercise strict warnings with and without allowances, anchor repair,
  empty diagnostics, invalid combinations before repair and JSON aliases.
- Compare audit coverage with and without optional groups, including capped
  lists, and check default and configured limits below, at and over budget.
  Snapshot existing output bytes and exercise pure evaluation outside Git.

## Delta

### MODIFIED req-dzcbwd @ sha256:d27263454da8: Spec JSON projections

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

### ADDED req-3w6q8p: Compact live spec responses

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
