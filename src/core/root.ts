// Canonical workspace root discovery, retired-selector rejection, the
// TypeScript workspace loader, linked-worktree main-root lookup, and single
// workspace-owned lock serialization.

import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import {
  createDiagnostic,
  deepFreeze,
  isPlainObject,
  isProjectName,
  parseInertTsContract,
  validateProject,
  validateWorkspaceConfig,
  type AllowedHelperImport,
  type Diagnostic,
  type JsonValue,
  type Project,
  type WorkspaceConfig,
  type WorkspaceRuntime,
} from "../dsl/index.ts";
import { gitOut } from "./git.ts";

export const PROJECT_DEFS_DIR = "project-defs";
export const PROJECTS_DIR = "projects";
export const ROOT_ENV = "VASCO_ROOT";

export const TS_WORKSPACE_FILE = "vasco.config.ts";
export const TS_INDEX_FILE = "index.ts";
export const TS_PROJECT_FILE = "project.ts";
export const WORKSPACE_LOCK_FILE = ".vasco.lock";

/** Retired workspace-root variables; each maps to {@link ROOT_ENV}. */
export const RETIRED_ROOT_ENVS = ["LATTICE_ROOT", "LASSO_ROOT", "COLUMBUS_ROOT"] as const;

/** Retired root-level marker files and the current form that replaces each. */
const RETIRED_ROOT_FILES: readonly (readonly [string, string])[] = [
  ["lattice.config.ts", TS_WORKSPACE_FILE],
  ["lasso.config.ts", TS_WORKSPACE_FILE],
  ["lasso.toml", TS_WORKSPACE_FILE],
  [`${PROJECT_DEFS_DIR}/registry.toml`, `${PROJECT_DEFS_DIR}/${TS_INDEX_FILE}`],
];
const RETIRED_PROJECT_FILE = "project.toml";

/**
 * A retired selector (environment variable or workspace marker file) was
 * found where Vasco would otherwise have used it. It is never read.
 */
export class RetiredSelectorError extends Error {
  readonly diagnostic: Diagnostic;

  constructor(retired: string, current: string, kind: "variable" | "file") {
    const subject = kind === "variable" ? `environment variable ${retired}` : `file ${retired}`;
    super(`retired ${subject} is no longer supported; use ${current}`);
    this.diagnostic = createDiagnostic({
      code: "RETIRED_SELECTOR",
      file: kind === "variable" ? "<env>" : retired,
      ...(kind === "variable" ? { field: retired } : {}),
      message: `Retired ${subject} is no longer supported.`,
      got: retired,
      expected: current,
      fix:
        kind === "variable"
          ? `Set ${current} instead (it takes precedence and the retired variable is then ignored), or unset ${retired}.`
          : `Migrate to ${current} and remove ${retired}.`,
    });
  }
}

/**
 * Fail closed when a retired variable is set while its current counterpart is
 * not. A set current variable always wins, so the retired one is ignored then.
 */
export function rejectRetiredEnv(current: string, retired: readonly string[]): void {
  if (envValue(current) !== undefined) return;
  for (const name of retired) {
    if (envValue(name) !== undefined) throw new RetiredSelectorError(name, current, "variable");
  }
}

export function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

