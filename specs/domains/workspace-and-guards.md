# Workspace, worktrees and guards

### req-ytjcy4: Workspace discovery and retired selectors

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

### req-mvpbjw: Serialized project registry and generated index

The per-project files under project-defs/ are authoritative. Serialize
add, rm and sync-index under the canonical workspace registry lock
`.vasco.lock`. Generate the sorted literal PROJECTS map and ProjectId union
in project-defs/index.ts; validate exact content parity without rewriting
it. Validate the workspace and projects before dependent index checks;
--typecheck is an optional TS compiler check. Unregistering a project
does not delete its checkout.

- Verified-by: `test:tests/workspace-and-cli.test.ts::add/rm/sync-index in TS workspace, concurrent adds, and read-only drift check`

### req-rkb8fx: Stable checkouts and setup

Bootstrap missing external project checkouts under projects/ using their
declared repository and default branch, with Git guards unless disabled.
Keep setup idempotent for existing ordinary Git checkouts; reject a
non-checkout at the destination rather than replace it. Subdir projects
are workspace-owned directories, not clones. Resolve external project
paths from the current workspace or its main worktree when operating
inside a linked workspace worktree; subdirs stay in the current worktree.

- Verified-by: `test:tests/workspace-and-cli.test.ts::resolves external stable checkout from linked workspace worktree`
- Verified-by: `check:verify`

### req-30qyas: Conservative project updates

Project update with --check --no-fetch inspects cached refs without fetching
or merging. When fetching, refresh the registered default branch explicitly
and record the resolved commit OID. A requested fast-forward must recheck
the expected checked-out branch, cleanliness and ancestry immediately
before merging the fetched OID with --ff-only and --no-overwrite-ignore.
Report blocked updates rather than stash, reset, merge divergence or
overwrite ignored local files.

- Verified-by: `test:tests/workspace-and-cli.test.ts::fast-forwards clean branch and refuses overwriting local ignored file when upstream tracks it`

### req-78rkdd: Portable managed Git guards

Install pre-commit, reference-transaction and pre-push as self-contained
POSIX shell hooks in the common Git hooks directory. By default refuse
stable-checkout commits, new shared stash writes, and deletion or
non-fast-forward changes to the protected local or remote default branch.
Compare a local update that carries no expected old value with the ref's
current value. Linked worktree commits remain supported. Keep intentional maintenance
overrides explicit, never implicit in the runtime adapter.
Inspect guards without changing them; preserve custom hooks and custom
hooksPath, upgrade older hooks carrying the current managed marker, and
remove only managed ones. A hook with any other marker is a custom hook.
Git hook execution must not require Bun or Vasco.

- Verified-by: `test:tests/workspace-and-cli.test.ts::blocks primary commit, stash, and non-FF push while allowing linked worktree commits and preserving foreign hooks`
- Verified-by: `test:tests/workspace-and-cli.test.ts::refuses non-fast-forward default branch updates with or without an old value`
- Verified-by: `test:tests/workspace-and-cli.test.ts::hooks with retired managed markers are preserved as custom hooks`
- Verified-by: `check:verify`

### req-vce79t: Git-owned worktree inventory and explicit lifecycle

Use Git worktree registrations, not a task-state database. Create canonical
task worktrees at the configured worktree root under project/name, with
validated names and branches. Default to the upstream default branch ref
when known; otherwise require an explicit base. Inventory the workspace
and registered external repositories, classifying paths as stable, task,
session or legacy. Include missing registrations and sort by project, name
and path. Explicit worktree removal selects a canonical task and requires
confirmation; without force it rejects dirty or unmerged worktrees.
Delete a nondefault local branch only when requested.

- Verified-by: `check:verify`

### req-h2873f: GC eligibility is conservative

GC plans by default. Without `--legacy-root`, consider only existing,
unlocked canonical linked task worktrees with a known upstream default
branch; skip stable, session, legacy and missing registrations. With
repeatable `--legacy-root=<dir>`, also evaluate `legacy` worktrees whose
canonical path is strictly inside a declared root at any depth under the
same safety checks, without changing `worktree list` classification or
making stable or session worktrees eligible. Validate each declared root
strictly before planning (absolute, normalized, existing directory; not
`/`, not the home directory, not a stable checkout or inside one, and not
equal to or inside a session root, comparing canonical paths) and reject
bad values as usage errors. Skip any candidate (task or legacy) that
contains another registered worktree of any project in the inventory, and
every candidate when some registrations cannot be listed, as
well as dirty or uninspectable paths, sparse checkouts, index hints,
submodules/gitlinks, in-progress Git operations and worktree-private refs.
Skip detected live-process use and nested mounts using available host
inspection (Linux proc data). Never run a repository-wide worktree prune
as a side effect of individual cleanup.

