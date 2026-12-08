// Dual-format durable work-items store (`work-items/active/<id>/item.ts` in TS
// workspaces, `work-items/active/<id>/item.yaml` in legacy API 2 workspaces).
// Never mirrors live session/task status (`plan.md`, `progress.md`, `status.md`
// are explicitly rejected).

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createDiagnostic,
  isPlainObject,
  isProjectName,
  parseInertTsContract,
  validateWorkItem,
  validateWorkItemAdapter,
  type AllowedHelperImport,
  type Diagnostic,
  type JsonValue,
  type WorkItem,
  type WorkItemRecipe,
} from "../dsl/index.ts";
import { parseLegacyWorkItemYaml, renderLegacyWorkItemYaml } from "../legacy/yaml.ts";
import type { LoadedWorkspace, WorkspaceFormat } from "./root.ts";

export const WORK_ITEMS_DIR = "work-items";
export const WORK_ITEMS_ACTIVE_DIR = "active";
export const LEGACY_WORK_ITEM_FILE = "item.yaml";
export const TS_WORK_ITEM_FILE = "item.ts";

const FORBIDDEN_RUNTIME_ARTIFACTS = new Set(["plan.md", "progress.md", "status.md"]);

const WORK_ITEM_ALLOWED_HELPERS: readonly AllowedHelperImport[] = [
  { modulePath: "../../dsl.ts", helperName: "defineWorkspaceWorkItem" },
  { modulePath: "../../../schema/vasco-dsl/contracts.ts", helperName: "defineWorkItem" },
  { modulePath: "../../../schema/lattice-dsl/contracts.ts", helperName: "defineWorkItem" },
  { modulePath: "../../../vasco-dsl/contracts.ts", helperName: "defineWorkItem" },
  { modulePath: "../../../lattice-dsl/contracts.ts", helperName: "defineWorkItem" },
  { modulePath: "../../../schema/lasso-dsl/contracts.ts", helperName: "defineWorkItem" },
  { modulePath: "../../../lasso-dsl/contracts.ts", helperName: "defineWorkItem" },
];

export interface LoadedWorkItem {
  readonly version: 2 | 3;
  readonly id: string;
  readonly title: string;
  readonly projects?: readonly string[];
  readonly recipe?: WorkItemRecipe;
  readonly blockedReason?: string;
  readonly created: string;
}

export function activeWorkItemDir(root: string, id: string): string {
  return join(root, WORK_ITEMS_DIR, WORK_ITEMS_ACTIVE_DIR, id);
}

export function renderWorkItemAdapterTs(contractsModule: string): string {
  return `import type { ProjectId } from "../project-defs/index.ts";
import { defineWorkItem, type WorkItem } from ${JSON.stringify(contractsModule)};

/** Declare an active workspace work item with compile-time ProjectId validation. */
export function defineWorkspaceWorkItem(item: WorkItem<ProjectId>): WorkItem<ProjectId> {
    return defineWorkItem(item);
}
`;
}

export function renderWorkItemTs(
  item: LoadedWorkItem,
  helperImport: string = "../../dsl.ts",
): string {
  const helperName = helperImport === "../../dsl.ts" ? "defineWorkspaceWorkItem" : "defineWorkItem";
  const lines: string[] = [
    `import { ${helperName} } from ${JSON.stringify(helperImport)};`,
    "",
    `export const item = ${helperName}({`,
    `    version: 3,`,
    `    id: ${JSON.stringify(item.id)},`,
    `    title: ${JSON.stringify(item.title)},`,
  ];
  if (item.projects !== undefined && item.projects.length > 0) {
    lines.push(`    projects: [${item.projects.map((p) => JSON.stringify(p)).join(", ")}],`);
  }
  if (item.recipe !== undefined) {
    lines.push(`    recipe: ${JSON.stringify(item.recipe)},`);
  }
  if (item.blockedReason !== undefined) {
    lines.push(`    blockedReason: ${JSON.stringify(item.blockedReason)},`);
  }
  lines.push(`    created: ${JSON.stringify(item.created)},`);
  lines.push("});");
  return `${lines.join("\n")}\n`;
}

