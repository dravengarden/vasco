// Canonical workspace root discovery, retired-selector rejection, the
// TypeScript workspace loader, linked-worktree instance-root lookup, local
// overlay loading, and self-healing workspace lock serialization.

import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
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
  validateLocalOverlay,
  validateWorkspaceConfig,
  type AllowedHelperImport,
  type CloneProject,
  type Diagnostic,
  type InlineProject,
  type JsonValue,
  type LocalProjectOverride,
  type Project,
  type ProjectAccessMode,
  type ProjectMetaValue,
  type WorkspaceConfig,
  type WorkspaceLayout,
  type WorkspaceLocalOverlay,
  type WorkspaceRuntime,
} from "../dsl/index.ts";
import { gitOut } from "./git.ts";

export const ROOT_ENV = "VASCO_ROOT";
export const INSTANCE_ROOT_ENV = "VASCO_INSTANCE_ROOT";

export const TS_WORKSPACE_FILE = "vasco.config.ts";
export const VASCO_DIR = ".vasco";
export const VASCO_DSL_DIR = ".vasco/dsl";
export const VASCO_GITIGNORE_FILE = ".vasco/.gitignore";
export const VASCO_LOCAL_FILE = ".vasco/local.json";
export const VASCO_STATE_DIR = ".vasco/state";
export const WORKSPACE_LOCK_FILE = ".vasco/state/workspace.lock";

/** Retired workspace-root variables; each maps to {@link ROOT_ENV}. */
export const RETIRED_ROOT_ENVS = ["LATTICE_ROOT", "LASSO_ROOT", "COLUMBUS_ROOT"] as const;

/** Retired root-level marker files/directories and the current form that replaces each. */
const RETIRED_ROOT_MARKERS: readonly (readonly [string, string])[] = [
  ["lattice.config.ts", TS_WORKSPACE_FILE],
  ["lasso.config.ts", TS_WORKSPACE_FILE],
  ["lasso.toml", TS_WORKSPACE_FILE],
  ["project-defs", TS_WORKSPACE_FILE],
];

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
  readonly localOverlay?: WorkspaceLocalOverlay;
  readonly localOverlayPath?: string;
  readonly diagnostics: readonly Diagnostic[];
}

export const WORKSPACE_ALLOWED_HELPERS: readonly AllowedHelperImport[] = [
  { modulePath: "./.vasco/dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./.vasco/dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "vasco/dsl", helperName: "defineWorkspace" },
  { modulePath: "./src/dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./src/dsl/contracts.ts", helperName: "defineWorkspace" },
];

function toProject(raw: JsonValue): Project {
  if (!isPlainObject(raw)) {
    throw new Error("validated project must be a plain object");
  }
  const description = typeof raw.description === "string" ? raw.description : "";
  const path = typeof raw.path === "string" ? raw.path : undefined;
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === "string")
    : undefined;
  let meta: Record<string, ProjectMetaValue> | undefined;
  if (isPlainObject(raw.meta)) {
    meta = Object.create(null) as Record<string, ProjectMetaValue>;
    for (const [k, v] of Object.entries(raw.meta)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        meta[k] = v;
      }
    }
  }
  const common = {
    description,
    ...(path !== undefined ? { path } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(meta !== undefined ? { meta } : {}),
  };
  if (raw.source === "inline") {
    const inlineProj: InlineProject = { source: "inline", ...common };
    return inlineProj;
  }
  const defaultBranch = typeof raw.defaultBranch === "string" ? raw.defaultBranch : undefined;
  const cloneProj: CloneProject = {
    source: "clone",
    repo: typeof raw.repo === "string" ? raw.repo : "",
    ...(defaultBranch !== undefined ? { defaultBranch } : {}),
    ...common,
  };
  return cloneProj;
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
  let layout: WorkspaceLayout | undefined;
  if (isPlainObject(raw.layout)) {
    layout = typeof raw.layout.root === "string" ? { root: raw.layout.root } : {};
  }
  const projects: Record<string, Project> = Object.create(null) as Record<string, Project>;
  if (isPlainObject(raw.projects)) {
    for (const id of Object.keys(raw.projects).toSorted()) {
      const entry = raw.projects[id];
      if (entry !== undefined && isPlainObject(entry)) {
        projects[id] = toProject(entry);
      }
    }
  }
  return {
    version: 1,
    name: typeof raw.name === "string" ? raw.name : "",
    runtimes,
    ...(layout !== undefined ? { layout } : {}),
    projects,
  };
}

