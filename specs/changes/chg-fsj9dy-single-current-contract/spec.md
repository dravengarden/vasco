# Single current contract without compatibility layers

## Context

Vasco still carries compatibility layers from earlier product generations:

- `src/legacy/toml.ts` and the `legacy-toml` dual-format workspace parser;
- `lattice` and `lasso` executable aliases, configuration file names, DSL
  mirror paths, guard markers and `LEGACY_*` root environment fallbacks
  (`src/core/root.ts`, `src/core/projects.ts`, `src/core/guard.ts`,
  `src/core/worktree.ts`);
- the byte-exact `tests/fixtures/contract-freeze-v3/` fixtures and the frozen
  parser quirks required by `req-f98n72` and `req-j8r6bx`;
- the numeric `api_version` and `-v1` suffixes on advertised capabilities
  (`dsl-v1`, `spec-v1`, `cli-schema-v1`, `doc-graph-v1`, `doc-index-v1`,
  `check-fix-v1`, `examples-v1`).

Vasco has no external user base that needs parallel protocol generations.
Every layer above slows changes, enlarges the CLI and test surface, and adds
agent context that describes behavior nobody should use. The owner decided
that Vasco has no `v1`/`v2` product lines and maintains no compatibility.

This change is independent of the improvement-ratchet work in `chg-yzyq8b`
and lands first.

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
   marker. It does not read, parse or emit an alternative historical form.
2. Capability discovery reports unversioned feature names. Consumers detect
   features by name and pin Vasco by revision; there is no numeric API
   generation to negotiate.
3. A breaking cleanup lands in one Vasco commit together with its updated
   tests, Living Specs, packaging checks, conventions, skills and examples.
   Vasco does not keep a shim, alias or deprecation path for it.
4. **Fail closed on retired selectors.** Removing a fallback must never
   silently retarget a command. Before ordinary discovery, Vasco detects
   retired root environment variables and retired workspace or project
   marker files and fails with a diagnostic that names the current form. This
   is rejection-only detection: Vasco never reads their contents. The rule
   applies to workspace root resolution, worktree and session roots, implicit
   spec-reference discovery and plugin guard hooks.
5. **Persisted grammar is not a capability generation.** The existing
   single accepted DSL `version: 1` literal, digest domain separators (such
   as `vasco-doc-mv-v1`) and approval digest inputs stay byte-stable, because
   archived change packages are verified with the current engine. Only
   advertised discovery feature names lose their suffixes. Archive
   verification keeps its own tests, independent of the frozen CLI fixtures.

## Migration / Compatibility

### Child changes (in order)

Each child is an independently scoped change on `main`; each removes its
surface atomically with the requirements and tests that depended on it, and
verifies both the wrapped and the standalone package build.

1. **Retire the frozen CLI contract (`cli`, `spec-engine`):** remove
   `tests/fixtures/contract-freeze-v3/` and its capture script, replace
   `req-f98n72` with ordinary tests of current behavior, drop the frozen-quirk
   clauses of `req-j8r6bx`, keep archive verification tests, and rename the
   `cli-api-v3` Living Spec and area paths to an unversioned name. Nothing
   else may break captured behavior before this child lands.
2. **Remove historical workspace forms (`workspace`, `core-scope`,
   `plugins`):** remove `src/legacy/toml.ts`, `legacy-toml` detection,
   `lattice`/`lasso` names and executables, `LEGACY_*` fallbacks and legacy
   guard markers; add the fail-closed detection of invariant 4; update the
   Nix install checks, CI and plugin guard hooks in the same commit.
3. **Unversioned capability discovery (`cli`, `dsl`, `doc-graph`):** drop
   `api_version` and the advertised `-v1` suffixes from
   `vasco version --format=json` and other JSON envelopes, preserving the
   persisted grammar of invariant 5.

### Installed guard hooks

Once legacy markers are gone, a hook installed with one is treated as a
foreign hook and preserved, and setup reports partial installation as success,
so the old hook would keep running. Before any consumer advances its pin past
child 2, it runs one guard installation with its current Vasco pin in every
workspace and project common Git directory, which upgrades recognized older
managed hooks to the current marker. Child 2's release note states this
preflight, and its tests prove that current guards install cleanly and that
genuinely foreign hooks remain untouched.

### Downstream consumers

Matrix reads Vasco discovery output in two independent places: workspace
discovery and the Controller's spec-review evaluator, whose decoder requires
`api_version`. Workspace wrapper scripts also read it. The pin advance that
adopts child 3 updates both Matrix consumers, their normative contracts, and
an end-to-end test that inspects a change package and computes its approval
digest. This repository does not change those consumers.

### Delivery sequencing

This umbrella stays on its own branch while the children land on `main`,
because each child shares areas with it and `OVERLAPPING_CHANGES` fails the
strict product gate. After the last child, rebase the umbrella onto `main`,
bind the real verification anchors, obtain fresh approval of the resulting
digest, commit that checkpoint and close.

## Delta

### ADDED req-9v3x5n (LR-6): Single current contract

Vasco maintains one current contract across its CLI, JSON outputs, static
DSL, configuration files, environment variables, hook markers and plugin
surface. It does not keep parallel protocol generations, legacy configuration
formats, historical product aliases or frozen legacy behavior. Capability
discovery uses unversioned feature names; persisted grammar literals and
digest domains stay byte-stable so archived changes remain verifiable.
Retired selectors such as historical root environment variables and marker
files are detected without being read and fail with a diagnostic that names
the current form, so no command is silently retargeted. Breaking cleanups
land directly with their tests, packaging checks and documentation;
downstream consumers adopt them when they advance their Vasco pin.

- Verified-by: `test:tests/workspace-and-cli.test.ts::retired marker files fail closed without being read and stop the upward search`
- Verified-by: `test:tests/workspace-and-cli.test.ts::retired root environment variables fail only when the current form is unset`
- Verified-by: `test:tests/workspace-and-cli.test.ts::hooks with retired managed markers are preserved as custom hooks`
- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/cli-registry.test.ts::default JSON is deterministic, complete, read-only and independent of workspace discovery`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted Markdown parsing and canonical hashes match the recorded grammar`
- Verified-by: `test:tests/spec-core.test.ts::rejects squashed/missing archives, invalid approvals, undeleted packages and non-trailer prose`

## Verification

- Verified-by: `check:verify`
