// Core workspace contracts owned by Vasco (`vasco.config.ts`, `project-defs/`).
// Every interface and field carries structured JSDoc so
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

/** Supported agent runtime identifiers declared in `vasco.config.ts`. */
export const WORKSPACE_RUNTIMES = defineEnum(["antigravity", "claude", "codex", "grok"] as const);

/** Agent runtime identifier recognized by Vasco workspaces. */
export type WorkspaceRuntime = (typeof WORKSPACE_RUNTIMES.values)[number];

/** Project kind discriminator for `project-defs/<name>/project.ts`. */
export const PROJECT_KINDS = defineEnum(["external", "subdir"] as const);

/** Project kind discriminator (`"external"` Git clone or `"subdir"` in-repo path). */
export type ProjectKind = (typeof PROJECT_KINDS.values)[number];

/**
 * Root workspace identity contract (`vasco.config.ts`).
 * - Constraint: `name` must never collide with any registered `project-defs/<id>`.
 * - Never store secrets, machine IPs, or live task state here.
 */
export interface WorkspaceConfig {
  /**
   * Schema version of `vasco.config.ts`.
   * - Constraint: must be `1`.
   */
  readonly version: 1;
  /**
   * Canonical workspace repository identifier (e.g. `"example-workspace"`).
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
 * Cloned into `projects/<name>/` by `vasco setup`. Never declares GC deletion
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
 * Declare the root workspace identity in `vasco.config.ts`.
 *
 * @example
 * ```ts
 * import { defineWorkspace } from "./schema/vasco-dsl/contracts.ts";
 *
 * export default defineWorkspace({
 *     version: 1,
 *     name: "example-workspace",
 *     runtimes: ["antigravity", "claude", "codex", "grok"],
 * });
 * ```
 */
export function defineWorkspace(config: WorkspaceConfig): WorkspaceConfig {
  return deepFreeze(config);
}

/**
 * Declare a registered project manifest in `project-defs/<name>/project.ts`.
 * Run `vasco project sync-index` (or `vasco project add`) to update `project-defs/index.ts`.
 *
 * @example
 * ```ts
 * import { defineProject } from "../../schema/vasco-dsl/contracts.ts";
 *
 * export const project = defineProject({
 *     kind: "external",
 *     repo: "git@github.com:dravengarden/vasco.git",
 *     defaultBranch: "main",
 * });
 * ```
 */
export function defineProject(project: Project): Project {
  return deepFreeze(project);
}

const WORKSPACE_KEYS = ["version", "name", "runtimes"] as const;
const EXTERNAL_PROJECT_KEYS = ["kind", "repo", "defaultBranch"] as const;
const SUBDIR_PROJECT_KEYS = ["kind"] as const;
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
        fix: "Set `version: 1` in `vasco.config.ts`.",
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
        fix: 'Set `name` to a lowercase kebab-case identifier (e.g. `"example-workspace"`).',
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