function toLocalOverlay(raw: JsonValue): WorkspaceLocalOverlay {
  if (!isPlainObject(raw)) {
    throw new Error("validated local overlay must be a plain object");
  }
  const managedBy = typeof raw.managedBy === "string" ? raw.managedBy : undefined;
  const include = Array.isArray(raw.include)
    ? raw.include.filter((s): s is string => typeof s === "string")
    : undefined;
  const exclude = Array.isArray(raw.exclude)
    ? raw.exclude.filter((s): s is string => typeof s === "string")
    : undefined;
  let projects: Record<string, LocalProjectOverride> | undefined;
  if (isPlainObject(raw.projects)) {
    projects = Object.create(null) as Record<string, LocalProjectOverride>;
    for (const id of Object.keys(raw.projects).toSorted()) {
      const entry = raw.projects[id];
      if (!isPlainObject(entry)) continue;
      const access: ProjectAccessMode | undefined =
        entry.access === "read-only" || entry.access === "read-write" ? entry.access : undefined;
      projects[id] = {
        ...(typeof entry.selected === "boolean" ? { selected: entry.selected } : {}),
        ...(typeof entry.path === "string" ? { path: entry.path } : {}),
        ...(access !== undefined ? { access } : {}),
      };
    }
  }
  return {
    version: 1,
    ...(managedBy !== undefined ? { managedBy } : {}),
    ...(include !== undefined ? { include } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
    ...(projects !== undefined ? { projects } : {}),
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
  return isFile(join(dir, TS_WORKSPACE_FILE));
}

/**
 * Return the first retired workspace marker in `dir` with its current form.
 * Detection checks existence only and never reads the file or directory.
 */
export function findRetiredMarker(
  dir: string,
): { readonly file: string; readonly current: string } | undefined {
  for (const [file, current] of RETIRED_ROOT_MARKERS) {
    if (entryExists(join(dir, file))) return { file, current };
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
        `workspace config not found at ${abs} from ${source} (expected ${TS_WORKSPACE_FILE})`,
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
        `workspace config not found above ${process.cwd()} (expected ${TS_WORKSPACE_FILE})`,
      );
    }
    dir = parent;
  }
}

/** Load and validate `.vasco/local.json` from `overlayPath` (regular file or symlink). */
export function loadLocalOverlayFromPath(
  overlayPath: string,
  projects: Readonly<Record<string, Project>>,
): {
  readonly overlay?: WorkspaceLocalOverlay;
  readonly diagnostics: readonly Diagnostic[];
} {
  if (!entryExists(overlayPath)) {
    return { diagnostics: [] };
  }
  let rawText: string;
  try {
    rawText = readFileSync(overlayPath, "utf8");
  } catch (err) {
    return {
      diagnostics: [
        createDiagnostic({
          code: "UNREADABLE_LOCAL_OVERLAY",
          file: VASCO_LOCAL_FILE,
          message: `Could not read ${VASCO_LOCAL_FILE}: ${err instanceof Error ? err.message : String(err)}`,
          fix: `Ensure ${VASCO_LOCAL_FILE} is a readable JSON file or valid symlink.`,
        }),
      ],
    };
  }
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(rawText) as JsonValue;
  } catch (err) {
    return {
      diagnostics: [
        createDiagnostic({
          code: "INVALID_LOCAL_OVERLAY_JSON",
          file: VASCO_LOCAL_FILE,
          message: `Invalid JSON in ${VASCO_LOCAL_FILE}: ${err instanceof Error ? err.message : String(err)}`,
          fix: `Fix the JSON syntax in ${VASCO_LOCAL_FILE}.`,
        }),
      ],
    };
  }
  const diags = validateLocalOverlay(parsed, VASCO_LOCAL_FILE, projects);
  if (diags.length > 0) {
    return { diagnostics: diags };
  }
  return { overlay: deepFreeze(toLocalOverlay(parsed)), diagnostics: [] };
}

