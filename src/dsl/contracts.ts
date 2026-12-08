// Core workspace contracts owned by Lattice (`lattice.config.ts`, `project-defs/`,
// and `work-items/`). Every interface and field carries structured JSDoc so
// AI agents can author valid manifests in one shot.

import { createDiagnostic, didYouMean, type Diagnostic } from "./diagnostics.ts";
import {
  assertPlainJson,
  deepFreeze,
  defineEnum,
  isNonEmptyString,
  isPlainObject,
  isProjectName,
  validateClosedObject,
  type JsonValue,
} from "./schema.ts";

/** Supported agent runtime identifiers declared in `lattice.config.ts`. */
export const WORKSPACE_RUNTIMES = defineEnum(["antigravity", "claude", "codex", "grok"] as const);

/** Agent runtime identifier recognized by Lattice workspaces. */
export type WorkspaceRuntime = (typeof WORKSPACE_RUNTIMES.values)[number];

/** Project kind discriminator for `project-defs/<name>/project.ts`. */
export const PROJECT_KINDS = defineEnum(["external", "subdir"] as const);

/** Project kind discriminator (`"external"` Git clone or `"subdir"` in-repo path). */
export type ProjectKind = (typeof PROJECT_KINDS.values)[number];

/** Durable work-item recipe categories. */
export const WORK_ITEM_RECIPES = defineEnum([
  "bug",
  "design",
  "feature",
  "migration",
  "ops",
  "spike",
] as const);

/** Durable work-item recipe category. */
export type WorkItemRecipe = (typeof WORK_ITEM_RECIPES.values)[number];

/**
 * Root workspace identity contract (`lattice.config.ts`).
 * - Constraint: `name` must never collide with any registered `project-defs/<id>`.
 * - Never store secrets, machine IPs, or live task state here.
 */
export interface WorkspaceConfig {
  /**
   * Schema version of `lattice.config.ts`.
   * - Constraint: must be `1`.
   */
  readonly version: 1;
  /**
   * Canonical workspace repository identifier (e.g. `"columbus"`, `"suger"`).
   * - Format: lowercase kebab-case (`/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/`).
   * - Prohibition: must not match any registered project ID under `project-defs/`.
   */
  readonly name: string;
  /**
   * Active agent runtimes supported by this workspace.
   * - Allowed values: `"antigravity"`, `"claude"`, `"codex"`, `"grok"`.
   */
  readonly runtimes: readonly WorkspaceRuntime[];
}

/**
 * External Git repository registered under `project-defs/<name>/project.ts`.
 * Cloned into `projects/<name>/` by `lattice setup`. Never declares GC deletion
 * authority—ignored-content GC policy lives strictly in host configuration.
 */
export interface ExternalProject {
  /**
   * Discriminator indicating an independent Git clone under `projects/<name>/`.
   */
  readonly kind: "external";
  /**
   * Upstream Git clone URL (`git@...` or `https://...`).
   * - Prohibition: never embed credentials or tokens in the URL.
   */
  readonly repo: string;
  /**
   * Upstream default branch name (e.g. `"main"`, `"master"`).
   * - Format: non-empty branch name without `refs/heads/` prefix.
   */
  readonly defaultBranch: string;
}

/**
 * Subdirectory project committed directly inside the workspace under
 * `projects/<name>/` (no separate Git repository).
 */
export interface SubdirProject {
  /**
   * Discriminator indicating a workspace-owned directory under `projects/<name>/`.
   */
  readonly kind: "subdir";
  readonly repo?: never;
  readonly defaultBranch?: never;
}

/**
 * Union of all valid project definitions under `project-defs/<name>/project.ts`.
 */
export type Project = ExternalProject | SubdirProject;

/**
 * Minimal durable coordination record under `work-items/active/<id>/item.ts`.
 * Exists ONLY for cross-session/cross-repo blockers, migrations, or formal
 * decisions that must outlive an agent session in Git.
 * - Prohibition: never mirror live task status, plans, or progress here.
 */
export interface WorkItem<ProjectId extends string = string> {
  /**
   * Metadata schema version (`2` for legacy YAML or `3` for TS `item.ts`).
   */
  readonly version: 2 | 3;
  /**
   * Work-item identifier matching its parent directory `work-items/active/<id>/`.
   * - Format: lowercase kebab-case (`/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/`).
   */
  readonly id: string;
  /**
   * Concise human-readable title summarizing the durable handoff or decision.
   * - Format: non-empty single-line string.
   */
  readonly title: string;
  /**
   * Registered project IDs affected by this work item.
   * - Constraint: every ID must exist in `project-defs/`.
   */
  readonly projects?: readonly ProjectId[];
  /**
   * Durable artifact recipe category (`"bug"`, `"design"`, `"feature"`, `"migration"`, `"ops"`, `"spike"`).
   */
  readonly recipe?: WorkItemRecipe;
  /**
   * Optional concrete external blocker preventing completion.
   */
  readonly blockedReason?: string;
  /**
   * Creation timestamp in RFC 3339 UTC format (e.g. `"2026-12-02T03:00:00Z"`).
   */
  readonly created: string;
}

