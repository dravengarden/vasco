# Single current contract without compatibility layers

## Context

Vasco still carries compatibility layers from earlier product generations:

- `src/legacy/toml.ts` and the `legacy-toml` dual-format workspace parser;
- `lattice` and `lasso` executable aliases, configuration file names, DSL
  mirror paths, guard markers and `LEGACY_*` environment fallbacks
  (`src/core/root.ts`, `src/core/projects.ts`, `src/core/guard.ts`);
- the byte-exact `tests/fixtures/contract-freeze-v3/` fixtures and the frozen
  parser quirks required by `req-f98n72` and `req-j8r6bx`;
- the numeric `api_version` and `-v1` capability suffixes (`dsl-v1`,
  `spec-v1`, `cli-schema-v1`, `doc-graph-v1`, `doc-index-v1`,
  `check-fix-v1`, `examples-v1`, `vasco-doc-mv-v1`).

Vasco has no external user base that needs parallel protocol generations.
Every layer above slows changes, enlarges the CLI and test surface, and adds
agent context that describes behavior nobody should use. The owner decided
that Vasco has no `v1`/`v2` product lines and maintains no compatibility.

This change is independent of the improvement-ratchet work in `chg-yzyq8b`
and can land first.

## Options & Trade-offs

1. **Keep frozen compatibility (status quo):** safe for unknown consumers, but
   every contract change keeps paying for fixtures, aliases and dual parsers.
2. **Deprecate with a grace period:** warns before removal, yet keeps both
   paths alive and tested for the whole period; no consumer needs that time.
3. **Single current contract with coordinated consumer cutover
   (Recommended):** remove the layers directly. Known consumers update when
   they advance their Vasco pin. Pinned consumers keep working on their old
   pin until they choose to upgrade.

## Decision & Invariants

1. Vasco accepts exactly one current form of each CLI surface, JSON output,
   DSL manifest, configuration file name, environment variable and hook
   marker. It does not read or emit an alternative historical form.
2. Capability discovery reports unversioned feature names. Consumers detect
   features by name and pin Vasco by revision; there is no numeric API
   generation to negotiate.
3. A breaking cleanup lands in one Vasco commit together with its updated
   tests, Living Specs, conventions, skills and examples. Vasco does not keep
   a shim, alias or deprecation path for it.
4. Unsupported historical inputs fail with a diagnostic that names the
   current form (for example the current configuration file name), not with
   silent fallback.
5. Existing schema `version` literals in DSL manifests may remain only as a
   single accepted value that identifies the file format; no second value is
   ever accepted alongside it.

## Migration / Compatibility

Implement the removal through child changes, each one closing the affected
requirements in the same commit:

1. **Workspace and guards (`workspace`):** remove `src/legacy/toml.ts`,
   `legacy-toml` detection, `lattice`/`lasso` file names, `LEGACY_*`
   environment fallbacks and legacy guard markers. Hooks installed with a
   legacy marker are treated as foreign hooks; the release note tells
   operators to rerun `vasco setup` in affected repositories.
2. **CLI contract (`cli`):** remove `tests/fixtures/contract-freeze-v3/` and
   its capture script, replace `req-f98n72` with ordinary tests of current
   behavior, drop the frozen-quirk clauses of `req-j8r6bx`, and rename the
   `cli-api-v3` Living Spec and area paths to an unversioned name.
3. **Capability discovery (`cli`, `dsl`, `doc-graph`):** drop `api_version`
   and the `-v1` suffixes from `vasco version --format=json` and other JSON
   envelopes.

Downstream consumers known to read the removed fields (a Controller
projection that checks `api_version` and `spec-v1`, and workspace wrapper
scripts) update in the same pin advance that adopts the new Vasco revision.
They are not changed by this repository.

Close this change after the child changes land, binding the verification
anchors below to the tests that prove the legacy inputs are rejected.

## Delta

### ADDED req-9v3x5n (LR-6): Single current contract

Vasco maintains one current contract across its CLI, JSON outputs, static
DSL, configuration files, environment variables, hook markers and plugin
surface. It does not keep parallel protocol generations, legacy configuration
formats, historical product aliases or frozen legacy behavior. Capability
discovery uses unversioned feature names. Breaking cleanups land directly with
their tests and documentation; downstream consumers adopt them when they
advance their Vasco pin. Unsupported historical inputs fail with a diagnostic
that names the current form.

- Verified-by: `manual:bind to the legacy-input rejection and capability discovery tests added by the retirement child changes before close`

## Verification

- Verified-by: `check:verify`
