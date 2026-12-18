# Minimal top-level workspace layout, hidden .vasco internals, and AI-first context

## Context

The current Vasco workspace layout forces every managed repository into two
parallel directory trees (`project-defs/<id>/project.ts` + generated
`project-defs/index.ts`, and `projects/<id>/`), places internal lock state
(`.vasco.lock`) at the repository root, and mirrors the static DSL under
`schema/vasco-dsl/` (polluting root-level code search with thousands of lines of
vendored DSL code).

In practice, multi-repository workspaces operated by both humans and autonomous
coding agents exhibit five core needs:

1. **Direct, clean root topology:** Humans and agents entering a workspace want
   minimal governance entrypoints at root (`README.md`, `AGENTS.md`, `.agents/`,
   `specs/`, optional `docs/`, `vasco.config.ts`) with managed projects
   appearing natively at top level by default (`./<id>`) rather than buried
   under a mandatory `projects/` prefix, while still supporting custom layouts.
2. **Hidden tool mechanics:** Vasco's mirrored DSL, machine-local overrides, and
   runtime lock state are tool internals that belong inside `.vasco/` with a
   strict tracked-vs-untracked boundary, not scattered across the root.
3. **Machine-local selection, external storage, and read-only checkouts:**
   Multi-host workspaces need a single host-independent declarative registry in
   Git while allowing each machine to select a subset of projects, place
   specific clones on external mounts/pools, or mark a present clone strictly
   read-only.
4. **AI as a first-class workspace consumer:** Coding agents operating inside
   linked workspace worktrees or host-filtered checkouts routinely suffer from
   blind-spot hallucinations (`rg` silently skipping gitignored clones or
   unselected projects), ambiguous project intent, guessed paths, or accidental
   edits to vendored DSL mirrors and externally managed local overlays.
5. **Single current contract (`req-9v3x5n` / LR-6):** Vasco pins consumers by
   revision and maintains exactly one current contract without `v2` protocol
   generations, dual-format parsers, or dual-version hooks.

## Options & Trade-offs

### 1. Repository composition model: independent clones vs Git submodules / subtrees

- **Git submodules (rejected):** Couples directory topology to commit pinning,
  causes constant dirty gitlinks in parent status under concurrent child
  development, breaks linked `git worktree` flows (detached HEADs and empty
  directories across session worktrees), and prevents symlinking external
  storage or omitting host-excluded clones without Git typechange errors.
- **Git subtrees (rejected):** Pollutes workspace history and destroys
  independent public/private repository boundaries.
- **Bare repos + worktrees only (rejected):** Less ergonomic for Nix flakes,
  IDEs, direnv, and tools expecting an ordinary stable checkout path.
- **Independent ordinary clones + declarative manifest (chosen):** Preserves
  independent Git histories, fast concurrent worktrees, host-local selection,
  and external storage overlays. Cross-repo commit pinning belongs to consumer
  lockfiles (such as `flake.lock`), not Git gitlinks.

### 2. Project registry storage: per-project files vs inline map in `vasco.config.ts`

- **Keep `project-defs/<id>/project.ts` + generated `project-defs/index.ts` (rejected):**
  Creates dozens of tiny boilerplate directories, requires codegen
  (`vasco project sync-index`) and parity drift checks, and scatters workspace
  topology across dozens of files that agents must scan individually.
- **Single inline `projects` map in `vasco.config.ts` (chosen):** One compact,
  static TypeScript file becomes the sole Workspace Atlas. Making
  `defineWorkspace<const T extends WorkspaceConfig>(config: T): T` generic lets
  downstream TypeScript derive `type ProjectId = keyof typeof config.projects`
  directly with zero codegen and zero `sync-index` command.

### 3. Project kind discriminator: implicit `{}` vs explicit `source`

- **Implicit `{}` for in-repo projects (rejected):** Ambiguous to LLMs and
  reviewers (omitted `repo` vs intentional in-repo directory); old
  `kind: "external" | "subdir"` also becomes misleading when every project is a
  top-level subdirectory.
