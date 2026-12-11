# Remove historical workspace forms and reject retired selectors

## Context

Second child of the approved architecture change `chg-fsj9dy` (single current
contract, branch `arch/single-current-contract`). The first child
(`chg-06ykat`) retired the frozen CLI contract, so captured behavior no longer
pins these layers.

Vasco still reads every historical workspace form:

- the flat TOML workspace (`lasso.toml`, `project-defs/registry.toml`,
  `project-defs/<name>/project.toml`) through `src/legacy/toml.ts`, plus the
  `legacy-toml` capability and the `ts`/`legacy` workspace format split;
- the `lattice.config.ts` and `lasso.config.ts` root configs and the
  `lattice-dsl`/`lasso-dsl` helper import paths;
- the `LATTICE_*`, `LASSO_*` and `COLUMBUS_*` root, worktree-root and
  session-root environment fallbacks;
- the `lattice` and `lasso` executable links in the Nix packages, the
  `justfile` dev wrapper and CI, and the plugin hook's executable fallback;
- the `lattice`/`lasso` guard markers and the `.lattice.lock` registry lock.

Observed consumer state on Hawk: the agent environment sets
`LATTICE_WORKTREE_ROOT`, `COLUMBUS_WORKTREE_ROOT` and
`LATTICE_SESSION_WORKTREE_ROOT` next to their `VASCO_*` counterparts; Columbus
services and Falcon set `COLUMBUS_ROOT` without `VASCO_ROOT`; and the managed
guards of the Columbus workspace and its projects still carry the
`lasso-managed-git-guard` marker.

`COLUMBUS_ROOT` and `COLUMBUS_WORKTREE_ROOT` are also host variables of the
Columbus workspace read by Matrix, previews and Storybook. Vasco cannot reject
them whenever they are set without forbidding the host its own names.

## Scope

1. Delete `src/legacy/toml.ts`, the TOML loading and registration paths, the
   `WorkspaceFormat` split and the `legacy-toml` feature. Project registration
   always writes `project.ts` and regenerates `project-defs/index.ts`.
2. Accept only `vasco.config.ts` as the root config and only the `vasco-dsl`
   helper import paths (`schema/vasco-dsl/` or `vasco-dsl/`).
3. Read only `VASCO_ROOT`, `VASCO_WORKTREE_ROOT` and
   `VASCO_SESSION_WORKTREE_ROOT`.
4. **Retired environment selectors.** A retired variable is an error only when
   its current counterpart (or `--root` for the workspace root) is not set.
   When the current form is set, the retired variable is ignored, which is
   what it did before because the current form always took precedence. No
   command is therefore retargeted silently, and hosts that keep a Columbus
   variable for their own consumers keep working once they set the current
   one. The diagnostic `RETIRED_SELECTOR` names the retired variable and the
   current one, and exits 1.
   - Workspace root: `LATTICE_ROOT`, `LASSO_ROOT`, `COLUMBUS_ROOT` → `VASCO_ROOT`.
   - Worktree root: `LATTICE_WORKTREE_ROOT`, `LASSO_WORKTREE_ROOT`,
     `COLUMBUS_WORKTREE_ROOT` → `VASCO_WORKTREE_ROOT`.
   - Session roots: `LATTICE_SESSION_WORKTREE_ROOT`,
     `LASSO_SESSION_WORKTREE_ROOT` → `VASCO_SESSION_WORKTREE_ROOT`.
5. **Retired marker files.** Root discovery (explicit `--root`, `VASCO_ROOT` or
   the upward search) checks the selected directory for `lattice.config.ts`,
   `lasso.config.ts`, `lasso.toml`, `project-defs/registry.toml` and
   `project-defs/*/project.toml`. The upward search stops at the first
   directory holding a current or retired marker, so it never skips a retired
   workspace to reach an outer one. Any retired marker there fails with
   `RETIRED_SELECTOR` naming the file and its current form. Detection checks
   existence only and never reads the file. Spec-reference workspace lookup
   uses the same root resolution.
6. **Plugin hooks.** The pre-tool-use guard recognizes only current markers and
   denies with the same diagnostic when its workspace search stops at a
   retired marker. The hook command no longer falls back to `lattice` or
   `lasso` executables. Session-start context stops at a retired marker and
   reports it instead of a workspace.
7. **Packaging.** Remove the `lattice`/`lasso` links, the `packages.lattice`
   and `packages.lasso` outputs, their install checks, the dev-wrapper links
   and the CI invocations. Both the wrapped and the standalone package build.
8. **Guards and lock.** Recognize only `# vasco-managed-git-guard`; hooks with
   other markers are foreign and preserved. The registry lock becomes
   `<root>/.vasco.lock`.
