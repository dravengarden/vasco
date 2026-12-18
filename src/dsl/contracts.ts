// Core workspace contracts owned by Vasco (`vasco.config.ts`, `.vasco/local.json`).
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
  isRelativePosixPath,
  validateClosedObject,
  type JsonValue,
} from "./schema.ts";

/** Supported agent runtime identifiers declared in `vasco.config.ts`. */
export const WORKSPACE_RUNTIMES = defineEnum(["antigravity", "claude", "codex", "grok"] as const);

/** Agent runtime identifier recognized by Vasco workspaces. */
export type WorkspaceRuntime = (typeof WORKSPACE_RUNTIMES.values)[number];

/** Project source discriminator for entries in `vasco.config.ts#projects`. */
export const PROJECT_SOURCES = defineEnum(["clone", "inline"] as const);

/** Project source discriminator (`"clone"` independent Git repository or `"inline"` tracked workspace path). */
export type ProjectSource = (typeof PROJECT_SOURCES.values)[number];

/** Machine-local access mode for a project declared in `.vasco/local.json`. */
export const PROJECT_ACCESS_MODES = defineEnum(["read-write", "read-only"] as const);

/** Machine-local access mode (`"read-write"` default or `"read-only"` inspection only). */
export type ProjectAccessMode = (typeof PROJECT_ACCESS_MODES.values)[number];

/** Default upstream branch assumed when a `"clone"` project omits `defaultBranch`. */
export const DEFAULT_PROJECT_BRANCH = "main";

/** Reserved workspace root governance paths that no project may target or nest under. */
export const RESERVED_WORKSPACE_ROOT_PATHS = [
  ".git",
  ".vasco",
  ".agents",
  ".claude",
  ".codex",
  ".claude-plugin",
  "specs",
  "docs",
  "vasco.config.ts",
  "vasco.ratchets.ts",
  ".gitignore",
  "README.md",
  "AGENTS.md",
  "CLAUDE.md",
] as const;

/** Primitive metadata value permitted in `project.meta`. */
export type ProjectMetaValue = string | number | boolean;

/** Flat closed primitive metadata map on a project entry. */
export type ProjectMeta = Readonly<Record<string, ProjectMetaValue>>;

/**
 * Optional workspace layout configuration in `vasco.config.ts`.
 * Controls the default directory prefix for projects that do not specify an
 * explicit `path`. Defaults to `"."` (native top-level `<id>`).
 */
export interface WorkspaceLayout {
  /**
   * Default repo-relative POSIX prefix for project placement, or `"."` for top-level.
   * - Default: `"."` (native top-level `<id>`).
   * - Prohibition: must not be absolute, contain `..`, backslashes, NUL bytes, or start with `.git` or `.vasco`.
   */
  readonly root?: string;
}

/**
 * Independent Git repository declared inline in `vasco.config.ts#projects`.
 * Cloned into its resolved path by `vasco setup`. Never declares GC deletion
 * authority—ignored-content GC policy lives strictly in invocation flags.
 */
export interface CloneProject {
  /**
   * Discriminator indicating an independent Git clone ignored by the workspace root.
   */
  readonly source: "clone";
  /**
   * Required concise single-line project summary (1–120 characters, no control chars).
   * Forms the zero-drift Workspace Atlas for humans and AI agents.
   */
  readonly description: string;
  /**
   * Upstream Git clone URL (`git@...`, `https://...`, or `ssh://...`).
   * - Prohibition: never embed credentials or tokens in the URL.
   */
  readonly repo: string;
  /**
   * Upstream default branch name (e.g. `"main"`, `"master"`).
   * - Default: `"main"` when omitted.
   * - Format: non-empty branch name without whitespace, `refs/` prefix, or leading hyphen.
   */
  readonly defaultBranch?: string;
  /**
   * Optional explicit repo-relative POSIX path overriding `<layout.root>/<id>`.
   * - Prohibition: must not collide with reserved governance paths or other projects.
   */
  readonly path?: string;
  /**
   * Optional unique classification tags (e.g. `["domain:web", "tier:core"]`) used by local overlays and discovery.
   */
  readonly tags?: readonly string[];
  /**
   * Optional flat primitive metadata (`string | number | boolean`) for downstream tooling.
   */
  readonly meta?: ProjectMeta;
}