/** Check `.vasco/.gitignore` covers `local.json` and `state/` when `.vasco/` exists. */
export function checkVascoInternalGitignore(root: string): readonly Diagnostic[] {
  const vascoDir = join(root, VASCO_DIR);
  if (!existsSync(vascoDir)) return [];
  const giPath = join(root, VASCO_GITIGNORE_FILE);
  if (!existsSync(giPath)) {
    return [
      createDiagnostic({
        code: "MISSING_VASCO_GITIGNORE",
        file: VASCO_GITIGNORE_FILE,
        message: "Missing `.vasco/.gitignore` protecting untracked `local.json` and `state/`.",
        fix: "Create `.vasco/.gitignore` containing `local.json` and `state/`.",
      }),
    ];
  }
  if (lstatSync(giPath).isSymbolicLink()) {
    return [
      createDiagnostic({
        code: "SYMLINK_FORBIDDEN",
        file: VASCO_GITIGNORE_FILE,
        message: "`.vasco/.gitignore` must be a regular tracked file, not a symlink.",
        fix: "Replace `.vasco/.gitignore` with a regular file ignoring `local.json` and `state/`.",
      }),
    ];
  }
  const lines = readFileSync(giPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  const coversLocal = lines.some((l) => l === "local.json" || l === "/local.json");
  const coversState = lines.some(
    (l) => l === "state/" || l === "/state/" || l === "state" || l === "/state",
  );
  const diags: Diagnostic[] = [];
  if (!coversLocal || !coversState) {
    const missing: string[] = [];
    if (!coversLocal) missing.push("local.json");
    if (!coversState) missing.push("state/");
    diags.push(
      createDiagnostic({
        code: "INCOMPLETE_VASCO_GITIGNORE",
        file: VASCO_GITIGNORE_FILE,
        message: `\`.vasco/.gitignore\` must ignore ${missing.join(" and ")}.`,
        fix: `Add ${missing.join(" and ")} entries to \`.vasco/.gitignore\`.`,
      }),
    );
  }
  return diags;
}

/**
 * Load a TypeScript workspace statically from `vasco.config.ts`, plus optional
 * `.vasco/local.json` and `.vasco/.gitignore` checks.
 */
export function loadWorkspace(
  explicitRoot?: string,
  options?: { readonly allowLocalRepoPaths?: boolean },
): LoadedWorkspace {
  const { root, source: rootSource } = resolveWorkspaceRoot(explicitRoot);
  const diagnostics: Diagnostic[] = [];
  const wsFile = TS_WORKSPACE_FILE;
  const wsFull = join(root, wsFile);
  let workspace: WorkspaceConfig = { version: 1, name: "", runtimes: [], projects: {} };

  if (!existsSync(wsFull)) {
    diagnostics.push(
      createDiagnostic({
        code: "MISSING_WORKSPACE_CONFIG",
        file: TS_WORKSPACE_FILE,
        message: `Missing required \`${TS_WORKSPACE_FILE}\` at workspace root.`,
        fix: `Create ${TS_WORKSPACE_FILE} exporting \`defineWorkspace({ version: 1, name: "...", runtimes: [...], projects: { ... } })\`.`,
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
      const wsErrs = validateWorkspaceConfig(parsed.value, wsFile, options);
      diagnostics.push(...wsErrs);
      if (wsErrs.length === 0) {
        workspace = toWorkspaceConfig(parsed.value);
      }
    }
  }

  diagnostics.push(...checkVascoInternalGitignore(root));

  let localOverlay: WorkspaceLocalOverlay | undefined;
  let localOverlayPath: string | undefined;
  const directOverlay = join(root, VASCO_LOCAL_FILE);
  if (entryExists(directOverlay)) {
    const loadedOverlay = loadLocalOverlayFromPath(directOverlay, workspace.projects);
    diagnostics.push(...loadedOverlay.diagnostics);
    if (loadedOverlay.overlay !== undefined) {
      localOverlay = loadedOverlay.overlay;
      localOverlayPath = directOverlay;
    }
  }

  const projectNames = Object.keys(workspace.projects).toSorted();

  return {
    root,
    rootSource,
    workspace: deepFreeze(workspace),
    projects: deepFreeze(workspace.projects),
    projectNames,
    ...(localOverlay !== undefined ? { localOverlay } : {}),
    ...(localOverlayPath !== undefined ? { localOverlayPath } : {}),
    diagnostics,
  };
}

export interface ResolvedInstanceRoot {
  readonly ok: true;
  readonly instanceRoot: string | null;
  readonly inLinkedWorktree: boolean;
  readonly source: "primary" | "env" | "git-common-dir" | "unavailable";
}

export interface InvalidInstanceRoot {
  readonly ok: false;
  readonly error: string;
}

/**
 * Strictly resolve the workspace instance root when operating inside a linked
 * workspace worktree:
 * 1. `$VASCO_INSTANCE_ROOT` if set (must be an existing directory with `vasco.config.ts`).
 * 2. Parent of `git-common-dir` ONLY when it ends with `/.git` and contains `vasco.config.ts`.
 * 3. Otherwise `null` (`unavailable`) — never guesses from bare/snapshot common dirs.
 */
export async function resolveWorkspaceInstanceRoot(
  root: string,
): Promise<ResolvedInstanceRoot | InvalidInstanceRoot> {
  const realRoot = existsSync(root) ? realpathSync(root) : resolve(root);

  const envInst = envValue(INSTANCE_ROOT_ENV);
  if (envInst !== undefined) {
    const abs = resolve(envInst);
    let isDir = false;
    try {
      isDir = statSync(abs).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      return {
        ok: false,
        error: `${INSTANCE_ROOT_ENV}=${JSON.stringify(envInst)} does not point to an existing directory`,
      };
    }
    const retired = findRetiredMarker(abs);
    if (retired !== undefined) {
      return {
        ok: false,
        error: `${INSTANCE_ROOT_ENV}=${JSON.stringify(abs)} contains retired marker ${retired.file}`,
      };
    }
    if (!isFile(join(abs, TS_WORKSPACE_FILE))) {
      return {
        ok: false,
        error: `${INSTANCE_ROOT_ENV}=${JSON.stringify(abs)} is missing ${TS_WORKSPACE_FILE}`,
      };
    }
    const realInst = realpathSync(abs);
    return {
      ok: true,
      instanceRoot: abs,
      inLinkedWorktree: realInst !== realRoot,
      source: "env",
    };
  }

  const gitDir = await gitOut(root, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const commonDir = await gitOut(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);

  if (gitDir === null || commonDir === null) {
    return { ok: true, instanceRoot: root, inLinkedWorktree: false, source: "primary" };
  }

  if (gitDir === commonDir) {
    return { ok: true, instanceRoot: root, inLinkedWorktree: false, source: "primary" };
  }

  // Inside a linked worktree: only derive instanceRoot when commonDir ends with `/.git`
  // AND its parent holds a valid current workspace marker without retired markers.
  if (commonDir.endsWith("/.git")) {
    const candidate = commonDir.slice(0, -5);
    if (findRetiredMarker(candidate) === undefined && isFile(join(candidate, TS_WORKSPACE_FILE))) {
      return {
        ok: true,
        instanceRoot: candidate,
        inLinkedWorktree: true,
        source: "git-common-dir",
      };
    }
  }

  return {
    ok: true,
    instanceRoot: null,
    inLinkedWorktree: true,
    source: "unavailable",
  };
}

/**
 * Resolve the main worktree of a repository (even when `root` is a linked worktree).
 * Returns `null` when inside a linked worktree whose instance root cannot be verified.
 */
export async function resolveWorkspaceMainRoot(root: string): Promise<string> {
  const res = await resolveWorkspaceInstanceRoot(root);
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.instanceRoot ?? root;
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
      `workspace name ${JSON.stringify(name)} collides with registered project ${name} in ${TS_WORKSPACE_FILE}`,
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

function readHostBootId(): string | null {
  try {
    const id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as { readonly code?: string } | null)?.code;
    // EPERM means the process exists under another UID; ESRCH means dead.
    return code === "EPERM";
  }
}

/**
 * Serialize workspace registry mutations (`project add`/`rm`) using the
 * self-healing lock at `<canonicalRoot>/.vasco/state/workspace.lock` recording
 * `{ pid, bootId, created }`.
 */
export async function withWorkspaceLock<T>(root: string, fn: () => Promise<T> | T): Promise<T> {
  const canonicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  const stateDir = join(canonicalRoot, VASCO_STATE_DIR);
  mkdirSync(stateDir, { recursive: true, mode: 0o755 });
  const lockPath = join(canonicalRoot, WORKSPACE_LOCK_FILE);
  const maxAttempts = 50;
  const bootId = readHostBootId();
  const payload =
    JSON.stringify({ pid: process.pid, bootId, created: new Date().toISOString() }) + "\n";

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
      // Self-heal stale lock if bootId changed or same-boot PID is dead.
      try {
        const raw = readFileSync(lockPath, "utf8");
        const parsed = JSON.parse(raw) as {
          readonly pid?: number;
          readonly bootId?: string | null;
        };
        const staleBoot =
          typeof parsed.bootId === "string" &&
          parsed.bootId.length > 0 &&
          bootId !== null &&
          parsed.bootId !== bootId;
        const stalePid =
          !staleBoot &&
          typeof parsed.pid === "number" &&
          parsed.pid > 0 &&
          parsed.pid !== process.pid &&
          !isPidAlive(parsed.pid);
        if (staleBoot || stalePid) {
          try {
            unlinkSync(lockPath);
          } catch {
            // another waiter raced us
          }
          continue;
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