export interface LoadedWorkspace {
  readonly root: string;
  readonly rootSource: string;
  readonly workspace: WorkspaceConfig;
  readonly projects: Readonly<Record<string, Project>>;
  readonly projectNames: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

export const WORKSPACE_ALLOWED_HELPERS: readonly AllowedHelperImport[] = [
  { modulePath: "./schema/vasco-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./schema/vasco-dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./vasco-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./vasco-dsl/index.ts", helperName: "defineWorkspace" },
];

export const PROJECT_ALLOWED_HELPERS: readonly AllowedHelperImport[] = [
  { modulePath: "../../schema/vasco-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../schema/vasco-dsl/index.ts", helperName: "defineProject" },
  { modulePath: "../../vasco-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../vasco-dsl/index.ts", helperName: "defineProject" },
];

function toProject(raw: JsonValue): Project {
  if (!isPlainObject(raw)) {
    throw new Error("validated project must be a plain object");
  }
  if (raw.kind === "subdir") {
    return { kind: "subdir" };
  }
  return {
    kind: "external",
    repo: typeof raw.repo === "string" ? raw.repo : "",
    defaultBranch: typeof raw.defaultBranch === "string" ? raw.defaultBranch : "",
  };
}

function toWorkspaceConfig(raw: JsonValue): WorkspaceConfig {
  if (!isPlainObject(raw)) {
    throw new Error("validated workspace config must be a plain object");
  }
  const runtimes: WorkspaceRuntime[] = Array.isArray(raw.runtimes)
    ? raw.runtimes.filter(
        (r): r is WorkspaceRuntime =>
          r === "antigravity" || r === "claude" || r === "codex" || r === "grok",
      )
    : [];
  return {
    version: 1,
    name: typeof raw.name === "string" ? raw.name : "",
    runtimes,
  };
}

function isFile(p: string): boolean {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
}

function entryExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function hasWorkspaceMarkers(dir: string): boolean {
  return isFile(join(dir, TS_WORKSPACE_FILE)) || isFile(join(dir, PROJECT_DEFS_DIR, TS_INDEX_FILE));
}

/**
 * Return the first retired workspace marker in `dir` with its current form.
 * Detection checks existence only and never reads the file.
 */
export function findRetiredMarker(
  dir: string,
): { readonly file: string; readonly current: string } | undefined {
  for (const [file, current] of RETIRED_ROOT_FILES) {
    if (entryExists(join(dir, file))) return { file, current };
  }
  let entries: readonly import("node:fs").Dirent[];
  try {
    entries = readdirSync(join(dir, PROJECT_DEFS_DIR), { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries.toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const file = `${PROJECT_DEFS_DIR}/${entry.name}/${RETIRED_PROJECT_FILE}`;
    if (entryExists(join(dir, file))) {
      return { file, current: `${PROJECT_DEFS_DIR}/${entry.name}/${TS_PROJECT_FILE}` };
    }
  }
  return undefined;
}

/** Throw {@link RetiredSelectorError} when `dir` holds a retired marker. */
export function rejectRetiredMarkers(dir: string): void {
  const retired = findRetiredMarker(dir);
  if (retired !== undefined) {
    throw new RetiredSelectorError(retired.file, retired.current, "file");
  }
}

/**
 * Resolve the workspace root from explicit `--root`, `VASCO_ROOT`, or an upward
 * walk from `cwd` that stops at the first current or retired workspace marker.
 */
export function resolveWorkspaceRoot(explicitRoot?: string): {
  readonly root: string;
  readonly source: string;
} {
  const checkSelected = (
    raw: string,
    source: string,
  ): { readonly root: string; readonly source: string } => {
    const abs = resolve(raw.trim());
    rejectRetiredMarkers(abs);
    if (!hasWorkspaceMarkers(abs)) {
      throw new Error(
        `project registry not found at ${abs} from ${source} (expected ${TS_WORKSPACE_FILE} or ${PROJECT_DEFS_DIR}/${TS_INDEX_FILE})`,
      );
    }
    return { root: abs, source };
  };

  if (explicitRoot !== undefined && explicitRoot.trim().length > 0) {
    return checkSelected(explicitRoot, "--root");
  }
  rejectRetiredEnv(ROOT_ENV, RETIRED_ROOT_ENVS);
  const envVasco = envValue(ROOT_ENV);
  if (envVasco !== undefined) {
    return checkSelected(envVasco, ROOT_ENV);
  }

  let dir = resolve(process.cwd());
  while (true) {
    rejectRetiredMarkers(dir);
    if (hasWorkspaceMarkers(dir)) {
      return { root: dir, source: "cwd" };
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(
        `project registry not found above ${process.cwd()} (expected ${TS_WORKSPACE_FILE} or ${PROJECT_DEFS_DIR}/${TS_INDEX_FILE})`,
      );
    }
    dir = parent;
  }
}

/**
 * Load a TypeScript workspace, parsing every project manifest independently
 * for collect-all diagnostics.
 */
export function loadWorkspace(
  explicitRoot?: string,
  options?: { readonly allowLocalRepoPaths?: boolean },
): LoadedWorkspace {
  const { root, source: rootSource } = resolveWorkspaceRoot(explicitRoot);
  const diagnostics: Diagnostic[] = [];
  const projects: Record<string, Project> = Object.create(null) as Record<string, Project>;
  const defsDir = join(root, PROJECT_DEFS_DIR);

  // Parse project-defs/<name>/project.ts independently
  if (existsSync(defsDir)) {
    const entries = readdirSync(defsDir, { withFileTypes: true }).toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const relFile = `${PROJECT_DEFS_DIR}/${entry.name}/${TS_PROJECT_FILE}`;
      if (!isProjectName(entry.name)) {
        diagnostics.push(
          createDiagnostic({
            code: "INVALID_PROJECT_NAME",
            file: relFile,
            message: "Project directory name is not a valid lowercase kebab-case identifier.",
            got: entry.name,
            expected: "/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/",
            fix: "Rename the directory under `project-defs/` to lowercase kebab-case.",
          }),
        );
        continue;
      }
      const fullFile = join(defsDir, entry.name, TS_PROJECT_FILE);
      if (!existsSync(fullFile)) {
        diagnostics.push(
          createDiagnostic({
            code: "MISSING_PROJECT_MANIFEST",
            file: relFile,
            message: `Project directory \`${PROJECT_DEFS_DIR}/${entry.name}/\` is missing \`${TS_PROJECT_FILE}\`.`,
            fix: `Create ${relFile} using \`defineProject(...)\` or remove the empty directory.`,
          }),
        );
        continue;
      }
      if (lstatSync(fullFile).isSymbolicLink()) {
        diagnostics.push(
          createDiagnostic({
            code: "SYMLINK_FORBIDDEN",
            file: relFile,
            message: "Project manifest must be a regular file, not a symlink.",
            fix: `Replace the symlink at ${relFile} with a regular file.`,
          }),
        );
        continue;
      }
      const raw = readFileSync(fullFile, "utf8");
      const parsed = parseInertTsContract(raw, {
        file: relFile,
        allowedHelpers: PROJECT_ALLOWED_HELPERS,
        expectedExportName: "project",
      });
      if (!parsed.ok) {
        diagnostics.push(...parsed.diagnostics);
        continue;
      }
      const valErrs = validateProject(parsed.value, relFile, options);
      if (valErrs.length > 0) {
        diagnostics.push(...valErrs);
        continue;
      }
      projects[entry.name] = toProject(parsed.value);
    }
  }

  const projectNames = Object.keys(projects).toSorted();
  const wsFile = TS_WORKSPACE_FILE;
  const wsFull = join(root, wsFile);
  let workspace: WorkspaceConfig = { version: 1, name: "", runtimes: [] };
  if (!existsSync(wsFull)) {
    diagnostics.push(
      createDiagnostic({
        code: "MISSING_WORKSPACE_CONFIG",
        file: TS_WORKSPACE_FILE,
        message: `Missing required \`${TS_WORKSPACE_FILE}\` at workspace root.`,
        fix: `Create ${TS_WORKSPACE_FILE} exporting \`defineWorkspace({ version: 1, name: "...", runtimes: [...] })\`.`,
      }),
    );
  } else if (lstatSync(wsFull).isSymbolicLink()) {
    diagnostics.push(
      createDiagnostic({
        code: "SYMLINK_FORBIDDEN",
        file: wsFile,
        message: `${wsFile} must be a regular file, not a symlink.`,
        fix: `Replace the symlink at ${wsFile} with a regular file.`,
      }),
    );
  } else {
    const parsed = parseInertTsContract(readFileSync(wsFull, "utf8"), {
      file: wsFile,
      allowedHelpers: WORKSPACE_ALLOWED_HELPERS,
    });
    if (!parsed.ok) {
      diagnostics.push(...parsed.diagnostics);
    } else {
      const wsErrs = validateWorkspaceConfig(parsed.value, wsFile, projectNames);
      diagnostics.push(...wsErrs);
      if (wsErrs.length === 0) {
        workspace = toWorkspaceConfig(parsed.value);
      }
    }
  }

  return {
    root,
    rootSource,
    workspace: deepFreeze(workspace),
    projects: deepFreeze(projects),
    projectNames,
    diagnostics,
  };
}

/**
 * Resolve the main worktree of a repository (even when `root` is a linked worktree).
 * Falls back to `root` if `root` is not a Git repository.
 */
export async function resolveWorkspaceMainRoot(root: string): Promise<string> {
  const common = await gitOut(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common !== null && common.endsWith("/.git")) {
    return common.slice(0, -5);
  }
  return root;
}

/**
 * Resolve the canonical workspace project name (disjoint from all registered projects).
 */
export function resolveWorkspaceName(loaded: LoadedWorkspace, mainRoot: string): string {
  let name = loaded.workspace.name.trim();
  if (name.length === 0) {
    const base = basename(mainRoot).toLowerCase();
    name = isProjectName(base) ? base : "workspace";
  }
  if (!isProjectName(name)) {
    throw new Error(`invalid workspace name ${JSON.stringify(name)}`);
  }
  if (Object.prototype.hasOwnProperty.call(loaded.projects, name)) {
    throw new Error(
      `workspace name ${JSON.stringify(name)} collides with registered project project-defs/${name}`,
    );
  }
  return name;
}

/**
 * Resolve the workspace repository's authoritative upstream default branch from `origin/HEAD`.
 * Returns `""` when `origin/HEAD` is absent so GC never guesses a merge target.
 */
export async function resolveWorkspaceDefaultBranch(repo: string): Promise<string> {
  const ref = await gitOut(repo, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (ref === null || !ref.startsWith("origin/")) return "";
  const branch = ref.slice("origin/".length);
  if (branch.length === 0) return "";
  const exists = await gitOut(repo, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${branch}`,
  ]);
  return exists !== null ? branch : "";
}

/**
 * Serialize workspace registry mutations (`project add`/`rm`/`sync-index`) using
 * one canonical lock path (`<canonicalRoot>/.vasco.lock`) that works identically
 * across interactive shells, timers, and gitless roots.
 */
export async function withWorkspaceLock<T>(root: string, fn: () => Promise<T> | T): Promise<T> {
  const canonicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  const lockPath = join(canonicalRoot, WORKSPACE_LOCK_FILE);
  const maxAttempts = 50;
  const payload = JSON.stringify({ pid: process.pid, created: new Date().toISOString() }) + "\n";

  let acquired = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const fd = openSync(
        lockPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        writeFileSync(fd, payload, "utf8");
      } finally {
        closeSync(fd);
      }
      acquired = true;
      break;
    } catch {
      // Check if lock holder PID is dead (stale lock cleanup)
      try {
        const raw = readFileSync(lockPath, "utf8");
        const parsed = JSON.parse(raw) as { readonly pid?: number };
        if (typeof parsed.pid === "number" && parsed.pid > 0 && parsed.pid !== process.pid) {
          let alive = true;
          try {
            process.kill(parsed.pid, 0);
          } catch {
            alive = false;
          }
          if (!alive) {
            try {
              unlinkSync(lockPath);
            } catch {
              // another waiter raced us
            }
            continue;
          }
        }
      } catch {
        // lock disappeared or unreadable; retry
      }
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 40));
    }
  }

  if (!acquired) {
    throw new Error(`could not acquire workspace lock ${lockPath} after ${maxAttempts} attempts`);
  }

  try {
    return await fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // already removed
    }
  }
}