/**
 * Workspace-owned project directory committed directly inside the workspace
 * repository (no separate Git repository).
 */
export interface InlineProject {
  /**
   * Discriminator indicating a workspace-tracked directory committed directly in the workspace Git history.
   */
  readonly source: "inline";
  /**
   * Required concise single-line project summary (1–120 characters, no control chars).
   * Forms the zero-drift Workspace Atlas for humans and AI agents.
   */
  readonly description: string;
  /**
   * Optional explicit repo-relative POSIX path overriding `<layout.root>/<id>`.
   * - Prohibition: must not collide with reserved governance paths or other projects.
   */
  readonly path?: string;
  /**
   * Optional unique classification tags (e.g. `["domain:infra"]`) used by local overlays and discovery.
   */
  readonly tags?: readonly string[];
  /**
   * Optional flat primitive metadata (`string | number | boolean`) for downstream tooling.
   */
  readonly meta?: ProjectMeta;
  readonly repo?: never;
  readonly defaultBranch?: never;
}

/**
 * Union of all valid project definitions declared in `vasco.config.ts#projects`.
 */
export type Project = CloneProject | InlineProject;

/**
 * Root workspace contract (`vasco.config.ts`).
 * Single authoritative declarative registry for workspace identity, layout,
 * and registered projects.
 * - Constraint: `name` must never collide with any registered key in `projects`.
 * - Prohibition: never store secrets, machine IPs, host-local paths, or live task state here.
 */
export interface WorkspaceConfig<
  P extends Readonly<Record<string, Project>> = Readonly<Record<string, Project>>,
> {
  /**
   * Schema version of `vasco.config.ts`.
   * - Constraint: must be `1` (single current contract).
   */
  readonly version: 1;
  /**
   * Canonical workspace repository identifier (e.g. `"example-workspace"`).
   * - Format: lowercase kebab-case (`/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/`).
   * - Prohibition: must not match any registered project ID in `projects`.
   */
  readonly name: string;
  /**
   * Active agent runtimes supported by this workspace.
   * - Allowed values: `"antigravity"`, `"claude"`, `"codex"`, `"grok"`.
   */
  readonly runtimes: readonly WorkspaceRuntime[];
  /**
   * Optional default placement configuration (`{ root?: string }`, default `"."`).
   */
  readonly layout?: WorkspaceLayout;
  /**
   * Authoritative declarative map of all registered projects keyed by project ID.
   */
  readonly projects: P;
}

/**
 * Machine-local per-project override entry inside `.vasco/local.json#projects`.
 */
export interface LocalProjectOverride {
  /**
   * Explicit local selection override (`true` selects even if excluded by tag; `false` deselects).
   */
  readonly selected?: boolean;
  /**
   * Optional local checkout path override (absolute or workspace-relative) for `"clone"` projects only.
   */
  readonly path?: string;
  /**
   * Optional local access policy (`"read-write"` default or `"read-only"` inspection only).
   */
  readonly access?: ProjectAccessMode;
}

/**
 * Untracked machine-local workspace overlay (`.vasco/local.json`).
 * Controls local project selection, out-of-tree placement, and access mode
 * without mutating the declarative registry in `vasco.config.ts`.
 */
export interface WorkspaceLocalOverlay {
  /**
   * Schema version of `.vasco/local.json`.
   * - Constraint: must be `1`.
   */
  readonly version: 1;
  /**
   * Optional single-line label naming the owner/generator of this file (e.g. `"nix"` or `"manual"`).
   */
  readonly managedBy?: string;
  /**
   * Optional selector list (project IDs or `tag:<tag>`) restricting locally selected projects.
   */
  readonly include?: readonly string[];
  /**
   * Optional selector list (project IDs or `tag:<tag>`) deselecting matching projects; always overrides `include`.
   */
  readonly exclude?: readonly string[];
  /**
   * Optional per-project local overrides keyed strictly by registered project IDs.
   */
  readonly projects?: Readonly<Record<string, LocalProjectOverride>>;
}