function toLoadedWorkItem(raw: Readonly<Record<string, JsonValue>>): LoadedWorkItem {
  const projects = Array.isArray(raw.projects)
    ? raw.projects.filter((p): p is string => typeof p === "string")
    : undefined;
  const recipe =
    raw.recipe === "bug" ||
    raw.recipe === "design" ||
    raw.recipe === "feature" ||
    raw.recipe === "migration" ||
    raw.recipe === "ops" ||
    raw.recipe === "spike"
      ? raw.recipe
      : undefined;
  const blockedReason = typeof raw.blockedReason === "string" ? raw.blockedReason : undefined;
  return {
    version: raw.version === 3 ? 3 : 2,
    id: typeof raw.id === "string" ? raw.id : "",
    title: typeof raw.title === "string" ? raw.title : "",
    ...(projects !== undefined && projects.length > 0 ? { projects } : {}),
    ...(recipe !== undefined ? { recipe } : {}),
    ...(blockedReason !== undefined ? { blockedReason } : {}),
    created: typeof raw.created === "string" ? raw.created : "",
  };
}

/** Load one active work item by ID with strict validation. */
export function loadWorkItem(
  root: string,
  format: WorkspaceFormat,
  id: string,
  registeredProjects?: readonly string[],
):
  | { readonly ok: true; readonly item: LoadedWorkItem }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
  if (!isProjectName(id)) {
    return {
      ok: false,
      diagnostics: [
        createDiagnostic({
          code: "INVALID_WORK_ITEM_ID",
          file: `${WORK_ITEMS_DIR}/${WORK_ITEMS_ACTIVE_DIR}/${id}`,
          message: "Invalid work-item identifier.",
          got: id,
          expected: "/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/",
          fix: "Use a lowercase kebab-case work-item ID.",
        }),
      ],
    };
  }

  const dir = activeWorkItemDir(root, id);
  const filename = format === "ts" ? TS_WORK_ITEM_FILE : LEGACY_WORK_ITEM_FILE;
  const relFile = `${WORK_ITEMS_DIR}/${WORK_ITEMS_ACTIVE_DIR}/${id}/${filename}`;
  const fullPath = join(dir, filename);

  if (!existsSync(fullPath)) {
    return {
      ok: false,
      diagnostics: [
        createDiagnostic({
          code: "WORK_ITEM_NOT_FOUND",
          file: relFile,
          message: `Work item \`${id}\` metadata file is missing.`,
          fix: `Create ${relFile} via \`vasco work-item new\` or check the work-item ID.`,
        }),
      ],
    };
  }

  if (lstatSync(fullPath).isSymbolicLink()) {
    return {
      ok: false,
      diagnostics: [
        createDiagnostic({
          code: "SYMLINK_FORBIDDEN",
          file: relFile,
          message: "Work-item metadata must be a regular file, not a symlink.",
          fix: `Replace the symlink at ${relFile} with a regular file.`,
        }),
      ],
    };
  }

  const rawText = readFileSync(fullPath, "utf8");
  let data: Readonly<Record<string, JsonValue>>;

  if (format === "ts") {
    const parsed = parseInertTsContract(rawText, {
      file: relFile,
      allowedHelpers: WORK_ITEM_ALLOWED_HELPERS,
      expectedExportName: "item",
    });
    if (!parsed.ok) {
      return { ok: false, diagnostics: parsed.diagnostics };
    }
    if (!isPlainObject(parsed.value)) {
      return {
        ok: false,
        diagnostics: [
          createDiagnostic({
            code: "EXPECTED_OBJECT",
            file: relFile,
            message: "Work-item contract must export an object literal.",
            fix: "Pass an object literal to `defineWorkspaceWorkItem({ ... })`.",
          }),
        ],
      };
    }
    data = parsed.value;
  } else {
    const parsed = parseLegacyWorkItemYaml(rawText, relFile);
    if (!parsed.ok) {
      return { ok: false, diagnostics: parsed.diagnostics };
    }
    // Map legacy snake_case `blocked_reason` -> canonical `blockedReason`
    const mapped: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
    for (const [k, v] of Object.entries(parsed.data)) {
      if (k === "blocked_reason") {
        mapped.blockedReason = v;
      } else {
        mapped[k] = v;
      }
    }
    data = mapped;
  }

  const valErrs = validateWorkItem(data, relFile, id, registeredProjects);
  if (valErrs.length > 0) {
    return { ok: false, diagnostics: valErrs };
  }
  return { ok: true, item: toLoadedWorkItem(data) };
}

/**
 * List all active work items sorted by ID, collecting diagnostics across every
 * entry independently so one broken item never hides errors in others.
 */