- **Explicit `source: "clone" | "inline"` with required single-line `description` (chosen):**
  States Git-history ownership unambiguously (`clone` requires `repo`; `inline`
  forbids `repo` and `defaultBranch`), while mandatory concise descriptions make
  `vasco.config.ts` self-documenting without maintaining rotting prose tables in
  `AGENTS.md`.

### 4. Versioning: parallel v1/v2 support vs single current contract

- **Dual v1/v2 schemas and hooks (rejected):** Violates `req-9v3x5n` (LR-6),
  multiplies parser/hook attack surface, and delays cleanup indefinitely.
- **Single current contract with `version: 1` (chosen):** Keeps `version: 1`
  with the unified schema, retires `project-defs/` as a fail-closed
  `RETIRED_SELECTOR`, and lets downstream workspaces adopt the new layout
  atomically when advancing their pinned Vasco revision.

## Decision & Invariants

1. **Minimal root, native top-level projects, optional `docs/`:**
   - Root holds human/AI entrypoints (`README.md`, `AGENTS.md`, `.agents/`,
     `specs/`, optional `docs/`, `vasco.config.ts`), `.gitignore`, and hidden
     `.vasco/`. Deployable sites or infrastructure trees are ordinary
     `source: "inline"` projects, not ad-hoc root exceptions.
   - `layout.root` defaults to `"."` (projects resolve to `./<id>` unless
     overridden by `layout.root` or per-project `path`).
   - Workspace-level tool configs that walk upward (such as `package.json`,
     `bunfig.toml`, linter configs) should be kept out of the workspace root or
     narrowly scoped so they do not hijack sibling clones that lack their own
     config.
2. **Three strictly separated authorities:**
   - **Declarative Git registry (`vasco.config.ts`, `vasco project list --all`):**
     Complete, host-independent project catalog used by CI, cross-repo schema
     ownership validation, and static tooling.
   - **Machine-local overlay (`.vasco/local.json`, `vasco context`, `vasco project list --selected`, `vasco setup`):**
     Host-local project selection (`include`/`exclude`), out-of-tree placement
     (`path`), and access policy (`access: "read-write" | "read-only"`).
   - **External runtime orchestrators:** Live sessions and task state remain
     outside Vasco (`req-88xsnn`).
3. **Strict `.vasco/` tracked-vs-untracked boundary:**
   - `.vasco/.gitignore` (tracked) ignores `local.json` and `state/`.
   - `.vasco/dsl/` (tracked) is the canonical consumer mirror of `src/dsl/`
     (replacing `schema/vasco-dsl/` and `vasco-dsl/`), carrying a do-not-edit
     mirror banner.
   - `.vasco/local.json` (untracked; may be a read-only file or symlink managed
     by an external host manager) holds machine-local overlay settings.
   - `.vasco/state/workspace.lock` (untracked) replaces root `.vasco.lock` with
     a PID + `bootId` self-healing atomic lock.
4. **Canonical path & physical uniqueness safety:**
   - Reserved root governance names cannot be claimed as project paths.
   - Project canonical paths must be pairwise disjoint (no identical, nested, or
     ASCII case-fold colliding paths).
   - Present clones must have unique `realpath` and `git-common-dir` identities
     and be ordinary checkouts (`.git` directory, not a linked worktree).
   - Root `.gitignore` carries a Vasco-managed clone block with no trailing
     slashes (matching both directories and symlinks) and literal glob escaping,
     backed by a workspace `pre-commit` guard rejecting undeclared gitlinks
     (`mode 160000`) and staged `.vasco/local.json` or `.vasco/state/*` paths.
5. **AI-first context without guesswork:**
   - `vasco context --format=json` reports workspace identity, strict
     `instanceRoot` resolution (`$VASCO_INSTANCE_ROOT` -> `git-common-dir`
     ending in `/.git` with `vasco.config.ts` -> `null`), per-project orthogonal
     status (`state`, `location`, `access`, `edit`), and explicit `coverage`
     (`inCwdTree`, `atInstanceRoot`, `external`, `unverifiable`, and
     `searchRoots` covering root governance paths plus present projects).
   - `vasco project path <id>` fails non-zero with structured error codes
     (`PROJECT_NOT_SELECTED`, `PROJECT_NOT_CLONED`, `PROJECT_BROKEN`,
     `INSTANCE_ROOT_UNAVAILABLE`, `UNKNOWN_PROJECT`) and never prints a guessed
     path.