9. **Outputs.** `doctor` reports only the current variables and drops
   `workspace_format`; `validate --format=json` drops `format`. The global
   `--root` description no longer mentions fallbacks.
10. Update README, CHANGELOG, conventions, examples and skills that describe
    the removed forms, and drop the stale `contract-freeze-v3` globs from the
    `cli` area in `specs/vasco-spec.ts`.

### Consumer preflight (CHANGELOG)

Before a consumer advances its Vasco pin past this change, in this order:

1. Run `vasco guard install` with the current pin in every workspace and
   project, which upgrades recognized older managed hooks to the current
   marker. Afterwards `vasco guard status` reports no outdated or foreign
   managed hooks.
2. Set the `VASCO_*` counterpart wherever a retired variable is set
   (Columbus: `VASCO_ROOT` for services and Falcon). Retired `LATTICE_*` and
   `LASSO_*` variables can then be removed.

Columbus performs this when it advances the pin; this repository does not
change Columbus.

### Out of scope

- Requirement legacy aliases such as `(LR-6)` are persisted spec grammar
  (invariant 5 of `chg-fsj9dy`) and stay.
- The `legacy` worktree classification names unregistered worktree locations,
  not a historical form, and stays.
- `api_version` and the `-v1` feature suffixes are child 3.

## Delta

### MODIFIED req-ytjcy4 @ sha256:1d43d5884aca: Workspace discovery and retired selectors

Resolve the workspace from explicit --root, then VASCO_ROOT, then an upward
search that stops at the first directory with a current or retired workspace
marker. The only workspace form is a `vasco.config.ts` root config with
TypeScript project manifests under project-defs/, loaded statically.
Retired selectors fail closed with a diagnostic naming the current form and
are never read: a retired root, worktree-root or session-root environment
variable when its current counterpart is unset, and a retired root config or
TOML manifest in the selected root. A retired variable is ignored when its
current counterpart is set. Retired selectors never retarget a command.

- Verified-by: `test:tests/workspace-and-cli.test.ts::retired root environment variables fail only when the current form is unset`
- Verified-by: `test:tests/workspace-and-cli.test.ts::retired marker files fail closed without being read and stop the upward search`
- Verified-by: `test:tests/workspace-and-cli.test.ts::retired worktree and session root variables fail only when the current form is unset`
- Verified-by: `check:verify`

### MODIFIED req-mvpbjw @ sha256:fb3fcd7e1d26: Serialized project registry and generated index

The per-project files under project-defs/ are authoritative. Serialize
add, rm and sync-index under the canonical workspace registry lock
`.vasco.lock`. Generate the sorted literal PROJECTS map and ProjectId union
in project-defs/index.ts; validate exact content parity without rewriting
it. Validate the workspace and projects before dependent index checks;
--typecheck is an optional TS compiler check. Unregistering a project
does not delete its checkout.

- Verified-by: `test:tests/workspace-and-cli.test.ts::add/rm/sync-index in TS workspace, concurrent adds, and read-only drift check`

### MODIFIED req-78rkdd @ sha256:7c4349d569d1: Portable managed Git guards

Install pre-commit, reference-transaction and pre-push as self-contained
POSIX shell hooks in the common Git hooks directory. By default refuse
stable-checkout commits, new shared stash writes, and deletion or
non-fast-forward changes to the protected local or remote default branch.
Linked worktree commits remain supported. Keep intentional maintenance
overrides explicit, never implicit in the runtime adapter.
Inspect guards without changing them; preserve custom hooks and custom
hooksPath, upgrade older hooks carrying the current managed marker, and
remove only managed ones. A hook with any other marker is a custom hook.
Git hook execution must not require Bun or Vasco.

- Verified-by: `test:tests/workspace-and-cli.test.ts::blocks primary commit, stash, and non-FF push while allowing linked worktree commits and preserving foreign hooks`
- Verified-by: `test:tests/workspace-and-cli.test.ts::hooks with retired managed markers are preserved as custom hooks`
- Verified-by: `check:verify`

### MODIFIED req-0gagxy @ sha256:e0cadc0a5382: Version and capability discovery

`vasco version --format=json` reports version, integer api_version (3),
build_revision, runtime and ordered features without loading a workspace.
Advertise only supported capabilities. Optional examples-v1 and paths follow
the [distribution discovery contract](../architecture/packaging-and-isolation.md).

- Verified-by: `test:tests/examples.test.ts::API v3 discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/spec-cli.test.ts::spec CLI help, pure bundle and argument diagnostics outside Git`

## Verification

- Verified-by: `check:verify`
- Verified-by: `manual:nix build of the wrapped and standalone packages installs only the vasco executable`