export function listActiveWorkItems(
  root: string,
  format: WorkspaceFormat,
  registeredProjects?: readonly string[],
): { readonly items: readonly LoadedWorkItem[]; readonly diagnostics: readonly Diagnostic[] } {
  const activeRoot = join(root, WORK_ITEMS_DIR, WORK_ITEMS_ACTIVE_DIR);
  if (!existsSync(activeRoot)) {
    return { items: [], diagnostics: [] };
  }
  const entries = readdirSync(activeRoot, { withFileTypes: true }).toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const items: LoadedWorkItem[] = [];
  const diagnostics: Diagnostic[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const res = loadWorkItem(root, format, entry.name, registeredProjects);
    if (res.ok) {
      items.push(res.item);
    } else {
      diagnostics.push(...res.diagnostics);
    }
  }

  return { items, diagnostics };
}

/**
 * Validate all active work items (metadata, registered project references,
 * forbidden runtime artifacts, max 1 durable artifact, and TS adapter parity).
 */
export function validateAllWorkItems(loaded: LoadedWorkspace): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (loaded.format === "ts") {
    const adapterPath = join(loaded.root, WORK_ITEMS_DIR, "dsl.ts");
    if (existsSync(adapterPath)) {
      const expectedContracts = existsSync(join(loaded.root, "schema", "vasco-dsl", "contracts.ts"))
        ? "../schema/vasco-dsl/contracts.ts"
        : existsSync(join(loaded.root, "vasco-dsl", "contracts.ts"))
          ? "../vasco-dsl/contracts.ts"
          : existsSync(join(loaded.root, "schema", "lattice-dsl", "contracts.ts"))
            ? "../schema/lattice-dsl/contracts.ts"
            : existsSync(join(loaded.root, "lattice-dsl", "contracts.ts"))
              ? "../lattice-dsl/contracts.ts"
              : existsSync(join(loaded.root, "schema", "lasso-dsl", "contracts.ts"))
                ? "../schema/lasso-dsl/contracts.ts"
                : existsSync(join(loaded.root, "lasso-dsl", "contracts.ts"))
                  ? "../lasso-dsl/contracts.ts"
                  : "../vasco-dsl/contracts.ts";
      diagnostics.push(
        ...validateWorkItemAdapter(
          readFileSync(adapterPath, "utf8"),
          `${WORK_ITEMS_DIR}/dsl.ts`,
          expectedContracts,
        ),
      );
    }
  }

  const { items, diagnostics: loadErrs } = listActiveWorkItems(
    loaded.root,
    loaded.format,
    loaded.projectNames,
  );
  diagnostics.push(...loadErrs);

  const metaName = loaded.format === "ts" ? TS_WORK_ITEM_FILE : LEGACY_WORK_ITEM_FILE;
  for (const item of items) {
    const dir = activeWorkItemDir(loaded.root, item.id);
    const relDir = `${WORK_ITEMS_DIR}/${WORK_ITEMS_ACTIVE_DIR}/${item.id}`;
    let artifactCount = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const lower = entry.name.toLowerCase();
      if (lower === metaName) continue;
      if (entry.name.startsWith(".")) continue;
      artifactCount++;
      if (FORBIDDEN_RUNTIME_ARTIFACTS.has(lower)) {
        diagnostics.push(
          createDiagnostic({
            code: "FORBIDDEN_RUNTIME_ARTIFACT",
            file: `${relDir}/${entry.name}`,
            message: `Runtime task artifact \`${entry.name}\` is forbidden inside \`work-items/\` (CR-1 / CR-5).`,
            fix: `Remove ${relDir}/${entry.name}; live plans/progress belong to the active agent runtime or Matrix.`,
          }),
        );
      }
    }
    if (artifactCount > 1) {
      diagnostics.push(
        createDiagnostic({
          code: "TOO_MANY_WORK_ITEM_ARTIFACTS",
          file: relDir,
          message: `Work item \`${item.id}\` has ${artifactCount} durable artifacts; at most 1 durable artifact alongside \`${metaName}\` is allowed.`,
          fix: `Consolidate durable notes into a single recipe artifact inside ${relDir}.`,
        }),
      );
    }
  }

  return diagnostics;
}

