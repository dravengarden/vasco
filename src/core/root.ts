// Canonical workspace root discovery, dual-format (TS + legacy TOML/YAML)
// loader with strict mixed-format rejection, linked-worktree main-root lookup,
// and single workspace-owned lock serialization.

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
import { parseLegacyToml } from "../legacy/toml.ts";
import { gitOut } from "./git.ts";

export const PROJECT_DEFS_DIR = "project-defs";
export const PROJECTS_DIR = "projects";
export const ROOT_ENV = "VASCO_ROOT";
export const LEGACY_LATTICE_ROOT_ENV = "LATTICE_ROOT";
export const LEGACY_LASSO_ROOT_ENV = "LASSO_ROOT";
export const LEGACY_ROOT_ENV = "COLUMBUS_ROOT";

export const LEGACY_WORKSPACE_FILE = "lasso.toml";
export const LEGACY_REGISTRY_FILE = "registry.toml";
export const LEGACY_PROJECT_FILE = "project.toml";

export const TS_WORKSPACE_FILE = "vasco.config.ts";
export const LATTICE_TS_WORKSPACE_FILE = "lattice.config.ts";
export const LEGACY_TS_WORKSPACE_FILE = "lasso.config.ts";
export const TS_INDEX_FILE = "index.ts";
export const TS_PROJECT_FILE = "project.ts";

export type WorkspaceFormat = "ts" | "legacy";