/**
 * Declare the root workspace identity, layout, and inline project registry in `vasco.config.ts`.
 * Preserves exact literal project keys so consumers can derive `keyof typeof config.projects`.
 *
 * @example
 * ```ts
 * import { defineWorkspace } from "./.vasco/dsl/index.ts";
 *
 * export default defineWorkspace({
 *   version: 1,
 *   name: "example-workspace",
 *   runtimes: ["antigravity", "claude", "codex", "grok"],
 *   projects: {
 *     app: {
 *       source: "clone",
 *       repo: "git@github.com:org/app.git",
 *       description: "Primary web application.",
 *     },
 *     infra: {
 *       source: "inline",
 *       description: "Workspace-owned infrastructure definitions.",
 *     },
 *   },
 * });
 * ```
 */
export function defineWorkspace<const P extends Readonly<Record<string, Project>>>(
  config: WorkspaceConfig<P>,
): WorkspaceConfig<P> {
  return deepFreeze(config);
}

const WORKSPACE_KEYS = ["version", "name", "runtimes", "layout", "projects"] as const;
const LAYOUT_KEYS = ["root"] as const;
const CLONE_PROJECT_KEYS = [
  "source",
  "description",
  "repo",
  "defaultBranch",
  "path",
  "tags",
  "meta",
] as const;
const INLINE_PROJECT_KEYS = ["source", "description", "path", "tags", "meta"] as const;
const LOCAL_OVERLAY_KEYS = ["version", "managedBy", "include", "exclude", "projects"] as const;
const LOCAL_PROJECT_OVERRIDE_KEYS = ["selected", "path", "access"] as const;

const GIT_REPO_ALLOWED = /^(?:git@[^/\s:@]+:[^\s]+|https:\/\/[^/\s@]+\/[^\s]+|ssh:\/\/[^\s]+)$/;
const LOCAL_TEST_PATH_REPO = /^(?:\/|\.\.?\/)[^\s]+$/;
const TAG_PATTERN = /^[a-z0-9](?:[a-z0-9._:-]{0,62}[a-z0-9])?$/;
const META_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9._-]{0,63}$/;
const MAX_DESCRIPTION_LEN = 120;
const RESERVED_ROOT_LOWER = new Set(RESERVED_WORKSPACE_ROOT_PATHS.map((p) => p.toLowerCase()));

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isSingleLineCleanString(value: JsonValue | undefined, maxLen?: number): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed !== value) return false;
  if (hasControlChar(value)) return false;
  if (maxLen !== undefined && value.length > maxLen) return false;
  return true;
}

/** Check whether a canonical repo-relative path targets or nests under a reserved governance entry. */
export function isReservedWorkspacePath(canonicalPath: string): boolean {
  const firstSegment = (canonicalPath.split("/", 1)[0] ?? "").toLowerCase();
  return RESERVED_ROOT_LOWER.has(firstSegment);
}

/** Resolve the canonical repo-relative POSIX path for a project from `path` or `<layout.root>/<id>`. */
export function resolveCanonicalProjectPath(
  projectId: string,
  project: { readonly path?: string },
  layout?: WorkspaceLayout,
): string {
  if (project.path !== undefined && project.path.length > 0) {
    return project.path;
  }
  const layoutRoot = layout?.root;
  if (layoutRoot === undefined || layoutRoot === ".") {
    return projectId;
  }
  return `${layoutRoot}/${projectId}`;
}

