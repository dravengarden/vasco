// Runtime-agnostic Git safety guards installed in each repository's shared
// common Git hooks directory (`pre-commit`, `reference-transaction`, `pre-push`).
// Every hook is pure POSIX `/bin/sh` with a NixOS PATH prelude — never spawning
// Bun or Node inside a Git hook.

import {
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { gitOut } from "./git.ts";

export const GUARD_MARKER = "# vasco-managed-git-guard";

/** Only the current marker is managed; any other hook is custom and preserved. */
function isManagedGuard(content: string): boolean {
  return content.includes(GUARD_MARKER);
}

const MANAGED_HOOKS = ["pre-commit", "reference-transaction", "pre-push"] as const;
type ManagedHookName = (typeof MANAGED_HOOKS)[number];

export interface GuardStatus {
  readonly repo: string;
  readonly common_git_dir?: string;
  readonly default_branch: string;
  readonly state:
    | "installed"
    | "unchanged"
    | "removed"
    | "skipped"
    | "partial"
    | "error"
    | "missing"
    | "outdated";
  readonly detail?: string;
  readonly hooks: Record<string, string>;
}

const HOOK_PATH_PRELUDE = `# Ensure standard and NixOS system binaries are reachable even under minimal hook PATHs.
for _p in /run/current-system/sw/bin /nix/var/nix/profiles/default/bin /usr/local/bin /usr/bin /bin; do
    if [ -d "$_p" ]; then
        case ":\${PATH:-}:" in
            *":$_p:"*) ;;
            *) PATH="\${PATH:+\${PATH}:}$_p" ;;
        esac
    fi
done
export PATH
`;

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function renderPreCommitHook(): string {
  return `#!/bin/sh
${GUARD_MARKER} v1
# Runtime-agnostic Git guard: refuse direct commits in the stable main worktree,
# staged untracked .vasco local/state files, and undeclared workspace gitlinks.
set -eu
${HOOK_PATH_PRELUDE}
if [ "\${VASCO_ALLOW_STABLE_COMMIT:-\${LATTICE_ALLOW_STABLE_COMMIT:-\${LASSO_ALLOW_STABLE_COMMIT:-0}}}" != "1" ]; then
    git_dir=$(git rev-parse --path-format=absolute --git-dir 2>/dev/null || true)
    common_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)

    if [ -n "$git_dir" ] && [ -n "$common_dir" ] && [ "$git_dir" = "$common_dir" ]; then
        printf 'vasco git-guard: refusing direct commit in the stable checkout (%s).\\n' "\${PWD}" >&2
        printf 'Create or use an isolated linked worktree (vasco worktree create <task> --project=<name>),\\n' >&2
        printf 'or set VASCO_ALLOW_STABLE_COMMIT=1 for intentional operator maintenance.\\n' >&2
        exit 1
    fi
fi

# Never allow machine-local overlay or runtime lock state to be committed.
staged_vasco=$(git diff --cached --name-only -- .vasco/local.json .vasco/state 2>/dev/null || true)
if [ -n "$staged_vasco" ]; then
    printf 'vasco git-guard: refusing commit containing untracked-only .vasco files:\\n%s\\n' "$staged_vasco" >&2
    printf 'Unstage them with: git reset HEAD -- .vasco/local.json .vasco/state\\n' >&2
    exit 1
fi

# In a Vasco workspace repository, refuse staged undeclared gitlinks (mode 160000).
toplevel=$(git rev-parse --show-toplevel 2>/dev/null || true)
if [ -n "$toplevel" ] && [ -f "$toplevel/vasco.config.ts" ] && [ "\${VASCO_ALLOW_GITLINK:-0}" != "1" ]; then
    staged_gitlinks=$(git diff --cached --raw --no-renames 2>/dev/null | awk '$2 == "160000" { print $6 }' || true)
    if [ -n "$staged_gitlinks" ]; then
        printf 'vasco git-guard: refusing staged gitlink (mode 160000) in Vasco workspace:\\n%s\\n' "$staged_gitlinks" >&2
        printf 'Vasco manages clones via vasco.config.ts and .gitignore, not Git submodules.\\n' >&2
        printf 'Unstage the gitlink or set VASCO_ALLOW_GITLINK=1 for intentional override.\\n' >&2
        exit 1
    fi
fi
`;
}

export function renderReferenceTransactionHook(defaultBranch: string): string {
  return `#!/bin/sh
${GUARD_MARKER} v1
# Runtime-agnostic Git guard: block refs/stash writes and destructive/non-FF
# updates to the default branch across every agent runtime and shell.
set -eu
${HOOK_PATH_PRELUDE}
state=\${1:-}
if [ "$state" != "prepared" ]; then
    exit 0
fi

default_branch=${shellSingleQuote(defaultBranch)}
protected_ref="refs/heads/\${default_branch}"
common_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
packed_refs="\${common_dir}/packed-refs"

is_zero_oid() {
    case "$1" in
        ""|*[!0]*) return 1 ;;
        *) return 0 ;;
    esac
}

is_pack_refs_loose_prune() {
    [ -n "$common_dir" ] && [ -f "\${common_dir}/$2" ] && [ -f "$packed_refs" ] || return 1
    grep -Fxq "$1 $2" "$packed_refs"
}

while read -r old_oid new_oid refname; do
    [ -n "\${refname:-}" ] || continue

    if [ "$refname" = "refs/stash" ] && [ "\${VASCO_ALLOW_STASH:-\${LATTICE_ALLOW_STASH:-\${LASSO_ALLOW_STASH:-0}}}" != "1" ]; then
        if ! is_zero_oid "$new_oid"; then
            current=$(git rev-parse --verify --quiet refs/stash 2>/dev/null || true)
            if [ "$current" != "$new_oid" ]; then
                printf 'vasco git-guard: refusing git stash (refs/stash is shared across all worktrees).\\n' >&2
                printf 'Use a commit on your isolated branch, or set VASCO_ALLOW_STASH=1 to override.\\n' >&2
                exit 1
            fi
        fi
        continue
    fi

    if [ "$refname" = "$protected_ref" ] && [ "\${VASCO_ALLOW_NON_FF:-\${LATTICE_ALLOW_NON_FF:-\${LASSO_ALLOW_NON_FF:-0}}}" != "1" ]; then
        if is_zero_oid "$new_oid"; then
            if is_pack_refs_loose_prune "$old_oid" "$refname"; then
                continue
            fi
            printf 'vasco git-guard: refusing deletion of default branch %s.\\n' "$refname" >&2
            printf 'Set VASCO_ALLOW_NON_FF=1 only for intentional branch maintenance.\\n' >&2
            exit 1
        fi
        # Git reports a zero old value for creation and for updates that skip the
        # old-value check. The ref still holds its current value while prepared.
        if is_zero_oid "$old_oid"; then
            old_oid=$(git rev-parse --verify --quiet "$refname" 2>/dev/null || true)
        fi
        if [ -n "$old_oid" ] && [ "$old_oid" != "$new_oid" ]; then
            if ! git merge-base --is-ancestor "$old_oid" "$new_oid" 2>/dev/null; then
                printf 'vasco git-guard: refusing non-fast-forward update to %s (%.12s -> %.12s).\\n' \
                    "$refname" "$old_oid" "$new_oid" >&2
                printf 'Create a new commit instead of resetting/amending %s, or set VASCO_ALLOW_NON_FF=1.\\n' \
                    "$default_branch" >&2
                exit 1
            fi
        fi
    fi
done
`;
}

export function renderPrePushHook(defaultBranch: string): string {
  return `#!/bin/sh
${GUARD_MARKER} v1
# Runtime-agnostic Git guard: refuse deleting or force-pushing the remote
# default branch across every agent runtime and shell.
set -eu
${HOOK_PATH_PRELUDE}
if [ "\${VASCO_ALLOW_FORCE_PUSH:-\${LATTICE_ALLOW_FORCE_PUSH:-\${LASSO_ALLOW_FORCE_PUSH:-0}}}" = "1" ]; then
    exit 0
fi

default_branch=${shellSingleQuote(defaultBranch)}
protected_ref="refs/heads/\${default_branch}"

is_zero_oid() {
    case "$1" in
        ""|*[!0]*) return 1 ;;
        *) return 0 ;;
    esac
}

while read -r _local_ref local_oid remote_ref remote_oid; do
    [ -n "\${remote_ref:-}" ] || continue
    [ "$remote_ref" = "$protected_ref" ] || continue

    if is_zero_oid "$local_oid"; then
        printf 'vasco git-guard: refusing deletion of remote default branch %s.\\n' "$remote_ref" >&2
        printf 'Set VASCO_ALLOW_FORCE_PUSH=1 only with explicit approval.\\n' >&2
        exit 1
    fi
    if ! is_zero_oid "$remote_oid" && [ "$remote_oid" != "$local_oid" ]; then
        if ! git merge-base --is-ancestor "$remote_oid" "$local_oid" 2>/dev/null; then
            printf 'vasco git-guard: refusing non-fast-forward push to %s (%.12s -> %.12s).\\n' \
                "$remote_ref" "$remote_oid" "$local_oid" >&2
            printf 'Fetch and integrate upstream first, or set VASCO_ALLOW_FORCE_PUSH=1 with explicit approval.\\n' >&2
            exit 1
        fi
    fi
done
`;
}

async function resolveDefaultBranch(repo: string, provided: string): Promise<string> {
  if (provided.trim().length > 0) return provided.trim();
  const sym = await gitOut(repo, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (sym !== null && sym.startsWith("origin/") && sym.length > "origin/".length) {
    return sym.slice("origin/".length);
  }
  const cur = await gitOut(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (cur !== null && cur.length > 0) return cur;
  return "main";
}

async function inspectRepoHooks(
  repo: string,
): Promise<
  | { readonly ok: true; readonly commonDir: string; readonly customHooksPath: string }
  | { readonly ok: false; readonly error: string }
> {
  const commonDir = await gitOut(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (commonDir === null || commonDir.length === 0) {
    return { ok: false, error: `not a Git repository: ${repo}` };
  }
  const custom = (await gitOut(repo, ["config", "--get", "core.hooksPath"])) ?? "";
  return { ok: true, commonDir, customHooksPath: custom };
}

function isExecutableFile(path: string): boolean {
  try {
    const st = lstatSync(path);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function writeHookAtomically(path: string, content: string): void {
  const tmp = `${path}.vasco-tmp-${randomUUID()}`;
  let fd: number | undefined;
  try {
    fd = openSync(
      tmp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o755,
    );
    writeFileSync(fd, content, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tmp, 0o755);
    renameSync(tmp, path);
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

function renderAllHooks(branch: string): Record<ManagedHookName, string> {
  return {
    "pre-commit": renderPreCommitHook(),
    "reference-transaction": renderReferenceTransactionHook(branch),
    "pre-push": renderPrePushHook(branch),
  };
}

/** Install or update Vasco-managed Git guards in `repo`'s shared common Git hooks dir. */
export async function installGuards(repo: string, defaultBranch: string): Promise<GuardStatus> {
  const branch = await resolveDefaultBranch(repo, defaultBranch);
  const hooks: Record<string, string> = {};
  const info = await inspectRepoHooks(repo);
  if (!info.ok) {
    return { repo, default_branch: branch, state: "error", detail: info.error, hooks };
  }
  if (info.customHooksPath.length > 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "skipped",
      detail: `custom core.hooksPath=${JSON.stringify(info.customHooksPath)}; leaving hooks unmanaged`,
      hooks,
    };
  }

  const hooksDir = join(info.commonDir, "hooks");
  mkdirSync(hooksDir, { recursive: true, mode: 0o755 });
  const scripts = renderAllHooks(branch);

  let changed = 0;
  let skipped = 0;

  for (const name of MANAGED_HOOKS) {
    const path = join(hooksDir, name);
    const want = scripts[name];
    let existing: string | undefined;
    try {
      const st = lstatSync(path);
      if (st.isSymbolicLink()) {
        hooks[name] = "skipped-custom";
        skipped++;
        continue;
      }
      existing = readFileSync(path, "utf8");
    } catch {
      existing = undefined;
    }

    if (existing !== undefined) {
      if (!isManagedGuard(existing)) {
        hooks[name] = "skipped-custom";
        skipped++;
        continue;
      }
      if (existing === want && isExecutableFile(path)) {
        hooks[name] = "unchanged";
        continue;
      }
    }

    writeHookAtomically(path, want);
    hooks[name] = "installed";
    changed++;
  }

  if (skipped > 0 && changed === 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "partial",
      detail: "one or more non-Vasco hooks were preserved",
      hooks,
    };
  }
  if (skipped > 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "partial",
      detail: "installed missing guards; preserved non-Vasco hooks",
      hooks,
    };
  }
  if (changed > 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "installed",
      detail: `guards active for default branch ${JSON.stringify(branch)}`,
      hooks,
    };
  }
  return {
    repo,
    common_git_dir: info.commonDir,
    default_branch: branch,
    state: "unchanged",
    detail: `guards already up to date for ${JSON.stringify(branch)}`,
    hooks,
  };
}

/** Inspect current Vasco guard state without modifying files. */
export async function inspectGuards(repo: string, defaultBranch: string): Promise<GuardStatus> {
  const branch = await resolveDefaultBranch(repo, defaultBranch);
  const hooks: Record<string, string> = {};
  const info = await inspectRepoHooks(repo);
  if (!info.ok) {
    return { repo, default_branch: branch, state: "error", detail: info.error, hooks };
  }
  if (info.customHooksPath.length > 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "skipped",
      detail: `custom core.hooksPath=${JSON.stringify(info.customHooksPath)}`,
      hooks,
    };
  }

  const hooksDir = join(info.commonDir, "hooks");
  const scripts = renderAllHooks(branch);
  let installedCount = 0;
  let missingCount = 0;
  let outdatedCount = 0;
  let customCount = 0;

  for (const name of MANAGED_HOOKS) {
    const path = join(hooksDir, name);
    let existing: string | undefined;
    try {
      const st = lstatSync(path);
      if (st.isSymbolicLink()) {
        hooks[name] = "custom";
        customCount++;
        continue;
      }
      existing = readFileSync(path, "utf8");
    } catch {
      hooks[name] = "missing";
      missingCount++;
      continue;
    }
    if (!isManagedGuard(existing)) {
      hooks[name] = "custom";
      customCount++;
    } else if (existing === scripts[name] && isExecutableFile(path)) {
      hooks[name] = "installed";
      installedCount++;
    } else {
      hooks[name] = "outdated";
      outdatedCount++;
    }
  }

  if (installedCount === MANAGED_HOOKS.length) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "installed",
      detail: `all ${MANAGED_HOOKS.length} guards active`,
      hooks,
    };
  }
  if (missingCount === MANAGED_HOOKS.length) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "missing",
      detail: "no Vasco guards installed",
      hooks,
    };
  }
  if (outdatedCount > 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: branch,
      state: "outdated",
      detail: `${outdatedCount} guard(s) need update via \`vasco guard install\``,
      hooks,
    };
  }
  return {
    repo,
    common_git_dir: info.commonDir,
    default_branch: branch,
    state: "partial",
    detail: `${installedCount} installed, ${missingCount} missing, ${customCount} custom`,
    hooks,
  };
}