export interface LoadedWorkspace {
  readonly root: string;
  readonly rootSource: string;
  readonly format: WorkspaceFormat;
  readonly workspace: WorkspaceConfig;
  readonly projects: Readonly<Record<string, Project>>;
  readonly projectNames: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

export const WORKSPACE_ALLOWED_HELPERS: readonly AllowedHelperImport[] = [
  { modulePath: "./schema/vasco-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./schema/lattice-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./schema/vasco-dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./schema/lattice-dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./vasco-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./lattice-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./vasco-dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./lattice-dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./schema/lasso-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./schema/lasso-dsl/index.ts", helperName: "defineWorkspace" },
  { modulePath: "./lasso-dsl/contracts.ts", helperName: "defineWorkspace" },
  { modulePath: "./lasso-dsl/index.ts", helperName: "defineWorkspace" },
];

export const PROJECT_ALLOWED_HELPERS: readonly AllowedHelperImport[] = [
  { modulePath: "../../schema/vasco-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../schema/lattice-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../schema/vasco-dsl/index.ts", helperName: "defineProject" },
  { modulePath: "../../schema/lattice-dsl/index.ts", helperName: "defineProject" },
  { modulePath: "../../vasco-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../lattice-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../vasco-dsl/index.ts", helperName: "defineProject" },
  { modulePath: "../../lattice-dsl/index.ts", helperName: "defineProject" },
  { modulePath: "../../schema/lasso-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../schema/lasso-dsl/index.ts", helperName: "defineProject" },
  { modulePath: "../../lasso-dsl/contracts.ts", helperName: "defineProject" },
  { modulePath: "../../lasso-dsl/index.ts", helperName: "defineProject" },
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

function hasWorkspaceMarkers(dir: string): boolean {
  return (
    isFile(join(dir, PROJECT_DEFS_DIR, LEGACY_REGISTRY_FILE)) ||
    isFile(join(dir, TS_WORKSPACE_FILE)) ||
    isFile(join(dir, LATTICE_TS_WORKSPACE_FILE)) ||
    isFile(join(dir, LEGACY_TS_WORKSPACE_FILE)) ||
    isFile(join(dir, PROJECT_DEFS_DIR, TS_INDEX_FILE))
  );
}

/**
 * Resolve workspace root from explicit `--root`, `VASCO_ROOT`, `LASSO_ROOT`,
 * `COLUMBUS_ROOT`, or upward walk from `cwd`.
 */
export function resolveWorkspaceRoot(explicitRoot?: string): {
  readonly root: string;
  readonly source: string;
} {
  const checkExplicit = (
    raw: string,
    source: string,
  ): { readonly root: string; readonly source: string } => {
    const abs = resolve(raw.trim());
    if (!hasWorkspaceMarkers(abs)) {
      throw new Error(
        `project registry not found at ${abs} from ${source} (expected ${TS_WORKSPACE_FILE} or ${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE})`,
      );
    }
    return { root: abs, source };
  };

  if (explicitRoot !== undefined && explicitRoot.trim().length > 0) {
    return checkExplicit(explicitRoot, "--root");
  }
  const envVasco = process.env[ROOT_ENV]?.trim();
  if (envVasco !== undefined && envVasco.length > 0) {
    return checkExplicit(envVasco, ROOT_ENV);
  }
  const envLattice = process.env[LEGACY_LATTICE_ROOT_ENV]?.trim();
  if (envLattice) return checkExplicit(envLattice, LEGACY_LATTICE_ROOT_ENV);
  const envLasso = process.env[LEGACY_LASSO_ROOT_ENV]?.trim();
  if (envLasso !== undefined && envLasso.length > 0) {
    return checkExplicit(envLasso, LEGACY_LASSO_ROOT_ENV);
  }
  const envColumbus = process.env[LEGACY_ROOT_ENV]?.trim();
  if (envColumbus !== undefined && envColumbus.length > 0) {
    return checkExplicit(envColumbus, LEGACY_ROOT_ENV);
  }

  let dir = resolve(process.cwd());
  while (true) {
    if (hasWorkspaceMarkers(dir)) {
      return { root: dir, source: "cwd" };
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(
        `project registry not found above ${process.cwd()} (expected ${TS_WORKSPACE_FILE} or ${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE})`,
      );
    }
    dir = parent;
  }
}

/**
 * Detect workspace format (`"ts"` or `"legacy"`), explicitly rejecting any
 * mixed-format workspace with clear diagnostics naming all conflicting files.
 */
export function detectWorkspaceFormat(
  root: string,
):
  | { readonly ok: true; readonly format: WorkspaceFormat }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
  const tsMarkers: string[] = [];
  const legacyMarkers: string[] = [];

  const hasPrimaryTs = existsSync(join(root, TS_WORKSPACE_FILE));
  const hasLatticeTs = existsSync(join(root, LATTICE_TS_WORKSPACE_FILE));
  if (hasLatticeTs) tsMarkers.push(LATTICE_TS_WORKSPACE_FILE);
  const hasLegacyTs = existsSync(join(root, LEGACY_TS_WORKSPACE_FILE));
  if (hasPrimaryTs) tsMarkers.push(TS_WORKSPACE_FILE);
  if (hasLegacyTs) tsMarkers.push(LEGACY_TS_WORKSPACE_FILE);
  if (existsSync(join(root, PROJECT_DEFS_DIR, TS_INDEX_FILE))) {
    tsMarkers.push(`${PROJECT_DEFS_DIR}/${TS_INDEX_FILE}`);
  }
  if (existsSync(join(root, LEGACY_WORKSPACE_FILE))) legacyMarkers.push(LEGACY_WORKSPACE_FILE);
  if (existsSync(join(root, PROJECT_DEFS_DIR, LEGACY_REGISTRY_FILE))) {
    legacyMarkers.push(`${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE}`);
  }

  const defsDir = join(root, PROJECT_DEFS_DIR);
  if (existsSync(defsDir)) {
    for (const entry of readdirSync(defsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (existsSync(join(defsDir, entry.name, TS_PROJECT_FILE))) {
        tsMarkers.push(`${PROJECT_DEFS_DIR}/${entry.name}/${TS_PROJECT_FILE}`);
      }
      if (existsSync(join(defsDir, entry.name, LEGACY_PROJECT_FILE))) {
        legacyMarkers.push(`${PROJECT_DEFS_DIR}/${entry.name}/${LEGACY_PROJECT_FILE}`);
      }
    }
  }

  const wiActive = join(root, "work-items", "active");
  if (existsSync(wiActive)) {
    for (const entry of readdirSync(wiActive, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (existsSync(join(wiActive, entry.name, "item.ts"))) {
        tsMarkers.push(`work-items/active/${entry.name}/item.ts`);
      }
      if (existsSync(join(wiActive, entry.name, "item.yaml"))) {
        legacyMarkers.push(`work-items/active/${entry.name}/item.yaml`);
      }
    }
  }

  if (tsMarkers.length > 0 && legacyMarkers.length > 0) {
    return {
      ok: false,
      diagnostics: [
        createDiagnostic({
          code: "MIXED_WORKSPACE_FORMAT",
          file: ".",
          message: `Workspace mixes TypeScript contracts (${tsMarkers.slice(0, 4).join(", ")}) and legacy TOML/YAML (${legacyMarkers.slice(0, 4).join(", ")}).`,
          expected: "either pure TypeScript contracts OR pure legacy TOML/YAML",
          fix: "Complete migration to TypeScript contracts or remove partial TS files to stay on legacy TOML/YAML.",
        }),
      ],
    };
  }

  if ([hasPrimaryTs, hasLatticeTs, hasLegacyTs].filter(Boolean).length > 1) {
    return {
      ok: false,
      diagnostics: [
        createDiagnostic({
          code: "DUPLICATE_WORKSPACE_CONFIG",
          file: TS_WORKSPACE_FILE,
          message: `Workspace contains multiple root configs: ${[TS_WORKSPACE_FILE, LATTICE_TS_WORKSPACE_FILE, LEGACY_TS_WORKSPACE_FILE].filter((file) => existsSync(join(root, file))).join(", ")}.`,
          expected: "exactly one of vasco.config.ts, lattice.config.ts, lasso.config.ts",
          fix: "Keep exactly one root configuration; migrate to vasco.config.ts.",
        }),
      ],
    };
  }

  if (tsMarkers.length > 0) {
    return { ok: true, format: "ts" };
  }
  if (legacyMarkers.length > 0) {
    return { ok: true, format: "legacy" };
  }

  return {
    ok: false,
    diagnostics: [
      createDiagnostic({
        code: "WORKSPACE_NOT_FOUND",
        file: ".",
        message: "No Vasco workspace markers found.",
        expected: `${TS_WORKSPACE_FILE} or ${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE}`,
        fix: `Create ${TS_WORKSPACE_FILE} (TS workspace) or ${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE} (legacy workspace).`,
      }),
    ],
  };
}

/**
 * Load a workspace (both TS and legacy TOML/YAML formats), parsing every
 * project manifest independently for collect-all diagnostics.
 */
export function loadWorkspace(
  explicitRoot?: string,
  options?: { readonly allowLocalRepoPaths?: boolean },
): LoadedWorkspace {
  const { root, source: rootSource } = resolveWorkspaceRoot(explicitRoot);
  const fmt = detectWorkspaceFormat(root);
  if (!fmt.ok) {
    return {
      root,
      rootSource,
      format: "ts",
      workspace: deepFreeze({ version: 1, name: "", runtimes: [] }),
      projects: deepFreeze({}),
      projectNames: [],
      diagnostics: fmt.diagnostics,
    };
  }

  const diagnostics: Diagnostic[] = [];
  const projects: Record<string, Project> = Object.create(null) as Record<string, Project>;
  const defsDir = join(root, PROJECT_DEFS_DIR);

  if (fmt.format === "ts") {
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
    const wsFile = existsSync(join(root, TS_WORKSPACE_FILE))
      ? TS_WORKSPACE_FILE
      : existsSync(join(root, LATTICE_TS_WORKSPACE_FILE))
        ? LATTICE_TS_WORKSPACE_FILE
        : existsSync(join(root, LEGACY_TS_WORKSPACE_FILE))
          ? LEGACY_TS_WORKSPACE_FILE
          : TS_WORKSPACE_FILE;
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
      format: "ts",
      workspace: deepFreeze(workspace),
      projects: deepFreeze(projects),
      projectNames,
      diagnostics,
    };
  }

  // Legacy TOML workspace (`lasso.toml` + `project-defs/registry.toml` + `project.toml`)
  const regFile = join(defsDir, LEGACY_REGISTRY_FILE);
  if (!existsSync(regFile)) {
    diagnostics.push(
      createDiagnostic({
        code: "MISSING_REGISTRY",
        file: `${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE}`,
        message: "Missing legacy `project-defs/registry.toml`.",
        fix: "Create `project-defs/registry.toml` with `version = 1`.",
      }),
    );
  } else {
    const regParsed = parseLegacyToml(
      readFileSync(regFile, "utf8"),
      `${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE}`,
    );
    if (!regParsed.ok) {
      diagnostics.push(...regParsed.diagnostics);
    } else if (regParsed.data.version !== 1) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_VERSION",
          file: `${PROJECT_DEFS_DIR}/${LEGACY_REGISTRY_FILE}`,
          field: "version",
          message: "Legacy registry version must be 1.",
          got: String(regParsed.data.version),
          expected: "1",
          fix: "Set `version = 1` in `project-defs/registry.toml`.",
        }),
      );
    }
  }

  if (existsSync(defsDir)) {
    const entries = readdirSync(defsDir, { withFileTypes: true }).toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const relFile = `${PROJECT_DEFS_DIR}/${entry.name}/${LEGACY_PROJECT_FILE}`;
      if (!isProjectName(entry.name)) {
        diagnostics.push(
          createDiagnostic({
            code: "INVALID_PROJECT_NAME",
            file: relFile,
            message: "Project directory name is not valid.",
            got: entry.name,
            fix: "Use lowercase kebab-case under `project-defs/`.",
          }),
        );
        continue;
      }
      const fullFile = join(defsDir, entry.name, LEGACY_PROJECT_FILE);
      if (!existsSync(fullFile)) continue;
      const parsed = parseLegacyToml(readFileSync(fullFile, "utf8"), relFile);
      if (!parsed.ok) {
        diagnostics.push(...parsed.diagnostics);
        continue;
      }
      // Map legacy snake_case `default_branch` -> canonical `defaultBranch`
      const mapped: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
      for (const [k, v] of Object.entries(parsed.data)) {
        if (k === "default_branch") {
          mapped.defaultBranch = v;
        } else {
          mapped[k] = v;
        }
      }
      const valErrs = validateProject(mapped, relFile, { allowLocalRepoPaths: true });
      if (valErrs.length > 0) {
        diagnostics.push(...valErrs);
        continue;
      }
      projects[entry.name] = toProject(mapped);
    }
  }

  const projectNames = Object.keys(projects).toSorted();
  const wsToml = join(root, LEGACY_WORKSPACE_FILE);
  let wsName = "";
  let wsRuntimes: readonly WorkspaceRuntime[] = [];
  if (existsSync(wsToml)) {
    const parsed = parseLegacyToml(readFileSync(wsToml, "utf8"), LEGACY_WORKSPACE_FILE);
    if (!parsed.ok) {
      diagnostics.push(...parsed.diagnostics);
    } else if (isPlainObject(parsed.data)) {
      if (typeof parsed.data.name === "string") {
        wsName = parsed.data.name.trim();
      }
      if (Array.isArray(parsed.data.runtimes)) {
        wsRuntimes = parsed.data.runtimes.filter(
          (r): r is WorkspaceRuntime =>
            r === "antigravity" || r === "claude" || r === "codex" || r === "grok",
        );
      }
    }
  }

  return {
    root,
    rootSource,
    format: "legacy",
    workspace: deepFreeze({ version: 1, name: wsName, runtimes: wsRuntimes }),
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
 * one canonical lock path (`<canonicalRoot>/.lattice.lock`) that works identically
 * across interactive shells, timers, and gitless roots.
 */
export async function withWorkspaceLock<T>(root: string, fn: () => Promise<T> | T): Promise<T> {
  const canonicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  // Share the lock with the previous Lattice executable during the host transition.
  const lockPath = join(canonicalRoot, ".lattice.lock");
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