/** Validate a single parsed `Project` entry, returning all diagnostics. */
export function validateProject(
  value: JsonValue,
  file: string,
  options?: { readonly allowLocalRepoPaths?: boolean; readonly fieldPrefix?: string },
): readonly Diagnostic[] {
  const prefix = options?.fieldPrefix;
  const fieldOf = (name: string): string => (prefix !== undefined ? `${prefix}.${name}` : name);

  const diagnostics: Diagnostic[] = [...assertPlainJson(value, file, prefix)];
  if (!isPlainObject(value)) {
    diagnostics.push(
      createDiagnostic({
        code: "EXPECTED_OBJECT",
        file,
        ...(prefix !== undefined ? { field: prefix } : {}),
        message: "Project definition must be a plain object.",
        fix: 'Provide `{ source: "clone" | "inline", description: "...", ... }`.',
      }),
    );
    return diagnostics;
  }

  const source = value.source;
  if (!PROJECT_SOURCES.is(source)) {
    const suggestion =
      typeof source === "string" ? didYouMean(source, PROJECT_SOURCES.values) : undefined;
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_ENUM",
        file,
        field: fieldOf("source"),
        message: "Invalid project source.",
        got: typeof source === "string" ? source : typeof source,
        expected: PROJECT_SOURCES.expected,
        ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
        fix:
          suggestion !== undefined
            ? `Did you mean ${JSON.stringify(suggestion)}? Update \`source\`.`
            : 'Set `source` to "clone" or "inline".',
      }),
    );
    return diagnostics;
  }

  if (source === "clone") {
    diagnostics.push(...validateClosedObject(value, CLONE_PROJECT_KEYS, file, prefix));
  } else {
    diagnostics.push(...validateClosedObject(value, INLINE_PROJECT_KEYS, file, prefix));
  }

  // Required single-line description (1-120 chars, trimmed, no control chars)
  const desc = value.description;
  if (!isSingleLineCleanString(desc, MAX_DESCRIPTION_LEN)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_DESCRIPTION",
        file,
        field: fieldOf("description"),
        message: `Project \`description\` must be a trimmed single-line string of 1–${MAX_DESCRIPTION_LEN} characters.`,
        got: typeof desc === "string" ? desc : typeof desc,
        expected: `trimmed single-line string (1..${MAX_DESCRIPTION_LEN} chars)`,
        fix: "Add a concise single-line `description` summarizing this project's purpose.",
      }),
    );
  }

  // Optional path override
  if (value.path !== undefined) {
    if (!isRelativePosixPath(value.path)) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_PROJECT_PATH",
          file,
          field: fieldOf("path"),
          message: "Project `path` must be a clean repo-relative POSIX path.",
          got: typeof value.path === "string" ? value.path : typeof value.path,
          expected:
            "clean repo-relative POSIX path without `.`, `..`, leading/trailing `/`, or `\\`",
          fix: 'Set `path` to a clean repo-relative directory (e.g. `"packages/app"`).',
        }),
      );
    }
  }

  // Optional tags
  if (value.tags !== undefined) {
    if (!Array.isArray(value.tags)) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_TAGS",
          file,
          field: fieldOf("tags"),
          message: "Project `tags` must be an array of unique tag strings.",
          expected: "array of lowercase tag strings",
          fix: 'Set `tags` to an array such as `["domain:web"]`.',
        }),
      );
    } else {
      const seenTags = new Set<string>();
      for (let i = 0; i < value.tags.length; i++) {
        const tag = value.tags[i];
        if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_TAG",
              file,
              field: fieldOf(`tags[${i}]`),
              message:
                "Tag must be a lowercase ASCII identifier (letters, digits, `.`, `_`, `:`, `-`).",
              got: typeof tag === "string" ? tag : typeof tag,
              expected: TAG_PATTERN.source,
              fix: 'Use a clean lowercase tag such as `"domain:web"`.',
            }),
          );
        } else if (seenTags.has(tag)) {
          diagnostics.push(
            createDiagnostic({
              code: "DUPLICATE_VALUE",
              file,
              field: fieldOf(`tags[${i}]`),
              message: "Duplicate tag in project `tags`.",
              got: tag,
              fix: `Remove the duplicate ${JSON.stringify(tag)} tag.`,
            }),
          );
        } else {
          seenTags.add(tag);
        }
      }
    }
  }

  // Optional flat primitive meta
  if (value.meta !== undefined) {
    if (!isPlainObject(value.meta)) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_META",
          file,
          field: fieldOf("meta"),
          message:
            "Project `meta` must be a plain object mapping keys to string, number, or boolean values.",
          expected: "Record<string, string | number | boolean>",
          fix: "Set `meta` to a flat object of primitive values.",
        }),
      );
    } else {
      for (const [k, v] of Object.entries(value.meta)) {
        const metaField = fieldOf(`meta.${k}`);
        if (!META_KEY_PATTERN.test(k)) {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_META_KEY",
              file,
              field: metaField,
              message: "Metadata key must match `/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/`.",
              got: k,
              expected: META_KEY_PATTERN.source,
              fix: "Rename the metadata key to a valid identifier.",
            }),
          );
        }
        const okVal =
          typeof v === "string" ||
          typeof v === "boolean" ||
          (typeof v === "number" && Number.isFinite(v));
        if (!okVal) {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_META_VALUE",
              file,
              field: metaField,
              message:
                "Project `meta` values must be flat primitives (`string | number | boolean`).",
              got: v === null ? "null" : Array.isArray(v) ? "array" : typeof v,
              expected: "string | finite number | boolean",
              fix: "Replace this nested or null value with a primitive string, number, or boolean.",
            }),
          );
        }
      }
    }
  }

  if (source === "clone") {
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
          field: fieldOf("repo"),
          message: "Clone projects must declare a credential-free Git repository URL.",
          got: typeof repo === "string" ? repo : typeof repo,
          expected: "`git@host:org/repo.git`, `https://host/org/repo.git`, or `ssh://...`",
          fix: "Set `repo` to a valid SSH or HTTPS Git URL without embedded credentials.",
        }),
      );
    }
    if (value.defaultBranch !== undefined) {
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
            field: fieldOf("defaultBranch"),
            message: "Clone project `defaultBranch` must be a clean branch name.",
            got: typeof branch === "string" ? branch : typeof branch,
            expected: 'branch name without whitespace or `refs/` prefix (e.g. `"main"`)',
            fix: 'Set `defaultBranch` to the upstream branch name (e.g. `"main"`) or omit it to default to `"main"`.',
          }),
        );
      }
    }
  }

  return diagnostics;
}

