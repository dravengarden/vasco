# Range area coverage and explicit warning allowances

## Goal

Allow area-level `requireSpec` without false-positive `SPEC_AREA_REQUIRES_CHANGE` warnings
after an approved change is closed or a Tier 1 contract sync is committed. Extend
`requiredAreaWarnings` for live range checks to reuse verified Git evidence rather than
require the deleted package to remain active; uncovered areas must still warn.

Give strict unified checks explicit warning allowances so the self-hosted gate can use
`vasco check --strict --allow-warning=STALE_CHANGE` instead of interpreting age warnings
outside the CLI. Preserve API v3, the frozen spec command interface and all other warning/error behavior.

## Delta

### MODIFIED req-tpc1as @ sha256:ec290425dc8a: Live check and area coverage

Report missing area specs unless a registered file/prefix has an existing Living Spec or active planned target.

- **Coverage trigger:** with opt-in `requireSpec`, two or more touched source paths or a touched
  registered contract require coverage; editing the map alone is not a contract touch.
  Warn if neither a matching active change nor qualifying range evidence covers the area.
- **Range evidence:** live `--base` checks also accept qualifying evidence from `base..HEAD`:
  - `Vasco-Closed:` — a verified archive with matching areas or targets.
  - `Vasco-Sync:` — a valid trailer naming a requirement in the area's Living Spec, with that spec changed by the same commit.
- Unrelated or invalid trailers, `Vasco-Editorial:`, prose mentions and out-of-range trailers never count.
  Evidence for one area must not clear another area's warning. Without qualifying range evidence
  retain the active-change rule; pure evaluation never reads Git.
- **Root:** live checks enforce spec root presence with `--require-specs` and reject loss of a spec root
  containing files in the Git baseline (explicit base or HEAD).
- Base checks include the historical barrier; write-barrier failures remain errors.
- Under `spec check --strict`, warnings fail; advisories do not.

- Verified-by: `test:tests/spec-core.test.ts::missing area spec warnings distinguish typos, existing specs and active planned targets`
- Verified-by: `test:tests/spec-core.test.ts::required areas warn on uncovered multi-file changes and configured CI targets resolve`
- Verified-by: `test:tests/unified-check.test.ts::root is optional without baseline files; require-specs checks absence even on an unborn branch`
- Verified-by: `test:tests/unified-check.test.ts::specs/README.md is neither a protected write-barrier path nor a contract touch`

### MODIFIED req-v25mk3 @ sha256:fe430ff36258: Exit and diagnostic contracts

Use the API's exit meanings: 0 success, 1 validation or operational failure, 2 invalid invocation.
Retain command-specific error/format behavior captured in the v3 fixtures, including legacy exceptions.

- Usage diagnostics identify the argument or flag problem and offer a registry-based correction
  where possible; supported structured operation diagnostics remain machine-readable.
- **Unified check only:** add repeatable `--allow-warning=<CODE>` (equals or separated value).
  Each occurrence takes one case-sensitive code fully matching `[A-Z][A-Z0-9_]*`; reject empty
  or malformed values, including comma lists and wildcard patterns, as invalid invocations (exit 2).
- Accumulate codes; duplicates have no additional effect. An unknown but well-formed code matches nothing.
- **Strict mode:** preserve warning severity for matching findings and promote every other warning to an error.
  Without `--strict`, the flag has no effect on check success.
- Never remove findings or downgrade actual errors. Preserve diagnostics in both human and JSON output
  and keep advisories non-blocking.
- Expose the flag in unified check help and schema through the command registry, not in `spec check`;
  retain API version 3.

- Verified-by: `test:tests/cli-registry.test.ts::schema usage errors preserve CLI parsing conventions`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`
- Verified-by: `check:verify`

## Verification

- **Range coverage (`tests/spec-core.test.ts`):** exercise real committed ranges in a `requireSpec` area.
  Close an approved, committed package, commit its delta and deletion with the emitted trailer,
  and assert strict base checks pass after the package is gone. Exercise a valid same-commit
  contract sync covering the area's spec and source paths.
- **Negative coverage:** reject invalid/missing archives, syncs with unrelated or nonexistent requirement IDs,
  source-only syncs, editorial trailers, incidental prose and trailers outside the range. Verify area isolation
  and that write-barrier failures remain errors; retain the active-change and pure-bundle coverage tests.
- **Allowances (`tests/unified-check.test.ts`):** exercise repeatable occurrences (equals and separated
  values), duplicates, unknown well-formed and malformed codes (including empty, comma-list and wildcard values),
  strict/non-strict modes and mixed warnings/errors/advisories. In JSON assert a permitted stale warning remains
  visible, a different warning fails the strict gate, and an actual error remains an error even when its code is allowed.
  Check human exit/output behavior as well as JSON.
- **Registry (`tests/cli-registry.test.ts`):** verify the list flag in unified check dispatch, help and schema
  and its absence from spec check. Keep all frozen CLI, wire, parser, digest and anchor tests passing.
- **Gates:** run `nix develop -c just verify` and the full range gate
  `vasco check --base <ref> --strict --require-specs --allow-warning=STALE_CHANGE`.