/**
 * Declare the root workspace identity in `lattice.config.ts`.
 *
 * @example
 * ```ts
 * import { defineWorkspace } from "./schema/lattice-dsl/contracts.ts";
 *
 * export default defineWorkspace({
 *     version: 1,
 *     name: "columbus",
 *     runtimes: ["antigravity", "claude", "codex", "grok"],
 * });
 * ```
 */
export function defineWorkspace(config: WorkspaceConfig): WorkspaceConfig {
  return deepFreeze(config);
}

/**
 * Declare a registered project manifest in `project-defs/<name>/project.ts`.
 * Run `lattice project sync-index` (or `lattice project add`) to update `project-defs/index.ts`.
 *
 * @example
 * ```ts
 * import { defineProject } from "../../schema/lattice-dsl/contracts.ts";
 *
 * export const project = defineProject({
 *     kind: "external",
 *     repo: "git@github.com:dravengarden/lattice.git",
 *     defaultBranch: "main",
 * });
 * ```
 */
export function defineProject(project: Project): Project {
  return deepFreeze(project);
}

/**
 * Declare a durable active work item in `work-items/active/<id>/item.ts`
 * (typically invoked via the workspace's typed `work-items/dsl.ts` adapter).
 *
 * @example
 * ```ts
 * import { defineWorkItem } from "../../schema/lattice-dsl/contracts.ts";
 *
 * export const item = defineWorkItem({
 *     version: 3,
 *     id: "lattice-ts-rewrite",
 *     title: "Rewrite Lattice in TypeScript on Bun 1.4.5",
 *     projects: ["lattice"],
 *     recipe: "design",
 *     created: "2026-12-02T03:00:00Z",
 * });
 * ```
 */
export function defineWorkItem<ProjectId extends string = string>(
  item: WorkItem<ProjectId>,
): WorkItem<ProjectId> {
  return deepFreeze(item);
}

const WORKSPACE_KEYS = ["version", "name", "runtimes"] as const;
const EXTERNAL_PROJECT_KEYS = ["kind", "repo", "defaultBranch"] as const;
const SUBDIR_PROJECT_KEYS = ["kind"] as const;
const WORK_ITEM_KEYS = [
  "version",
  "id",
  "title",
  "projects",
  "recipe",
  "blockedReason",
  "created",
] as const;

const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const GIT_REPO_ALLOWED = /^(?:git@[^/\s:@]+:[^\s]+|https:\/\/[^/\s@]+\/[^\s]+|ssh:\/\/[^\s]+)$/;
const LOCAL_TEST_PATH_REPO = /^(?:\/|\.\.?\/)[^\s]+$/;

/** Validate a parsed `WorkspaceConfig` value, returning all diagnostics. */
export function validateWorkspaceConfig(
  value: JsonValue,
  file: string,
  registeredProjects?: readonly string[],
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [...assertPlainJson(value, file)];
  diagnostics.push(...validateClosedObject(value, WORKSPACE_KEYS, file));
  if (!isPlainObject(value)) {
    return diagnostics;
  }

  if (value.version !== 1) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_VERSION",
        file,
        field: "version",
        message: "Workspace config version must be 1.",
        got: String(value.version),
        expected: "1",
        fix: "Set `version: 1` in `lattice.config.ts`.",
      }),
    );
  }

  if (!isProjectName(value.name)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_WORKSPACE_NAME",
        file,
        field: "name",
        message: "Workspace name must be a valid lowercase kebab-case identifier.",
        got: typeof value.name === "string" ? value.name : typeof value.name,
        expected: "/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/",
        fix: 'Set `name` to a lowercase kebab-case identifier (e.g. `"columbus"`).',
      }),
    );
  } else if (registeredProjects !== undefined && registeredProjects.includes(value.name)) {
    diagnostics.push(
      createDiagnostic({
        code: "WORKSPACE_NAME_COLLISION",
        file,
        field: "name",
        message: "Workspace name collides with a registered project under `project-defs/`.",
        got: value.name,
        fix: `Choose a workspace \`name\` distinct from registered project \`${value.name}\`.`,
      }),
    );
  }

  if (!Array.isArray(value.runtimes)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_RUNTIMES",
        file,
        field: "runtimes",
        message: "`runtimes` must be an array of supported runtime identifiers.",
        expected: `array of ${WORKSPACE_RUNTIMES.expected}`,
        fix: `Set \`runtimes\` to an array containing values from [${WORKSPACE_RUNTIMES.values.join(", ")}].`,
      }),
    );
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < value.runtimes.length; i++) {
      const rt = value.runtimes[i];
      if (!WORKSPACE_RUNTIMES.is(rt)) {
        const suggestion =
          typeof rt === "string" ? didYouMean(rt, WORKSPACE_RUNTIMES.values) : undefined;
        diagnostics.push(
          createDiagnostic({
            code: "INVALID_ENUM",
            file,
            field: `runtimes[${i}]`,
            message: "Unknown workspace runtime identifier.",
            got: typeof rt === "string" ? rt : typeof rt,
            expected: WORKSPACE_RUNTIMES.expected,
            ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
            fix:
              suggestion !== undefined
                ? `Did you mean ${JSON.stringify(suggestion)}? Replace this runtime value.`
                : `Use one of: ${WORKSPACE_RUNTIMES.values.join(", ")}.`,
          }),
        );
      } else if (seen.has(rt)) {
        diagnostics.push(
          createDiagnostic({
            code: "DUPLICATE_VALUE",
            file,
            field: `runtimes[${i}]`,
            message: "Duplicate runtime entry in `runtimes`.",
            got: rt,
            fix: `Remove the duplicate ${JSON.stringify(rt)} entry.`,
          }),
        );
      } else {
        seen.add(rt);
      }
    }
  }

  return diagnostics;
}