/** Validate a parsed `WorkspaceConfig` value, returning all diagnostics. */
export function validateWorkspaceConfig(
  value: JsonValue,
  file: string,
  options?: { readonly allowLocalRepoPaths?: boolean },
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

  const validName = isProjectName(value.name);
  if (!validName) {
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

  // Optional layout
  let layoutRoot: string | undefined;
  if (value.layout !== undefined) {
    diagnostics.push(...validateClosedObject(value.layout, LAYOUT_KEYS, file, "layout"));
    if (isPlainObject(value.layout) && value.layout.root !== undefined) {
      const r = value.layout.root;
      if (r === ".") {
        layoutRoot = ".";
      } else if (isRelativePosixPath(r) && !isReservedWorkspacePath(r)) {
        layoutRoot = r;
      } else {
        diagnostics.push(
          createDiagnostic({
            code: "INVALID_LAYOUT_ROOT",
            file,
            field: "layout.root",
            message:
              '`layout.root` must be `"."` or a clean repo-relative POSIX directory outside reserved governance paths.',
            got: typeof r === "string" ? r : typeof r,
            expected: '"." or clean repo-relative POSIX prefix (e.g. "packages")',
            fix: 'Omit `layout.root` (defaults to `"."`) or set a clean repo-relative prefix.',
          }),
        );
      }
    }
  }

  // Required projects map
  if (!isPlainObject(value.projects)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_PROJECTS",
        file,
        field: "projects",
        message: "`projects` must be a plain object mapping project IDs to project definitions.",
        expected: "Record<string, CloneProject | InlineProject>",
        fix: "Declare `projects: { ... }` inside `defineWorkspace(...)`.",
      }),
    );
    return diagnostics;
  }

  const resolvedPaths: Array<{
    readonly id: string;
    readonly canonical: string;
    readonly lower: string;
  }> = [];

  for (const id of Object.keys(value.projects).toSorted()) {
    const entryField = `projects.${id}`;
    if (!isProjectName(id)) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_PROJECT_NAME",
          file,
          field: entryField,
          message: "Project ID must be a lowercase kebab-case identifier.",
          got: id,
          expected: "/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/",
          fix: "Rename this project key to lowercase kebab-case.",
        }),
      );
      continue;
    }

    if (validName && value.name === id) {
      diagnostics.push(
        createDiagnostic({
          code: "WORKSPACE_NAME_COLLISION",
          file,
          field: "name",
          message: "Workspace name collides with a registered project ID in `projects`.",
          got: id,
          fix: `Choose a workspace \`name\` distinct from registered project \`${id}\`.`,
        }),
      );
    }

    const rawProj = value.projects[id];
    if (rawProj === undefined) continue;
    const projDiags = validateProject(rawProj, file, {
      ...(options?.allowLocalRepoPaths !== undefined
        ? { allowLocalRepoPaths: options.allowLocalRepoPaths }
        : {}),
      fieldPrefix: entryField,
    });
    diagnostics.push(...projDiags);

    if (isPlainObject(rawProj)) {
      const explicitPath =
        typeof rawProj.path === "string" && isRelativePosixPath(rawProj.path)
          ? rawProj.path
          : undefined;
      if (rawProj.path !== undefined && explicitPath === undefined) {
        continue; // already diagnosed above
      }
      const canonical = resolveCanonicalProjectPath(
        id,
        explicitPath !== undefined ? { path: explicitPath } : {},
        layoutRoot !== undefined ? { root: layoutRoot } : undefined,
      );
      if (isReservedWorkspacePath(canonical)) {
        diagnostics.push(
          createDiagnostic({
            code: "RESERVED_PROJECT_PATH",
            file,
            field: explicitPath !== undefined ? `${entryField}.path` : entryField,
            message: `Project canonical path \`${canonical}\` targets a reserved workspace governance path.`,
            got: canonical,
            expected: `path outside [${RESERVED_WORKSPACE_ROOT_PATHS.join(", ")}]`,
            fix: "Rename the project or set an explicit non-reserved `path`.",
          }),
        );
      } else {
        resolvedPaths.push({ id, canonical, lower: canonical.toLowerCase() });
      }
    }
  }

  // Pairwise canonical path disjointness + ASCII case-fold collision detection
  for (let i = 0; i < resolvedPaths.length; i++) {
    const a = resolvedPaths[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < resolvedPaths.length; j++) {
      const b = resolvedPaths[j];
      if (b === undefined) continue;
      if (a.canonical === b.canonical) {
        diagnostics.push(
          createDiagnostic({
            code: "PROJECT_PATH_COLLISION",
            file,
            field: `projects.${b.id}`,
            message: `Projects \`${a.id}\` and \`${b.id}\` resolve to the same canonical path \`${a.canonical}\`.`,
            got: b.canonical,
            fix: `Assign distinct canonical paths to \`${a.id}\` and \`${b.id}\`.`,
          }),
        );
      } else if (a.lower === b.lower) {
        diagnostics.push(
          createDiagnostic({
            code: "PROJECT_PATH_CASE_COLLISION",
            file,
            field: `projects.${b.id}`,
            message: `Projects \`${a.id}\` (\`${a.canonical}\`) and \`${b.id}\` (\`${b.canonical}\`) collide under case-insensitive path folding.`,
            got: b.canonical,
            fix: `Choose paths that remain distinct under ASCII case-folding.`,
          }),
        );
      } else if (b.lower.startsWith(`${a.lower}/`) || a.lower.startsWith(`${b.lower}/`)) {
        diagnostics.push(
          createDiagnostic({
            code: "PROJECT_PATH_NESTED",
            file,
            field: `projects.${b.id}`,
            message: `Project paths \`${a.canonical}\` (\`${a.id}\`) and \`${b.canonical}\` (\`${b.id}\`) overlap by directory nesting.`,
            got: b.canonical,
            fix: "Place registered projects in disjoint directories.",
          }),
        );
      }
    }
  }

  return diagnostics;
}