/** Create a new active work item in either TS (`item.ts`) or legacy (`item.yaml`) format. */
export function createWorkItem(
  loaded: LoadedWorkspace,
  input: {
    readonly id: string;
    readonly title: string;
    readonly projects?: readonly string[];
    readonly recipe?: WorkItemRecipe;
    readonly blockedReason?: string;
    readonly created?: string;
  },
):
  | { readonly ok: true; readonly dir: string }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
  const item: LoadedWorkItem = {
    version: loaded.format === "ts" ? 3 : 2,
    id: input.id,
    title: input.title,
    ...(input.projects !== undefined && input.projects.length > 0
      ? { projects: input.projects }
      : {}),
    ...(input.recipe !== undefined ? { recipe: input.recipe } : {}),
    ...(input.blockedReason !== undefined && input.blockedReason.length > 0
      ? { blockedReason: input.blockedReason }
      : {}),
    created: input.created ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };

  const filename = loaded.format === "ts" ? TS_WORK_ITEM_FILE : LEGACY_WORK_ITEM_FILE;
  const relFile = `${WORK_ITEMS_DIR}/${WORK_ITEMS_ACTIVE_DIR}/${item.id}/${filename}`;
  const rawObj: Record<string, JsonValue> = {
    version: item.version,
    id: item.id,
    title: item.title,
    created: item.created,
    ...(item.projects !== undefined ? { projects: [...item.projects] } : {}),
    ...(item.recipe !== undefined ? { recipe: item.recipe } : {}),
    ...(item.blockedReason !== undefined ? { blockedReason: item.blockedReason } : {}),
  };
  const errs = validateWorkItem(rawObj, relFile, item.id, loaded.projectNames);
  if (errs.length > 0) {
    return { ok: false, diagnostics: errs };
  }

  const dir = activeWorkItemDir(loaded.root, item.id);
  if (existsSync(dir)) {
    return {
      ok: false,
      diagnostics: [
        createDiagnostic({
          code: "WORK_ITEM_EXISTS",
          file: relFile,
          message: `Work item \`${item.id}\` already exists.`,
          fix: `Choose a unique work-item ID or inspect ${dir}.`,
        }),
      ],
    };
  }

  mkdirSync(dir, { recursive: true, mode: 0o750 });
  try {
    if (loaded.format === "ts") {
      const adapterPath = join(loaded.root, WORK_ITEMS_DIR, "dsl.ts");
      const helperImport = existsSync(adapterPath)
        ? "../../dsl.ts"
        : existsSync(join(loaded.root, "schema", "vasco-dsl", "contracts.ts"))
          ? "../../../schema/vasco-dsl/contracts.ts"
          : existsSync(join(loaded.root, "vasco-dsl", "contracts.ts"))
            ? "../../../vasco-dsl/contracts.ts"
            : existsSync(join(loaded.root, "schema", "lattice-dsl", "contracts.ts"))
              ? "../../../schema/lattice-dsl/contracts.ts"
              : existsSync(join(loaded.root, "lattice-dsl", "contracts.ts"))
                ? "../../../lattice-dsl/contracts.ts"
                : existsSync(join(loaded.root, "schema", "lasso-dsl", "contracts.ts"))
                  ? "../../../schema/lasso-dsl/contracts.ts"
                  : existsSync(join(loaded.root, "lasso-dsl", "contracts.ts"))
                    ? "../../../lasso-dsl/contracts.ts"
                    : "../../../vasco-dsl/contracts.ts";
      writeFileSync(join(dir, TS_WORK_ITEM_FILE), renderWorkItemTs(item, helperImport), {
        encoding: "utf8",
        mode: 0o644,
      });
    } else {
      writeFileSync(join(dir, LEGACY_WORK_ITEM_FILE), renderLegacyWorkItemYaml(item), {
        encoding: "utf8",
        mode: 0o600,
      });
    }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  return { ok: true, dir };
}

/** Permanently remove an active work item directory without touching Git. */
export function removeWorkItem(root: string, format: WorkspaceFormat, id: string): string {
  const check = loadWorkItem(root, format, id);
  if (!check.ok) {
    throw new Error(check.diagnostics[0]?.message ?? `work item ${id} not found`);
  }
  const dir = activeWorkItemDir(root, id);
  rmSync(dir, { recursive: true, force: false });
  return dir;
}

/** Format a work item as JSON matching Go `workitems.Item` snake_case wire shape. */
export function workItemToWireJson(item: LoadedWorkItem): Record<string, JsonValue> {
  return {
    version: item.version,
    id: item.id,
    title: item.title,
    ...(item.projects !== undefined ? { projects: [...item.projects] } : {}),
    ...(item.recipe !== undefined ? { recipe: item.recipe } : {}),
    ...(item.blockedReason !== undefined ? { blocked_reason: item.blockedReason } : {}),
    created: item.created,
  };
}

/** Re-export WorkItem type for callers. */
export type { WorkItem };