/** Validate a parsed `Project` definition, returning all diagnostics. */
export function validateProject(
  value: JsonValue,
  file: string,
  options?: { readonly allowLocalRepoPaths?: boolean },
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [...assertPlainJson(value, file)];
  if (!isPlainObject(value)) {
    diagnostics.push(
      createDiagnostic({
        code: "EXPECTED_OBJECT",
        file,
        message: "Project manifest must be a plain object.",
        fix: "Wrap fields in `defineProject({ kind: ..., ... })`.",
      }),
    );
    return diagnostics;
  }

  const kind = value.kind;
  if (!PROJECT_KINDS.is(kind)) {
    const suggestion =
      typeof kind === "string" ? didYouMean(kind, PROJECT_KINDS.values) : undefined;
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_ENUM",
        file,
        field: "kind",
        message: "Invalid project kind.",
        got: typeof kind === "string" ? kind : typeof kind,
        expected: PROJECT_KINDS.expected,
        ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
        fix:
          suggestion !== undefined
            ? `Did you mean ${JSON.stringify(suggestion)}? Update \`kind\`.`
            : `Set \`kind\` to "external" or "subdir".`,
      }),
    );
    return diagnostics;
  }

  if (kind === "external") {
    diagnostics.push(...validateClosedObject(value, EXTERNAL_PROJECT_KEYS, file));
    const repo = value.repo;
    const allowLocal = options?.allowLocalRepoPaths === true;
    const validRepo =
      typeof repo === "string" &&
      (GIT_REPO_ALLOWED.test(repo) || (allowLocal && LOCAL_TEST_PATH_REPO.test(repo)));
    if (!isNonEmptyString(repo) || !validRepo) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_REPO_URL",
          file,
          field: "repo",
          message: "External projects must declare a credential-free Git repository URL.",
          got: typeof repo === "string" ? repo : typeof repo,
          expected: "`git@host:org/repo.git`, `https://host/org/repo.git`, or `ssh://...`",
          fix: "Set `repo` to a valid SSH or HTTPS Git URL without embedded credentials.",
        }),
      );
    }
    const branch = value.defaultBranch;
    if (
      !isNonEmptyString(branch) ||
      branch.startsWith("refs/") ||
      branch.startsWith("-") ||
      /\s/.test(branch)
    ) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_DEFAULT_BRANCH",
          file,
          field: "defaultBranch",
          message: "External projects must declare a clean branch name in `defaultBranch`.",
          got: typeof branch === "string" ? branch : typeof branch,
          expected: 'branch name without whitespace or `refs/` prefix (e.g. `"main"`)',
          fix: 'Set `defaultBranch` to the upstream branch name (e.g. `"main"`).',
        }),
      );
    }
  } else {
    diagnostics.push(...validateClosedObject(value, SUBDIR_PROJECT_KEYS, file));
  }

  return diagnostics;
}