function validateSelectorList(
  value: JsonValue | undefined,
  file: string,
  field: string,
  knownProjects: Readonly<Record<string, Project>>,
): readonly Diagnostic[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    return [
      createDiagnostic({
        code: "INVALID_SELECTOR_LIST",
        file,
        field,
        message: `\`${field}\` must be an array of project IDs or \`tag:<tag>\` selectors.`,
        expected: 'array of "<project-id>" or "tag:<tag>"',
        fix: `Set \`${field}\` to an array of valid selectors.`,
      }),
    ];
  }
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  const knownIds = Object.keys(knownProjects).toSorted();
  for (let i = 0; i < value.length; i++) {
    const sel = value[i];
    const itemField = `${field}[${i}]`;
    if (typeof sel !== "string" || sel.length === 0) {
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_SELECTOR",
          file,
          field: itemField,
          message: "Overlay selector must be a non-empty project ID or `tag:<tag>` string.",
          got: typeof sel === "string" ? sel : typeof sel,
          expected: '"<project-id>" or "tag:<tag>"',
          fix: "Provide a registered project ID or `tag:<tag>` selector.",
        }),
      );
      continue;
    }
    if (seen.has(sel)) {
      diagnostics.push(
        createDiagnostic({
          code: "DUPLICATE_VALUE",
          file,
          field: itemField,
          message: `Duplicate selector in \`${field}\`.`,
          got: sel,
          fix: `Remove the duplicate ${JSON.stringify(sel)} selector.`,
        }),
      );
      continue;
    }
    seen.add(sel);
    if (sel.startsWith("tag:")) {
      const tag = sel.slice(4);
      if (!TAG_PATTERN.test(tag)) {
        diagnostics.push(
          createDiagnostic({
            code: "INVALID_SELECTOR",
            file,
            field: itemField,
            message: "Malformed `tag:<tag>` selector in local overlay.",
            got: sel,
            expected: `"tag:" + ${TAG_PATTERN.source}`,
            fix: 'Use a valid lowercase tag selector such as `"tag:domain:web"`.',
          }),
        );
      }
    } else if (!Object.prototype.hasOwnProperty.call(knownProjects, sel)) {
      const suggestion = didYouMean(sel, knownIds);
      diagnostics.push(
        createDiagnostic({
          code: "UNKNOWN_PROJECT",
          file,
          field: itemField,
          message: `Selector \`${sel}\` does not match any project declared in \`vasco.config.ts\`.`,
          got: sel,
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix:
            suggestion !== undefined
              ? `Did you mean ${JSON.stringify(suggestion)}? Update or remove this selector.`
              : "Remove the unknown project ID or register it in `vasco.config.ts`.",
        }),
      );
    }
  }
  return diagnostics;
}

