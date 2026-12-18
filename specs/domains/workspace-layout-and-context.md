# Workspace layout, local overlay, and AI context

### req-w4v9k2: Hidden .vasco directory, local overlay, and authority separation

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

### req-w7p3m8: Path reservation, physical uniqueness, and managed root .gitignore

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

### req-w2c8n5: AI-first workspace context and structured project resolution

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
