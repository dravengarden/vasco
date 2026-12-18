// Project registry lifecycle: inline `vasco.config.ts` mutations under
// `.vasco/state/workspace.lock`, deterministic `vasco.config.ts` rendering,
// idempotent `setup` checkout bootstrap (honoring `layout.root`, per-project
// `path`, `.vasco/local.json` selection and external paths), and safe
// `project update`.

import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  DEFAULT_PROJECT_BRANCH,
  emitArtifacts,
  isProjectName,
  resolveCanonicalProjectPath,
  validateWorkspaceConfig,
  type CloneProject,
  type InlineProject,
  type JsonValue,
  type Project,
  type ProjectMeta,
  type WorkspaceConfig,
} from "../dsl/index.ts";
import {
  buildWorkspaceContext,
  evaluateProjectSelection,
  inspectCloneCheckout,
  resolveProjectPathStructured,
  syncManagedGitignore,
} from "./context.ts";
import { gitCurrentBranch, gitOut, gitRefExists, runGit, streamGitNulRecords } from "./git.ts";
import { installGuards } from "./guard.ts";
import {
  loadWorkspace,
  TS_WORKSPACE_FILE,
  VASCO_DSL_DIR,
  withWorkspaceLock,
  type LoadedWorkspace,
} from "./root.ts";

/** Determine the helper import specifier for `vasco.config.ts`. */
export function resolveWorkspaceHelperModule(root: string): string {
  const wsPath = join(root, TS_WORKSPACE_FILE);
  if (existsSync(wsPath)) {
    const raw = readFileSync(wsPath, "utf8");
    const m = /import\s*\{\s*defineWorkspace\s*\}\s*from\s*["']([^"']+)["']/.exec(raw);
    if (m?.[1] !== undefined && m[1].length > 0) {
      return m[1];
    }
  }
  if (existsSync(join(root, VASCO_DSL_DIR, "index.ts"))) {
    return "./.vasco/dsl/index.ts";
  }
  if (existsSync(join(root, VASCO_DSL_DIR, "contracts.ts"))) {
    return "./.vasco/dsl/contracts.ts";
  }
  return "vasco/dsl";
}

function formatKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function renderMetaInline(meta: ProjectMeta): string {
  const entries = Object.keys(meta)
    .toSorted()
    .map((k) => `${formatKey(k)}: ${JSON.stringify(meta[k])}`);
  return `{ ${entries.join(", ")} }`;
}