6. **Zero-eval static parser parity:**
   - `parseInertTsContract` rejects unknown or malformed string/template escape
     sequences so static parsing matches JS/TS runtime evaluation exactly.
   - `defineWorkspace<const T extends WorkspaceConfig>(config: T): T` preserves
     literal project IDs for downstream `keyof typeof config.projects`.

## Target placement

- `req-vyc584` and `req-vvjwdd` update `specs/domains/dsl-contracts.md`.
- `req-ytjcy4`, `req-mvpbjw`, `req-rkb8fx`, `req-78rkdd`, `req-e2y7nf`, and
  `req-81mfp1` update `specs/domains/workspace-and-guards.md`.
- `req-w4v9k2`, `req-w7p3m8`, and `req-w2c8n5` integrate into a new Living Spec
  `specs/domains/workspace-layout-and-context.md`, registered under the
  `workspace` area in `specs/vasco-spec.ts` before close.
- `req-c6x4p9` integrates into `specs/domains/cli-api.md`.
- `req-k4t9kh` updates `specs/domains/spec-engine/validation-and-barriers.md`.
- `req-mfg4mv` updates `specs/domains/plugins-and-ecosystem.md`.

## Migration / Compatibility

Per `req-9v3x5n` (LR-6), this change lands as a single current contract in
Vasco without parallel schema versions or dual-format readers:

- **Breaking surface changes in Vasco:**
  - `vasco.config.ts` gains required `projects` and optional `layout`;
    `defineProject`, `ProjectKind`, `ExternalProject`, `SubdirProject`,
    `project-defs/`, `project-defs/index.ts`, and `vasco project sync-index` are
    removed.
  - Canonical DSL mirror path moves from `schema/vasco-dsl/` / `vasco-dsl/` to
    `.vasco/dsl/` (standalone single-repo specs continue to accept `"vasco/dsl"`
    and Vasco's own `src/dsl/`).
  - Workspace lock path moves from `.vasco.lock` to `.vasco/state/workspace.lock`.
  - Any workspace containing `project-defs/` fails closed with
    `RETIRED_SELECTOR` naming `vasco.config.ts`.
  - `vasco-hooks` (`PreToolUse` and `SessionStart`) and `vasco-core`'s `project`
    skill move cleanly to the single current contract.
- **Downstream adoption sequence (owned by each consuming workspace):**
  1. Decouple host tooling, CI path policies, and runtime orchestrators from
     hardcoded `project-defs/` and `projects/` paths.
  2. Advance the pinned Vasco revision together with migrating `vasco.config.ts`,
     `.vasco/dsl/`, `.vasco/.gitignore`, managed `.gitignore`, and removing
     `project-defs/`. A workspace may set `layout: { root: "projects" }`
     temporarily to separate manifest migration from moving clone directories on
     disk, then drop `layout.root` to adopt native top-level checkouts.
  3. Run `vasco guard install` to upgrade managed `pre-commit` hooks to enforce
     undeclared-gitlink and `.vasco/` staging protection.

## Delta

### MODIFIED req-vyc584 @ sha256:490524cc899d: Pure literal grammar

Only literal data may appear in the helper argument: objects with static
keys, arrays, strings (including uninterpolated templates), finite numbers,
booleans and null. Reject executable expressions, additional statements,
spreads, computed or duplicate keys, `__proto__`, `toJSON`, template
interpolation, and unknown or malformed string/template escape sequences so
static parsing matches JavaScript/TypeScript runtime string evaluation. Reject
compiler suppression directives in authored contract comments, including
ts-nocheck, ts-ignore and ts-expect-error.

- Verified-by: `test:tests/dsl.test.ts::rejects @ts-nocheck, @ts-ignore, @ts-expect-error, spreads, duplicate keys, and runtime expressions`
- Verified-by: `test:tests/dsl.test.ts::new shapes use exactly the same inert helper allowlist and pure literal rules`
- Verified-by: `check:verify`

### MODIFIED req-vvjwdd @ sha256:6b85352d6d2a: Workspace and project schemas

WorkspaceConfig version 1 is the sole workspace contract. It contains `name`
(lowercase kebab-case, disjoint from all keys in `projects`), `runtimes`
(unique list of `antigravity`, `claude`, `codex`, `grok`), optional `layout`
(`{ root?: string }`, clean repo-relative POSIX prefix or `"."`, defaulting to
`"."`), and `projects` (closed map keyed by lowercase kebab-case project IDs).
`defineWorkspace<const T extends WorkspaceConfig>(config: T): T` freezes and
returns its exact literal type so consumers derive `keyof typeof config.projects`
without generated index files. Remove `defineProject`, `ExternalProject`, and
`SubdirProject`.

Each project entry is discriminated by `source` (`"clone" | "inline"` via
`defineEnum`), requires a trimmed single-line `description` (1–120 chars, no
control characters), and optionally declares clean repo-relative `path`, unique
clean `tags`, and flat primitive `meta` (`Record<string, string | number | boolean>`
with finite numbers). `"clone"` projects require a credential-free Git `repo`
URL (local paths only when enabled by the validator caller) and accept optional
`defaultBranch` (clean branch name without whitespace, `refs/` prefix or leading
`-`; defaults to `"main"`). `"inline"` projects forbid `repo` and
`defaultBranch` with `?: never`. Keep the workspace schema closed and separate
from SpecConfig.

- Verified-by: `test:tests/dsl.test.ts::validateWorkspaceConfig rejects collision with registered project IDs`
- Verified-by: `test:tests/dsl.test.ts::nested objects are closed and path, ID, timestamp, receipt and array invariants hold`
- Verified-by: `check:verify`

### MODIFIED req-ytjcy4 @ sha256:49c293643cc9: Workspace discovery and retired selectors

Resolve the workspace from explicit `--root`, then `VASCO_ROOT`, then an upward
search that stops at the first directory with a current or retired workspace
marker. The only workspace form is a root `vasco.config.ts` with inline
`projects`, loaded statically through the canonical `.vasco/dsl/` (or
`"vasco/dsl"`) helper allowlist. Retired selectors fail closed with a
diagnostic naming the current form and are never read: a retired root,
worktree-root or session-root environment variable when its current counterpart
is unset, a retired root config (`lattice.config.ts`, `lasso.config.ts`,
`lasso.toml`), or any `project-defs/` directory or manifest in the selected
root. A retired variable is ignored when its current counterpart is set.
Retired selectors never retarget a command.

- Verified-by: `test:tests/workspace-and-cli.test.ts::retired root environment variables fail only when the current form is unset`
- Verified-by: `test:tests/workspace-and-cli.test.ts::retired marker files fail closed without being read and stop the upward search`
- Verified-by: `test:tests/workspace-and-cli.test.ts::retired worktree and session root variables fail only when the current form is unset`
- Verified-by: `check:verify`

### MODIFIED req-mvpbjw @ sha256:8e5e27c56b36: Serialized inline project registry

`vasco.config.ts` is the sole authoritative declarative project registry.
Serialize `project add` and `project rm` under the self-healing workspace
registry lock `.vasco/state/workspace.lock`, rewriting `vasco.config.ts`
deterministically with sorted project keys and reconciling the managed root
`.gitignore` block atomically. Remove `project-defs/index.ts` generation and
`vasco project sync-index`. `vasco validate` performs pure read-only validation
of `vasco.config.ts`, path invariants, `.vasco/local.json` (when present),
managed `.gitignore` parity, and optional `--typecheck`. Unregistering a
project never deletes its checkout.

- Verified-by: `check:verify`

### MODIFIED req-rkb8fx @ sha256:59a82c02791b: Stable checkouts and setup

Resolve each project's canonical path from per-project `path` or
`<layout.root>/<id>` (`<id>` when `layout.root` is `"."`). `vasco setup`
operates only on locally selected `"clone"` projects (respecting
`.vasco/local.json` selection and external `path` overrides), bootstrapping
missing ordinary Git checkouts on their resolved default branch (`main` if
omitted), installing Git guards unless `--no-guards` is passed, and reconciling
the managed `.gitignore` block. For an external `path` override, `setup`
verifies or clones at the external target and maintains a canonical workspace
symlink when absent, rejecting any unrelated non-symlink occupant rather than
replacing it. Keep setup idempotent for existing ordinary Git checkouts and
reject non-checkouts or linked worktrees at clone destinations. `"inline"`
projects are workspace-owned directories, never clones, and always resolve
inside the current worktree.

- Verified-by: `test:tests/workspace-and-cli.test.ts::resolves external stable checkout from linked workspace worktree`
- Verified-by: `check:verify`

### MODIFIED req-78rkdd @ sha256:9de7fa861346: Portable managed Git guards

Install `pre-commit`, `reference-transaction` and `pre-push` as self-contained
POSIX shell hooks in the common Git hooks directory. By default refuse
stable-checkout commits, new shared stash writes, and deletion or
non-fast-forward changes to the protected local or remote default branch. In
the workspace repository, `pre-commit` also refuses staged undeclared gitlinks
(`mode 160000`) and staged `.vasco/local.json` or `.vasco/state/*` entries
(unless explicitly overridden with `VASCO_ALLOW_GITLINK=1` for gitlinks).
Compare a local update that carries no expected old value with the ref's
current value. Linked worktree commits remain supported. Keep intentional
maintenance overrides explicit, never implicit in the runtime adapter. Inspect
guards without changing them; preserve custom hooks and custom `hooksPath`,
upgrade older hooks carrying the current managed marker, and remove only
managed ones. A hook with any other marker is a custom hook. Git hook
execution must not require Bun or Vasco.

- Verified-by: `test:tests/workspace-and-cli.test.ts::blocks primary commit, stash, and non-FF push while allowing linked worktree commits and preserving foreign hooks`
- Verified-by: `test:tests/workspace-and-cli.test.ts::refuses non-fast-forward default branch updates with or without an old value`
- Verified-by: `test:tests/workspace-and-cli.test.ts::hooks with retired managed markers are preserved as custom hooks`
- Verified-by: `check:verify`

### MODIFIED req-e2y7nf @ sha256:80110a868593: Optional harness mutation guardrails

Normalize supported Claude, Codex and Grok tool envelopes to shared
`PreToolUse` policies. Allow provably read-only shell calls first; reject
mutating calls targeting protected stable checkouts, any project marked
`access: "read-only"` in `.vasco/local.json`, and recognized high-risk Git
operations. Discover registered primary checkouts exclusively from the single
current contract (`vasco.config.ts` plus `.vasco/local.json`, resolving
symlinks and external `path` overrides) and optional host-configured
`protected_primaries`, not an assumed filesystem root or `projects/` layout.
Fail closed when discovery encounters a retired marker (`project-defs/`), an
invalid workspace or local overlay config, or a registry conflict. Malformed
JSON input is denied. This is a defense-in-depth guardrail, not an arbitrary
shell sandbox.

- Verified-by: `test:tests/hooks.test.ts::normalizes Grok/Claude/Codex tool envelopes in combined hook`
- Verified-by: `test:tests/hooks.test.ts::classifies read-only vs mutating shell commands accurately`
- Verified-by: `test:tests/hooks.test.ts::blocks high-risk Git and wrapper invocations while allowing safe forms`
- Verified-by: `test:tests/hooks.test.ts::protects registered checkouts using the public workspace config or root`
- Verified-by: `test:tests/hooks.test.ts::does not treat / as a stable checkout when no workspace root or config exists`

### MODIFIED req-81mfp1 @ sha256:3db752088abc: Informational startup context

`SessionStart` reports local workspace, worktree, mutation-fence, and cached
Git facts, not live task state or remote freshness; it performs no fetch. Detect
retired markers (including `project-defs/`) without reading them. When inside a
Vasco workspace, probe `vasco context --format=json` with a bounded timeout to
identify protected primaries, read-only checkouts, and compact coverage counts
(present vs unverifiable projects). For repositories with specs, probe support
for `spec status` with a bounded timeout and emit only an active change
directory count. Omit optional hints cleanly when the binary or tools are
missing or a probe times out.

- Verified-by: `test:tests/hooks.test.ts::reports active changes only for repositories with supported specs`
- Verified-by: `check:verify`

### ADDED req-w4v9k2: Hidden .vasco directory, local overlay, and authority separation

Hide all Vasco-owned workspace internals under `.vasco/` with a strict tracked
versus untracked boundary and separate declarative registry authority from
machine-local overlay policy.

- **Tracked contents:** `.vasco/.gitignore` (ignoring `local.json` and `state/`)
  and `.vasco/dsl/` (the canonical consumer mirror of `src/dsl/`, each file
  carrying a generated-mirror do-not-edit banner). `vasco validate` checks that
  `.vasco/.gitignore` covers `local.json` and `state/` when `.vasco/` exists.
- **Untracked runtime lock:** `.vasco/state/workspace.lock` serializes registry
  mutations using `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`. Its JSON payload
  records `{ pid, bootId, created }` (`bootId` from
  `/proc/sys/kernel/random/boot_id` when available, else `null`). Stale locks
  reclaim automatically when `bootId` differs from the current host boot or the
  same-boot `pid` is no longer alive.
- **Untracked local overlay (`.vasco/local.json`):** Optional closed JSON file
  (regular file or read-only symlink) with `version: 1`, optional single-line
  `managedBy`, optional `include` and `exclude` selector arrays (exact project
  IDs or `tag:<tag>`), and optional `projects` map keyed strictly by registered
  project IDs with `{ selected?: boolean, path?: string, access?: "read-write" | "read-only" }`.
  Reject unknown keys, unknown project IDs, malformed selectors, invalid `path`
  values, or `path` overrides on `"inline"` projects.
- **Selection & access precedence:** Without `include`, all declared projects
  are selected; with `include`, only matching projects are selected. `exclude`
  always overrides `include`. Explicit `projects[id].selected` overrides
  `include`/`exclude` for that specific project ID. `access` defaults to
  `"read-write"`; `"read-only"` projects remain inspectable when present on
  disk but are refused for mutations, worktree creation, and automatic
  fast-forward pulls.
- **Authority separation:** `vasco.config.ts` (`vasco project list --all`, the
  default) is the complete, host-independent declarative registry for CI and
  cross-repo validation. `.vasco/local.json` (`vasco project list --selected`,
  `vasco context`, `vasco setup`) governs local selection, placement, and
  access without altering the declarative catalog.

- Verified-by: `check:verify`

### ADDED req-w7p3m8: Path reservation, physical uniqueness, and managed root .gitignore

Protect top-level workspace layouts from governance collisions, symlink
aliasing, and untracked-clone pollution.

- **Reserved root governance paths:** No project's canonical path may equal or
  reside inside `.git`, `.vasco`, `.agents`, `.claude`, `.codex`,
  `.claude-plugin`, `specs`, `docs`, `vasco.config.ts`, `vasco.ratchets.ts`,
  `.gitignore`, `README.md`, `AGENTS.md`, or `CLAUDE.md`.
- **Canonical path invariants:** Every project's resolved canonical path must
  be a clean repo-relative POSIX path (not `.`, no `..`, backslashes, or NUL).
  Reject duplicate canonical paths, ancestor/descendant nesting between any two
  projects, and ASCII case-fold collisions (`Foo` vs `foo`). Reject `"inline"`
  projects containing a nested `.git` entry.
- **Runtime physical uniqueness:** Across all present `"clone"` checkouts
  (following symlinks and `.vasco/local.json` external `path` overrides), verify
  that each resolves to a distinct `realpath` and distinct `git-common-dir` and
  is an ordinary checkout (`.git` directory, not a linked worktree `.git` file).
  Report collisions or broken checkouts as `state: "broken"` with a structured
  reason rather than silently aliasing two projects.
- **Managed root `.gitignore` block:** Maintain a deterministic block delimited
  by `# vasco:managed-clones:start` and `# vasco:managed-clones:end` in the
  workspace root `.gitignore`, listing every `"clone"` project's canonical path
  sorted lexicographically, prefixed with `/` and **without** a trailing `/`
  (so symlinks to external storage are ignored identically to directories), with
  Git ignore metacharacters (`\`, `[`, `]`, `*`, `?`, `#`, `!`) escaped
  literally. `vasco validate` and `vasco check` verify block parity read-only
  (and check `git check-ignore --no-index` inside Git repositories);
  `vasco project add`, `project rm`, `setup`, and `fix` update the block
  atomically.

- Verified-by: `check:verify`

### ADDED req-w2c8n5: AI-first workspace context and structured project resolution

Provide a deterministic, read-only, fetch-free context surface so humans and
coding agents observe exact workspace coverage and edit boundaries without
blind-spot hallucinations or guessed paths.

- **Strict `instanceRoot` resolution:** When invoked inside a linked workspace
  worktree, resolve `instanceRoot` in exact order:
  1. `$VASCO_INSTANCE_ROOT` if set (must be an existing directory containing
     `vasco.config.ts`; an invalid value fails closed with a structured error).
  2. Parent directory of `git rev-parse --path-format=absolute --git-common-dir`
     only when that path ends with `/.git` and its parent contains
     `vasco.config.ts`.
  3. Otherwise `instanceRoot: null` (never guess from bare/snapshot common dirs
     or unrelated directories).
  When invoked at the primary workspace root, `instanceRoot` equals `root`.
- **`vasco context [--format=table|json]`:** Emits workspace metadata (`name`,
  `root`, `cwd`, `instanceRoot`, `inLinkedWorktree`, `runtimes`), `localOverlay`
  (`present`, `path`, `managedBy`), ordered `projects` array, and explicit
  `coverage`. Each project entry carries `id`, `source`, `description`, `tags`,
  optional `defaultBranch` / `meta`, `canonicalPath`, `resolvedPath` (`string | null`),
  and orthogonal status fields:
  - `state`: `"present" | "not_cloned" | "not_selected" | "broken"`
  - `location`: `"worktree" | "instance" | "external" | null`
  - `access`: `"read-write" | "read-only"`
  - `edit`: `"allowed" | "worktree-required" | "read-only"` (`"allowed"` for
    `"inline"` projects in a linked worktree; `"worktree-required"` for primary
    stable checkouts; `"read-only"` when local overlay sets `access: "read-only"`
    or the checkout is absent/broken)
  - optional `reason` (e.g. `excludedBy`, `instance_root_unavailable`,
    `physical_collision`).
- **Explicit `coverage`:** Reports `inCwdTree`, `atInstanceRoot`, `external`,
  `unverifiable` (every `not_selected`, `not_cloned`, or `broken` project with
  `id`, `state`, and `reason`), and `searchRoots` (existing root governance
  paths such as `vasco.config.ts`, `specs`, `docs`, `.agents` plus all
  `present` project paths, deduplicated for safe `xargs -0 -r` cross-repo
  search).
- **Structured `vasco project path <id>`:** Supports `[--format=plain|json]`
  (default `plain`). On exit 0 in `plain` mode, prints only the resolved
  absolute path. When a project cannot be resolved (`UNKNOWN_PROJECT`,
  `PROJECT_NOT_SELECTED`, `PROJECT_NOT_CLONED`, `PROJECT_BROKEN`,
  `INSTANCE_ROOT_UNAVAILABLE`), exits 1 with a structured diagnostic naming the
  exact code and cause, and never outputs a guessed path.

- Verified-by: `check:verify`

### ADDED req-c6x4p9: Workspace context and project CLI registration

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

### MODIFIED req-k4t9kh @ sha256:653da5cc9200: Repository and cross-repository references

Resolve local active/closed change IDs and ADR names or prefixes.

Resolve project-qualified refs against the named workspace root or registered
projects. Derive a deterministic per-ref observation from the local checkout
and its reachable Git history, without fetching or writing peer files.

| Observation | Evidence / validation |
|---|---|
| `active` | Active package; use its derived Draft, Approved or Amended state. |
| `closed` | Unique valid Git closure archive; report its closing commit SHA. |
| `resolved_adr` | Existing ADR by name or prefix; no change lifecycle state. |
| `missing` | Unregistered prefix or absent ID in an intact local checkout; error `MISSING_SPEC_REF`. |
| `unavailable_locally` | Registered project with no local checkout (including locally unselected clones); warning `CROSS_REPO_REF_UNAVAILABLE_LOCALLY`. |
| `unchecked` | No attached or explicit workspace; warning `CROSS_REPO_REF_UNCHECKED`. |

- Distinguish registry membership (inline `projects` in `vasco.config.ts`) from
  checkout presence. Resolve peer paths through `vasco.config.ts` (`layout.root`
  and per-project `path`) and `.vasco/local.json` overlays rather than assuming
  a `projects/` prefix. An existing but broken checkout, invalid archive,
  retired `project-defs/` marker, or conflicting active/closed evidence is an
  error, not absence.
- Discover implicitly only at the workspace root or a registered child checkout
  whose canonical or resolved path matches an entry in the enclosing
  `vasco.config.ts`; explicit workspace selection follows the CLI scope
  contract. Never infer another workspace from ambient environment, unrelated
  cwd ancestry, or Git remotes.
- Unavailable and unchecked warnings do not fail ordinary checks; preserve
  existing strict/allow-warning semantics. Missing local-only refs remain errors.
- Resolve only declared refs, not transitive dependencies; status changes with
  observed evidence, never with edits to the approved package digest.

- Verified-by: `test:tests/spec-core.test.ts::resolve peer references from workspace and registered child checkouts; warn in standalone repositories`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`
- Verified-by: `test:tests/spec-core.test.ts::observe child delivery states and guard umbrella closure before integration`

### MODIFIED req-mfg4mv @ sha256:a9556d47a856: Verified repository exemplars

Maintain small, generic, self-contained examples for single-repo
TypeScript, single-repo Rust, single-Git monorepo, multi-repo workspace
and spec lifecycle. The `multi-repo-workspace` exemplar demonstrates the
canonical top-level workspace layout (`vasco.config.ts` with inline `projects`,
`.vasco/dsl/`, managed `.gitignore`, and top-level child repositories). Validate
strict anchored specs in writable copies with real Git context; run offline
TypeScript checks for the TS examples and locked offline Rust checks in the
pinned Nix flake check. Keep example shell nixpkgs locks aligned with the
product pin. Exercise selective area governance, cross-repo references and
legacy aliases in the appropriate examples, including failure for broken
anchors. Follow the packaging contract (`specs/architecture/packaging-and-isolation.md`)
for discovery and integrity.

- Verified-by: `test:tests/examples.test.ts::single-repo shell wrappers pin the nixpkgs revision checked by CI`
- Verified-by: `test:tests/examples.test.ts::single-repo-ts: strict anchored specs and offline TypeScript gate`
- Verified-by: `test:tests/examples.test.ts::single-repo-rust: strict anchored spec (Rust execution is a pinned Nix check)`
- Verified-by: `test:tests/examples.test.ts::single-git-monorepo: one spec tree, selective governance, and offline TypeScript gate`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`
- Verified-by: `test:tests/examples.test.ts::spec-lifecycle: current draft, legacy alias and inline delta verification`
- Verified-by: `test:tests/examples.test.ts::an example with a broken Verified-by anchor fails the spec gate`

## Verification

- Verified-by: `check:verify`