/** Remove ONLY Vasco-managed Git guards, preserving any custom operator hooks. */
export async function removeGuards(repo: string): Promise<GuardStatus> {
  const hooks: Record<string, string> = {};
  const info = await inspectRepoHooks(repo);
  if (!info.ok) {
    return { repo, default_branch: "", state: "error", detail: info.error, hooks };
  }
  if (info.customHooksPath.length > 0) {
    return {
      repo,
      common_git_dir: info.commonDir,
      default_branch: "",
      state: "skipped",
      detail: `custom core.hooksPath=${JSON.stringify(info.customHooksPath)}`,
      hooks,
    };
  }

  const hooksDir = join(info.commonDir, "hooks");
  let removed = 0;
  let skipped = 0;

  for (const name of MANAGED_HOOKS) {
    const path = join(hooksDir, name);
    let existing: string | undefined;
    try {
      const st = lstatSync(path);
      if (st.isSymbolicLink()) {
        hooks[name] = "skipped-custom";
        skipped++;
        continue;
      }
      existing = readFileSync(path, "utf8");
    } catch {
      hooks[name] = "absent";
      continue;
    }
    if (!isManagedGuard(existing)) {
      hooks[name] = "skipped-custom";
      skipped++;
      continue;
    }
    unlinkSync(path);
    hooks[name] = "removed";
    removed++;
  }

  return {
    repo,
    common_git_dir: info.commonDir,
    default_branch: "",
    state: skipped > 0 ? "partial" : removed > 0 ? "removed" : "unchanged",
    detail:
      removed > 0
        ? `removed ${removed} Vasco guard(s)${skipped > 0 ? `, preserved ${skipped} custom hook(s)` : ""}`
        : "no Vasco guards to remove",
    hooks,
  };
}