/** Validate a parsed `WorkItem` record, returning all diagnostics. */
export function validateWorkItem(
  value: JsonValue,
  file: string,
  expectedId: string,
  registeredProjects?: readonly string[],
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [...assertPlainJson(value, file)];
  diagnostics.push(...validateClosedObject(value, WORK_ITEM_KEYS, file));
  if (!isPlainObject(value)) {
    return diagnostics;
  }

  if (value.version !== 2 && value.version !== 3) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_VERSION",
        file,
        field: "version",
        message: "Work-item metadata version must be 2 (YAML) or 3 (TS).",
        got: String(value.version),
        expected: "2 | 3",
        fix: "Set `version: 3` for TS work items (or `2` for legacy YAML).",
      }),
    );
  }

  if (!isProjectName(value.id)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_WORK_ITEM_ID",
        file,
        field: "id",
        message: "Work-item `id` must be lowercase kebab-case.",
        got: typeof value.id === "string" ? value.id : typeof value.id,
        expected: "/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/",
        fix: `Set \`id\` to ${JSON.stringify(expectedId)}.`,
      }),
    );
  } else if (value.id !== expectedId) {
    diagnostics.push(
      createDiagnostic({
        code: "WORK_ITEM_ID_MISMATCH",
        file,
        field: "id",
        message: "Work-item `id` does not match its directory name.",
        got: value.id,
        expected: expectedId,
        fix: `Update \`id\` to ${JSON.stringify(expectedId)} or rename the directory.`,
      }),
    );
  }

  if (
    !isNonEmptyString(value.title) ||
    value.title.trim().length === 0 ||
    value.title.includes("\n")
  ) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_TITLE",
        file,
        field: "title",
        message: "Work-item `title` must be a non-empty single-line string.",
        fix: "Provide a concise single-line title.",
      }),
    );
  }

  if (value.projects !== undefined) {
    if (!Array.isArray(value.projects)) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_PROJECTS",
          file,
          field: "projects",
          message: "`projects` must be an array of registered project IDs.",
          fix: 'Use a string array such as `projects: ["lattice"]`.',
        }),
      );
    } else {
      const seen = new Set<string>();
      for (let i = 0; i < value.projects.length; i++) {
        const proj = value.projects[i];
        if (!isProjectName(proj)) {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_PROJECT_REF",
              file,
              field: `projects[${i}]`,
              message: "Project reference is not a valid project identifier.",
              got: typeof proj === "string" ? proj : typeof proj,
              fix: "Use a registered project ID from `project-defs/`.",
            }),
          );
          continue;
        }
        if (seen.has(proj)) {
          diagnostics.push(
            createDiagnostic({
              code: "DUPLICATE_PROJECT_REF",
              file,
              field: `projects[${i}]`,
              message: "Duplicate project reference in `projects`.",
              got: proj,
              fix: `Remove the duplicate ${JSON.stringify(proj)} entry.`,
            }),
          );
          continue;
        }
        seen.add(proj);
        if (registeredProjects !== undefined && !registeredProjects.includes(proj)) {
          const suggestion = didYouMean(proj, registeredProjects);
          diagnostics.push(
            createDiagnostic({
              code: "UNKNOWN_PROJECT_REF",
              file,
              field: `projects[${i}]`,
              message: "Referenced project is not registered under `project-defs/`.",
              got: proj,
              expected: `registered project ID in project-defs/`,
              ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
              fix:
                suggestion !== undefined
                  ? `Did you mean ${JSON.stringify(suggestion)}? Update the project reference or register it via \`lattice project add\`.`
                  : `Replace ${JSON.stringify(proj)} with a registered project ID or register it via \`lattice project add\`.`,
            }),
          );
        }
      }
    }
  }

  if (value.recipe !== undefined && !WORK_ITEM_RECIPES.is(value.recipe)) {
    const suggestion =
      typeof value.recipe === "string"
        ? didYouMean(value.recipe, WORK_ITEM_RECIPES.values)
        : undefined;
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_ENUM",
        file,
        field: "recipe",
        message: "Unknown work-item recipe.",
        got: typeof value.recipe === "string" ? value.recipe : typeof value.recipe,
        expected: WORK_ITEM_RECIPES.expected,
        ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
        fix:
          suggestion !== undefined
            ? `Did you mean ${JSON.stringify(suggestion)}? Update \`recipe\`.`
            : `Set \`recipe\` to one of: ${WORK_ITEM_RECIPES.values.join(", ")}.`,
      }),
    );
  }

  if (value.blockedReason !== undefined && !isNonEmptyString(value.blockedReason)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_BLOCKED_REASON",
        file,
        field: "blockedReason",
        message: "`blockedReason` must be a non-empty string when present.",
        fix: "Provide a concrete blocker reason or omit `blockedReason`.",
      }),
    );
  }

  if (typeof value.created !== "string" || !RFC3339_PATTERN.test(value.created)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_TIMESTAMP",
        file,
        field: "created",
        message: "`created` must be an RFC 3339 timestamp.",
        got: typeof value.created === "string" ? value.created : typeof value.created,
        expected: "RFC 3339 UTC timestamp (e.g. `2026-12-02T03:00:00Z`)",
        fix: "Set `created` to an RFC 3339 UTC timestamp string.",
      }),
    );
  }

  return diagnostics;
}