- Verified-by: `test:tests/workspace-and-cli.test.ts::validates prune-ignored-path and handles ancestor, squash, conflict-free unmerged, index-hint, gitlink, and private refs`
- Verified-by: `test:tests/workspace-and-cli.test.ts::legacy-root opts in nested legacy trees under identical GC safety checks while keeping classification unchanged`
- Verified-by: `test:tests/workspace-and-cli.test.ts::legacy-root skips nested registered worktrees, symlink escapes, and symlink TOCTOU while accepting symlinked roots`
- Verified-by: `test:tests/workspace-and-cli.test.ts::validateLegacyRoots and CLI reject every invalid legacy-root as a usage error`

### req-qzynt2: Prove effective integration before GC

Use the cached origin/default-branch commit as the deletion proof target.
For the workspace itself obtain the default branch from an existing
origin/HEAD ref, not a guessed branch. Require ancestry of worktree HEAD
or a squash/rebase-equivalent merge proof: real tree changes from the
merge base and a successful merge-tree result identical to the target
tree. A merely conflict-free merge does not prove integration.

- Verified-by: `test:tests/workspace-and-cli.test.ts::validates prune-ignored-path and handles ancestor, squash, conflict-free unmerged, index-hint, gitlink, and private refs`
- Verified-by: `test:tests/workspace-and-cli.test.ts::legacy-root opts in nested legacy trees under identical GC safety checks while keeping classification unchanged`

### req-m9cdf7: Explicit ignored-content deletion policy and idle age

Reject ignored content by default. Opt-in regenerable cleanup is limited
to known cache directory components and Nix result output links. Additional
disposable ignored directories must be declared as clean relative literal
paths outside .git and cache directories and must be real directories,
not symlink endpoints. Measure idle age from file, index and HEAD
modification times and the time of the last HEAD reflog entry, not the
reflog file's own mtime, which `git gc` refreshes for every worktree.
Also count files inside declared ignored directories, and treat activity
evidence that cannot be read as current. A regular file with a cache
directory's name is not regenerable content.
The normal idle threshold defaults to 168h;
declared ignored directories require the greater of the normal threshold
and the ignored-content threshold (default 336h). Keep deletion authority
(including `--legacy-root`) strictly in invocation flags, never in project
manifests or environment variables.

- Verified-by: `test:tests/workspace-and-cli.test.ts::validates prune-ignored-path and handles ancestor, squash, conflict-free unmerged, index-hint, gitlink, and private refs`
- Verified-by: `test:tests/workspace-and-cli.test.ts::legacy-root opts in nested legacy trees under identical GC safety checks while keeping classification unchanged`
- Verified-by: `test:tests/cli-registry.test.ts::targeted JSON exposes useful required flags, defaults, variadics, and legacy help`
- Verified-by: `test:tests/workspace-and-cli.test.ts::gc idle age ignores reflog rewrites by git gc but honours recent reflog entries`
- Verified-by: `test:tests/workspace-and-cli.test.ts::gc keeps trees with unique ignored files, recent declared content, unreadable reflogs or an incomplete inventory`

### req-w3af4z: Revalidate GC plans before removal

For each planned removal, retain proof of directory identity, common and
worktree Git directories, HEAD, target ref/OID and required idle age.
Reinspect identity, locks, operations, use/mounts, nested registered
worktrees, cleanliness, ignored content, age and merge proof immediately
before deletion. For opted-in `legacy` removals, also re-verify after
resolving symlinks that the tree remains strictly inside a declared
`--legacy-root`. Skip a candidate whose proof is no longer valid. Delete
only the specific verified worktree; use forced removal for opted-in
ignored-content cleanup only after these checks.

- Verified-by: `test:tests/workspace-and-cli.test.ts::legacy-root skips nested registered worktrees, symlink escapes, and symlink TOCTOU while accepting symlinked roots`

### req-e2y7nf: Optional harness mutation guardrails

Normalize supported Claude, Codex and Grok tool envelopes to shared
PreToolUse policies. Allow provably read-only shell calls first; reject
mutating calls targeting protected stable checkouts and recognized
high-risk Git operations. Use host-configured or discovered registered
primaries, not an assumed filesystem root; refuse mutation when registry
discovery reports a conflict. Malformed JSON input is denied. This is a
defense-in-depth guardrail, not an arbitrary shell sandbox.

- Verified-by: `test:tests/hooks.test.ts::normalizes Grok/Claude/Codex tool envelopes in combined hook`
- Verified-by: `test:tests/hooks.test.ts::classifies read-only vs mutating shell commands accurately`
- Verified-by: `test:tests/hooks.test.ts::blocks high-risk Git and wrapper invocations while allowing safe forms`
- Verified-by: `test:tests/hooks.test.ts::protects registered checkouts using the public workspace config or root`
- Verified-by: `test:tests/hooks.test.ts::does not treat / as a stable checkout when no workspace root or config exists`

### req-81mfp1: Informational startup context

SessionStart reports local workspace, worktree and cached Git facts, not
live task state or remote freshness; it performs no fetch. For repositories
with specs, probe support for spec status with a bounded timeout and emit
only an active change directory count. Omit the hint when the binary or
required tools are missing or the probe fails.

- Verified-by: `test:tests/hooks.test.ts::reports active changes only for repositories with supported specs`