/** Validate a parsed `.vasco/local.json` machine-local overlay against declared projects. */
export function validateLocalOverlay(
  value: JsonValue,
  file: string,
  knownProjects: Readonly<Record<string, Project>>,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [...assertPlainJson(value, file)];
  diagnostics.push(...validateClosedObject(value, LOCAL_OVERLAY_KEYS, file));
  if (!isPlainObject(value)) {
    return diagnostics;
  }

  if (value.version !== 1) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_VERSION",
        file,
        field: "version",
        message: "Local overlay version must be 1.",
        got: String(value.version),
        expected: "1",
        fix: "Set `version: 1` in `.vasco/local.json`.",
      }),
    );
  }

  if (value.managedBy !== undefined && !isSingleLineCleanString(value.managedBy, 80)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_MANAGED_BY",
        file,
        field: "managedBy",
        message: "`managedBy` must be a trimmed single-line string (1–80 chars).",
        got: typeof value.managedBy === "string" ? value.managedBy : typeof value.managedBy,
        expected: "trimmed single-line string",
        fix: 'Set `managedBy` to a short identifier such as `"nix"` or `"manual"`.',
      }),
    );
  }

  diagnostics.push(...validateSelectorList(value.include, file, "include", knownProjects));
  diagnostics.push(...validateSelectorList(value.exclude, file, "exclude", knownProjects));

  if (value.projects !== undefined) {
    if (!isPlainObject(value.projects)) {
      diagnostics.push(
        createDiagnostic({
          code: "EXPECTED_OBJECT",
          file,
          field: "projects",
          message:
            "Local overlay `projects` must be a plain object keyed by registered project IDs.",
          expected: "Record<ProjectId, LocalProjectOverride>",
          fix: "Provide a plain object mapping project IDs to local override objects.",
        }),
      );
    } else {
      const knownIds = Object.keys(knownProjects).toSorted();
      for (const id of Object.keys(value.projects).toSorted()) {
        const entryField = `projects.${id}`;
        const declared = knownProjects[id];
        if (declared === undefined) {
          const suggestion = didYouMean(id, knownIds);
          diagnostics.push(
            createDiagnostic({
              code: "UNKNOWN_PROJECT",
              file,
              field: entryField,
              message: `Local overlay references unknown project \`${id}\`.`,
              got: id,
              ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
              fix:
                suggestion !== undefined
                  ? `Did you mean ${JSON.stringify(suggestion)}? Update or remove this entry.`
                  : "Remove the unknown project from `.vasco/local.json` or declare it in `vasco.config.ts`.",
            }),
          );
          continue;
        }
        const entry = value.projects[id];
        diagnostics.push(
          ...validateClosedObject(entry, LOCAL_PROJECT_OVERRIDE_KEYS, file, entryField),
        );
        if (!isPlainObject(entry)) continue;

        if (entry.selected !== undefined && typeof entry.selected !== "boolean") {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_TYPE",
              file,
              field: `${entryField}.selected`,
              message: "`selected` must be a boolean.",
              got: typeof entry.selected,
              expected: "boolean",
              fix: "Set `selected` to `true` or `false`.",
            }),
          );
        }

        if (entry.access !== undefined && !PROJECT_ACCESS_MODES.is(entry.access)) {
          const suggestion =
            typeof entry.access === "string"
              ? didYouMean(entry.access, PROJECT_ACCESS_MODES.values)
              : undefined;
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_ENUM",
              file,
              field: `${entryField}.access`,
              message: "Invalid local project access mode.",
              got: typeof entry.access === "string" ? entry.access : typeof entry.access,
              expected: PROJECT_ACCESS_MODES.expected,
              ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
              fix: 'Set `access` to `"read-write"` or `"read-only"`.',
            }),
          );
        }

        if (entry.path !== undefined) {
          if (declared.source !== "clone") {
            diagnostics.push(
              createDiagnostic({
                code: "INLINE_PATH_OVERRIDE_FORBIDDEN",
                file,
                field: `${entryField}.path`,
                message: `Cannot override local \`path\` for inline project \`${id}\`.`,
                got: typeof entry.path === "string" ? entry.path : typeof entry.path,
                fix: "Remove `path` from `.vasco/local.json` for inline projects (their path is tracked in Git).",
              }),
            );
          } else if (
            typeof entry.path !== "string" ||
            entry.path.length === 0 ||
            entry.path.includes("\0") ||
            entry.path.includes("\\") ||
            hasControlChar(entry.path) ||
            (!entry.path.startsWith("/") && !isRelativePosixPath(entry.path))
          ) {
            diagnostics.push(
              createDiagnostic({
                code: "INVALID_LOCAL_PATH",
                file,
                field: `${entryField}.path`,
                message:
                  "Local overlay `path` must be an absolute or clean repo-relative POSIX path.",
                got: typeof entry.path === "string" ? entry.path : typeof entry.path,
                expected: "absolute POSIX path or clean repo-relative POSIX path",
                fix: "Provide a valid POSIX path without NUL bytes, backslashes, or traversal segments.",
              }),
            );
          }
        }
      }
    }
  }

  return diagnostics;
}