/** Deterministically render `vasco.config.ts` with sorted inline `projects`. */
export function renderWorkspaceConfigTs(workspace: WorkspaceConfig, helperModule: string): string {
  const lines: string[] = [
    `import { defineWorkspace } from ${JSON.stringify(helperModule)};`,
    "",
    "export default defineWorkspace({",
    "  version: 1,",
    `  name: ${JSON.stringify(workspace.name)},`,
    `  runtimes: [${workspace.runtimes.map((r) => JSON.stringify(r)).join(", ")}],`,
  ];
  if (workspace.layout?.root !== undefined) {
    lines.push(`  layout: { root: ${JSON.stringify(workspace.layout.root)} },`);
  }
  const names = Object.keys(workspace.projects).toSorted();
  if (names.length === 0) {
    lines.push("  projects: {},");
  } else {
    lines.push("  projects: {");
    for (const id of names) {
      const p = workspace.projects[id];
      if (p === undefined) continue;
      lines.push(`    ${formatKey(id)}: {`);
      lines.push(`      source: ${JSON.stringify(p.source)},`);
      if (p.source === "clone") {
        lines.push(`      repo: ${JSON.stringify(p.repo)},`);
        if (p.defaultBranch !== undefined && p.defaultBranch !== DEFAULT_PROJECT_BRANCH) {
          lines.push(`      defaultBranch: ${JSON.stringify(p.defaultBranch)},`);
        }
      }
      lines.push(`      description: ${JSON.stringify(p.description)},`);
      if (p.path !== undefined) {
        lines.push(`      path: ${JSON.stringify(p.path)},`);
      }
      if (p.tags !== undefined && p.tags.length > 0) {
        lines.push(`      tags: [${p.tags.map((t) => JSON.stringify(t)).join(", ")}],`);
      }
      if (p.meta !== undefined && Object.keys(p.meta).length > 0) {
        lines.push(`      meta: ${renderMetaInline(p.meta)},`);
      }
      lines.push("    },");
    }
    lines.push("  },");
  }
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

/** Reports whether `dir` is an ordinary checkout (a `.git` directory, not a linked worktree `.git` file). */
export function isNormalCheckout(dir: string): boolean {
  return inspectCloneCheckout(dir).kind === "ordinary";
}

/**
 * Resolve a project's checkout path strictly through workspace context.
 * Throws a clear error (never a guessed path) if unselected, missing, or broken.
 */
export async function resolveProjectCheckoutPath(
  loaded: LoadedWorkspace,
  name: string,
): Promise<string> {
  const ctx = await buildWorkspaceContext(loaded);
  const res = resolveProjectPathStructured(ctx, name);
  if (!res.ok) {
    throw new Error(`${res.code}: ${res.message}`);
  }
  return res.path;
}

/** Query remote default branch via `git ls-remote --symref <url> HEAD`. */
export async function detectRemoteDefaultBranch(repoUrl: string): Promise<string> {
  const res = await runGit(["ls-remote", "--symref", repoUrl, "HEAD"]);
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(
      `ls-remote ${repoUrl} HEAD failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
    );
  }
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("ref: ")) {
      const ref = line.slice("ref: ".length).split("\t", 2)[0] ?? "";
      if (ref.startsWith("refs/heads/")) {
        return ref.slice("refs/heads/".length);
      }
    }
  }
  throw new Error(`remote ${repoUrl} did not advertise a symbolic HEAD branch`);
}

/** Add a new `"clone"` or `"inline"` project to `vasco.config.ts` under the workspace lock. */
export async function addProject(
  root: string,
  spec: {
    readonly name: string;
    readonly source?: "clone" | "inline";
    readonly description: string;
    readonly repo?: string;
    readonly defaultBranch?: string;
    readonly path?: string;
    readonly tags?: readonly string[];
  },
): Promise<{ readonly configPath: string; readonly gitignoreUpdated: boolean }> {
  if (!isProjectName(spec.name)) {
    throw new Error(`invalid project name ${JSON.stringify(spec.name)}`);
  }
  const source = spec.source ?? "clone";
  if (source === "clone" && (spec.repo === undefined || spec.repo.trim().length === 0)) {
    throw new Error("--repo-url is required for clone projects");
  }
  if (spec.description.trim().length === 0) {
    throw new Error("--description is required for all projects");
  }

  const branch =
    source === "clone"
      ? spec.defaultBranch !== undefined && spec.defaultBranch.trim().length > 0
        ? spec.defaultBranch.trim()
        : await detectRemoteDefaultBranch(spec.repo ?? "")
      : undefined;

  return withWorkspaceLock(root, () => {
    const loaded = loadWorkspace(root, { allowLocalRepoPaths: true });
    if (loaded.diagnostics.length > 0) {
      throw new Error(loaded.diagnostics[0]?.message ?? "invalid workspace");
    }
    if (Object.prototype.hasOwnProperty.call(loaded.projects, spec.name)) {
      throw new Error(`project ${JSON.stringify(spec.name)} already exists`);
    }

    const common = {
      description: spec.description.trim(),
      ...(spec.path !== undefined && spec.path.trim().length > 0 ? { path: spec.path.trim() } : {}),
      ...(spec.tags !== undefined && spec.tags.length > 0 ? { tags: spec.tags } : {}),
    };

    const project: Project =
      source === "inline"
        ? ({ source: "inline", ...common } satisfies InlineProject)
        : ({
            source: "clone",
            repo: (spec.repo ?? "").trim(),
            ...(branch !== undefined && branch !== DEFAULT_PROJECT_BRANCH
              ? { defaultBranch: branch }
              : {}),
            ...common,
          } satisfies CloneProject);

    const updatedWorkspace: WorkspaceConfig = {
      version: 1,
      name: loaded.workspace.name,
      runtimes: loaded.workspace.runtimes,
      ...(loaded.workspace.layout !== undefined ? { layout: loaded.workspace.layout } : {}),
      projects: {
        ...loaded.workspace.projects,
        [spec.name]: project,
      },
    };

    // Validate the resulting workspace (including reserved paths and canonical collisions) before writing!
    const valErrs = validateWorkspaceConfig(
      updatedWorkspace as unknown as JsonValue,
      TS_WORKSPACE_FILE,
      { allowLocalRepoPaths: true },
    );
    if (valErrs.length > 0) {
      throw new Error(valErrs[0]?.message ?? "invalid project definition");
    }

    const helperMod = resolveWorkspaceHelperModule(loaded.root);
    const rendered = renderWorkspaceConfigTs(updatedWorkspace, helperMod);
    const emitRes = emitArtifacts({
      root: loaded.root,
      allowlist: [TS_WORKSPACE_FILE],
      artifacts: [{ path: TS_WORKSPACE_FILE, content: rendered }],
      check: false,
      repairCommand: "vasco validate",
    });
    if (!emitRes.ok) {
      throw new Error(emitRes.diagnostics[0]?.message ?? `failed to update ${TS_WORKSPACE_FILE}`);
    }

    let gitignoreUpdated = false;
    if (source === "clone") {
      const giRes = syncManagedGitignore(loaded.root, updatedWorkspace);
      if (!giRes.ok) {
        throw new Error(giRes.diagnostics[0]?.message ?? "failed to update .gitignore");
      }
      gitignoreUpdated = giRes.written;
    }

    return { configPath: TS_WORKSPACE_FILE, gitignoreUpdated };
  });
}

/** Remove a project registration from `vasco.config.ts` under the workspace lock (never deletes its checkout). */
export async function removeProject(
  root: string,
  name: string,
): Promise<{ readonly configUpdated: boolean; readonly gitignoreUpdated: boolean }> {
  if (!isProjectName(name)) {
    throw new Error(`invalid project name ${JSON.stringify(name)}`);
  }

  return withWorkspaceLock(root, () => {
    const loaded = loadWorkspace(root, { allowLocalRepoPaths: true });
    if (loaded.diagnostics.length > 0) {
      throw new Error(loaded.diagnostics[0]?.message ?? "invalid workspace");
    }
    if (!Object.prototype.hasOwnProperty.call(loaded.projects, name)) {
      throw new Error(`project ${JSON.stringify(name)} not found`);
    }

    const remaining: Record<string, Project> = {};
    for (const [k, v] of Object.entries(loaded.projects)) {
      if (k !== name) remaining[k] = v;
    }

    const updatedWorkspace: WorkspaceConfig = {
      version: 1,
      name: loaded.workspace.name,
      runtimes: loaded.workspace.runtimes,
      ...(loaded.workspace.layout !== undefined ? { layout: loaded.workspace.layout } : {}),
      projects: remaining,
    };

    const helperMod = resolveWorkspaceHelperModule(loaded.root);
    const rendered = renderWorkspaceConfigTs(updatedWorkspace, helperMod);
    const emitRes = emitArtifacts({
      root: loaded.root,
      allowlist: [TS_WORKSPACE_FILE],
      artifacts: [{ path: TS_WORKSPACE_FILE, content: rendered }],
      check: false,
      repairCommand: "vasco validate",
    });
    if (!emitRes.ok) {
      throw new Error(emitRes.diagnostics[0]?.message ?? `failed to update ${TS_WORKSPACE_FILE}`);
    }

    const giRes = syncManagedGitignore(loaded.root, updatedWorkspace);
    if (!giRes.ok) {
      throw new Error(giRes.diagnostics[0]?.message ?? "failed to update .gitignore");
    }

    return { configUpdated: emitRes.written.length > 0, gitignoreUpdated: giRes.written };
  });
}

export interface SetupProjectResult {
  readonly name: string;
  readonly state: "cloned" | "already" | "not-applicable" | "not-selected" | "error";
  readonly detail: string;
}

function lstatExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Idempotently bootstrap stable checkouts for locally selected `"clone"`
 * projects, reconcile the managed `.gitignore` block, and install Git guards.
 */
export async function setupProjects(
  loaded: LoadedWorkspace,
  names: readonly string[],
  installGitGuards: boolean,
): Promise<{ readonly results: readonly SetupProjectResult[]; readonly failures: number }> {
  const results: SetupProjectResult[] = [];
  let failures = 0;

  // Reconcile root `.gitignore` before cloning so top-level clones are ignored immediately.
  const giRes = syncManagedGitignore(loaded.root, loaded.workspace);
  if (!giRes.ok) {
    results.push({
      name: ".gitignore",
      state: "error",
      detail: giRes.diagnostics[0]?.message ?? "failed to reconcile managed .gitignore",
    });
    return { results, failures: 1 };
  }

  for (const name of names) {
    const project = loaded.projects[name];
    if (project === undefined) {
      results.push({ name, state: "error", detail: "unknown project" });
      failures++;
      continue;
    }
    if (project.source !== "clone") {
      results.push({ name, state: "not-applicable", detail: `${project.source} project` });
      continue;
    }

    const sel = evaluateProjectSelection(name, project, loaded.localOverlay);
    if (!sel.selected) {
      results.push({
        name,
        state: "not-selected",
        detail: `excluded on this host (${sel.excludedBy ?? "local.json"})`,
      });
      continue;
    }

    const branch = project.defaultBranch ?? DEFAULT_PROJECT_BRANCH;
    const canonicalRel = resolveCanonicalProjectPath(name, project, loaded.workspace.layout);
    const canonicalAbs = join(loaded.root, canonicalRel);
    const targetDir =
      sel.localPath !== undefined
        ? isAbsolute(sel.localPath)
          ? sel.localPath
          : resolve(loaded.root, sel.localPath)
        : canonicalAbs;

    mkdirSync(dirname(targetDir), { recursive: true, mode: 0o755 });

    let state: "cloned" | "already" = "already";
    const inspected = inspectCloneCheckout(targetDir);
    if (inspected.kind === "missing") {
      const cloneRes = await runGit(["clone", "--branch", branch, project.repo, targetDir]);
      if (cloneRes.exitCode !== 0 || cloneRes.timedOut) {
        results.push({
          name,
          state: "error",
          detail: cloneRes.stderr.trim() || `git clone failed (exit ${cloneRes.exitCode})`,
        });
        failures++;
        continue;
      }
      state = "cloned";
    } else if (inspected.kind !== "ordinary") {
      results.push({
        name,
        state: "error",
        detail: `${targetDir} exists (${inspected.kind}) and is not an ordinary Git checkout`,
      });
      failures++;
      continue;
    }

    // For external local.json `path` overrides, maintain a canonical workspace symlink if absent.
    if (sel.localPath !== undefined && targetDir !== canonicalAbs) {
      mkdirSync(dirname(canonicalAbs), { recursive: true, mode: 0o755 });
      if (!lstatExists(canonicalAbs)) {
        symlinkSync(targetDir, canonicalAbs);
      } else {
        const st = lstatSync(canonicalAbs);
        if (!st.isSymbolicLink()) {
          results.push({
            name,
            state: "error",
            detail: `${canonicalAbs} already exists as a non-symlink; refusing to overwrite for external path ${targetDir}`,
          });
          failures++;
          continue;
        }
        try {
          if (realpathSync(canonicalAbs) !== realpathSync(targetDir)) {
            results.push({
              name,
              state: "error",
              detail: `symlink ${canonicalAbs} points to ${realpathSync(canonicalAbs)}, expected ${realpathSync(targetDir)}`,
            });
            failures++;
            continue;
          }
        } catch {
          results.push({
            name,
            state: "error",
            detail: `dangling symlink at ${canonicalAbs}`,
          });
          failures++;
          continue;
        }
      }
    }

    let guardNote = "";
    if (installGitGuards) {
      const gs = await installGuards(targetDir, branch);
      if (gs.state === "error") {
        results.push({ name, state: "error", detail: `guard install failed: ${gs.detail ?? ""}` });
        failures++;
        continue;
      }
      guardNote = ` (guards: ${gs.state})`;
    }

    results.push({
      name,
      state,
      detail: `${targetDir} [${branch}]${guardNote}`,
    });
  }

  return { results, failures };
}

export interface ProjectUpdateOptions {
  readonly fetch: boolean;
  readonly pullFFOnly: boolean;
  readonly checkOnly: boolean;
}

export interface ProjectUpdateResult {
  readonly name: string;
  readonly path: string;
  readonly branch: string;
  readonly expected_branch: string;
  readonly dirty: boolean;
  readonly state: string;
  readonly fetch_attempted: boolean;
  readonly fetch_ok: boolean;
  readonly fetched_oid?: string;
  readonly pulled_fast_forward?: boolean;
  readonly pull_blocked_reason?: string;
  readonly error?: string;
}

async function isCheckoutDirty(
  path: string,
): Promise<{ readonly ok: true; readonly dirty: boolean } | { readonly ok: false }> {
  let anyDirty = false;
  const res = await streamGitNulRecords(
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    (rec) => {
      if (rec.length > 0) {
        anyDirty = true;
        return false;
      }
      return true;
    },
    { cwd: path },
  );
  if ((res.exitCode !== 0 && !anyDirty) || res.timedOut || res.overflowed || res.nonUtf8) {
    return { ok: false };
  }
  return { ok: true, dirty: anyDirty };
}

async function computeAheadBehind(path: string, branch: string): Promise<string> {
  const remoteRef = `refs/remotes/origin/${branch}`;
  if (!(await gitRefExists(path, remoteRef))) {
    return "no upstream";
  }
  const out = await gitOut(path, [
    "rev-list",
    "--left-right",
    "--count",
    `HEAD...origin/${branch}`,
  ]);
  if (out === null) return "no upstream";
  const parts = out.trim().split(/\s+/);
  if (parts.length !== 2) return "unknown";
  const ahead = Number.parseInt(parts[0] ?? "0", 10);
  const behind = Number.parseInt(parts[1] ?? "0", 10);
  if (ahead === 0 && behind === 0) return "up-to-date";
  if (ahead === 0) return `behind ${behind}`;
  if (behind === 0) return `ahead ${ahead}`;
  return `diverged ${ahead}/${behind}`;
}

/**
 * Reconcile one registered `"clone"` project's stable checkout safely.
 */
export async function updateOneProject(
  loaded: LoadedWorkspace,
  name: string,
  opts: ProjectUpdateOptions,
): Promise<ProjectUpdateResult> {
  const project = loaded.projects[name];
  if (project === undefined || project.source !== "clone") {
    return {
      name,
      path: "",
      branch: "",
      expected_branch: "",
      dirty: false,
      state: "skipped",
      fetch_attempted: false,
      fetch_ok: false,
    };
  }

  const expectedBranch = project.defaultBranch ?? DEFAULT_PROJECT_BRANCH;
  const ctx = await buildWorkspaceContext(loaded);
  const pathRes = resolveProjectPathStructured(ctx, name);

  if (!pathRes.ok) {
    return {
      name,
      path: "",
      branch: "",
      expected_branch: expectedBranch,
      dirty: false,
      state:
        pathRes.code === "PROJECT_NOT_SELECTED"
          ? "not-selected"
          : pathRes.code === "PROJECT_NOT_CLONED"
            ? "missing"
            : "broken",
      fetch_attempted: false,
      fetch_ok: false,
      ...(pathRes.code !== "PROJECT_NOT_SELECTED" && pathRes.code !== "PROJECT_NOT_CLONED"
        ? { error: pathRes.message }
        : {}),
    };
  }

  const checkoutPath = pathRes.path;
  const isReadOnly = pathRes.project.access === "read-only";
  const initialBranch = await gitCurrentBranch(checkoutPath);
  const dirtyCheck = await isCheckoutDirty(checkoutPath);
  if (!dirtyCheck.ok) {
    return {
      name,
      path: checkoutPath,
      branch: initialBranch,
      expected_branch: expectedBranch,
      dirty: true,
      state: "status-failed",
      fetch_attempted: false,
      fetch_ok: false,
      error: "git status failed or encountered non-UTF8 path",
    };
  }

  let fetchAttempted = false;
  let fetchOk = false;
  let fetchedOid: string | undefined;

  if (opts.fetch && !isReadOnly) {
    fetchAttempted = true;
    const refspec = `+refs/heads/${expectedBranch}:refs/remotes/origin/${expectedBranch}`;
    const fetchRes = await runGit(["fetch", "--prune", "origin", refspec], { cwd: checkoutPath });
    if (fetchRes.exitCode !== 0 || fetchRes.timedOut) {
      return {
        name,
        path: checkoutPath,
        branch: initialBranch,
        expected_branch: expectedBranch,
        dirty: dirtyCheck.dirty,
        state: "fetch-failed",
        fetch_attempted: true,
        fetch_ok: false,
        error: fetchRes.stderr.trim() || `git fetch failed (exit ${fetchRes.exitCode})`,
      };
    }
    const oid = await gitOut(checkoutPath, [
      "rev-parse",
      "--verify",
      `refs/remotes/origin/${expectedBranch}^{commit}`,
    ]);
    if (oid === null) {
      return {
        name,
        path: checkoutPath,
        branch: initialBranch,
        expected_branch: expectedBranch,
        dirty: dirtyCheck.dirty,
        state: "fetch-failed",
        fetch_attempted: true,
        fetch_ok: false,
        error: `fetched ref refs/remotes/origin/${expectedBranch} did not resolve to a commit`,
      };
    }
    fetchOk = true;
    fetchedOid = oid;
  }

  if (initialBranch.length === 0) {
    return {
      name,
      path: checkoutPath,
      branch: "",
      expected_branch: expectedBranch,
      dirty: dirtyCheck.dirty,
      state: "detached",
      fetch_attempted: fetchAttempted,
      fetch_ok: fetchOk,
      ...(fetchedOid !== undefined ? { fetched_oid: fetchedOid } : {}),
      ...(opts.pullFFOnly && !opts.checkOnly
        ? {
            pull_blocked_reason: isReadOnly
              ? "project is read-only in .vasco/local.json"
              : "checkout is detached",
          }
        : {}),
    };
  }

  let state = await computeAheadBehind(checkoutPath, expectedBranch);
  let pulledFastForward: boolean | undefined;
  let pullBlockedReason: string | undefined;

  if (opts.pullFFOnly && !opts.checkOnly) {
    if (isReadOnly) {
      pullBlockedReason = "project is read-only in .vasco/local.json";
    } else if (state.startsWith("behind")) {
      const curBranch = await gitCurrentBranch(checkoutPath);
      const curDirty = await isCheckoutDirty(checkoutPath);
      if (curBranch !== expectedBranch) {
        pullBlockedReason = `branch ${curBranch || "(detached)"} is not expected branch ${expectedBranch}`;
      } else if (!curDirty.ok || curDirty.dirty) {
        pullBlockedReason = "checkout is dirty";
      } else if (!fetchAttempted || !fetchOk || fetchedOid === undefined) {
        pullBlockedReason = "origin refs were not refreshed";
      } else {
        const ancRes = await runGit(["merge-base", "--is-ancestor", "HEAD", fetchedOid], {
          cwd: checkoutPath,
        });
        if (ancRes.exitCode !== 0) {
          pullBlockedReason = "HEAD is not an ancestor of fetched target commit";
        } else {
          const mergeRes = await runGit(
            ["merge", "--ff-only", "--no-overwrite-ignore", fetchedOid],
            { cwd: checkoutPath },
          );
          if (mergeRes.exitCode === 0 && !mergeRes.timedOut) {
            pulledFastForward = true;
            state = await computeAheadBehind(checkoutPath, expectedBranch);
          } else {
            pulledFastForward = false;
            pullBlockedReason =
              mergeRes.stderr.trim() ||
              "fast-forward merge refused (possibly ignored file collision)";
          }
        }
      }
    }
  }

  return {
    name,
    path: checkoutPath,
    branch: initialBranch,
    expected_branch: expectedBranch,
    dirty: dirtyCheck.dirty,
    state,
    fetch_attempted: fetchAttempted,
    fetch_ok: fetchOk,
    ...(fetchedOid !== undefined ? { fetched_oid: fetchedOid } : {}),
    ...(pulledFastForward !== undefined ? { pulled_fast_forward: pulledFastForward } : {}),
    ...(pullBlockedReason !== undefined ? { pull_blocked_reason: pullBlockedReason } : {}),
  };
}
