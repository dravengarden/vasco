// AI-first workspace context, local overlay evaluation, runtime physical
// uniqueness checks, managed root `.gitignore` reconciliation, and structured
// project path resolution.

import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import {
  createDiagnostic,
  DEFAULT_PROJECT_BRANCH,
  emitArtifacts,
  resolveCanonicalProjectPath,
  type Diagnostic,
  type Project,
  type ProjectAccessMode,
  type ProjectMeta,
  type ProjectSource,
  type WorkspaceConfig,
  type WorkspaceLocalOverlay,
} from "../dsl/index.ts";
import { gitOut, runGit } from "./git.ts";
import {
  loadLocalOverlayFromPath,
  resolveWorkspaceInstanceRoot,
  VASCO_LOCAL_FILE,
  type LoadedWorkspace,
} from "./root.ts";

export const MANAGED_GITIGNORE_START = "# vasco:managed-clones:start";
export const MANAGED_GITIGNORE_END = "# vasco:managed-clones:end";

export type ProjectCheckoutState = "present" | "not_cloned" | "not_selected" | "broken";
export type ProjectLocation = "worktree" | "instance" | "external" | null;
export type ProjectEditPolicy = "allowed" | "worktree-required" | "read-only";

export interface EvaluatedProjectSelection {
  readonly selected: boolean;
  readonly access: ProjectAccessMode;
  readonly localPath?: string;
  readonly excludedBy?: string;
}

export interface ProjectContextEntry {
  readonly id: string;
  readonly source: ProjectSource;
  readonly description: string;
  readonly tags: readonly string[];
  readonly repo?: string;
  readonly defaultBranch?: string;
  readonly meta?: ProjectMeta;
  readonly canonicalPath: string;
  readonly resolvedPath: string | null;
  readonly selected: boolean;
  readonly state: ProjectCheckoutState;
  readonly location: ProjectLocation;
  readonly access: ProjectAccessMode;
  readonly edit: ProjectEditPolicy;
  readonly reason?: string;
}

export interface UnverifiableProject {
  readonly id: string;
  readonly state: Exclude<ProjectCheckoutState, "present">;
  readonly reason?: string;
}

export interface WorkspaceCoverage {
  readonly inCwdTree: readonly string[];
  readonly atInstanceRoot: readonly string[];
  readonly external: readonly string[];
  readonly unverifiable: readonly UnverifiableProject[];
  readonly searchRoots: readonly string[];
}

export interface WorkspaceContext {
  readonly workspace: {
    readonly name: string;
    readonly root: string;
    readonly cwd: string;
    readonly instanceRoot: string | null;
    readonly instanceRootSource: "primary" | "env" | "git-common-dir" | "unavailable";
    readonly inLinkedWorktree: boolean;
    readonly runtimes: readonly string[];
  };
  readonly localOverlay: {
    readonly present: boolean;
    readonly path: string | null;
    readonly managedBy: string | null;
  };
  readonly projects: readonly ProjectContextEntry[];
  readonly coverage: WorkspaceCoverage;
  readonly diagnostics: readonly Diagnostic[];
}

export type ProjectPathErrorCode =
  | "UNKNOWN_PROJECT"
  | "PROJECT_NOT_SELECTED"
  | "PROJECT_NOT_CLONED"
  | "PROJECT_BROKEN"
  | "INSTANCE_ROOT_UNAVAILABLE";

export type StructuredProjectPathResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly path: string;
      readonly project: ProjectContextEntry;
    }
  | {
      readonly ok: false;
      readonly id: string;
      readonly code: ProjectPathErrorCode;
      readonly message: string;
      readonly reason?: string;
      readonly fix: string;
    };

/**
 * Evaluate local selection, access mode, and external path override for a
 * project against `.vasco/local.json`.
 * Precedence: explicit `projects[id].selected` > `exclude` > `include` > default (`true`).
 */
export function evaluateProjectSelection(
  id: string,
  project: Project,
  overlay?: WorkspaceLocalOverlay,
): EvaluatedProjectSelection {
  const tags = project.tags ?? [];
  const matchesSelector = (selector: string): boolean => {
    if (selector.startsWith("tag:")) {
      return tags.includes(selector.slice(4));
    }
    return selector === id;
  };

  let selected = true;
  let excludedBy: string | undefined;

  if (overlay?.include !== undefined) {
    const matched = overlay.include.some(matchesSelector);
    if (!matched) {
      selected = false;
      excludedBy = "not_in_include";
    }
  }

  if (overlay?.exclude !== undefined) {
    const hit = overlay.exclude.find(matchesSelector);
    if (hit !== undefined) {
      selected = false;
      excludedBy = hit;
    }
  }

  const override = overlay?.projects?.[id];
  if (override?.selected !== undefined) {
    selected = override.selected;
    excludedBy = selected ? undefined : `projects.${id}.selected`;
  }

  const access: ProjectAccessMode = override?.access ?? "read-write";

  return {
    selected,
    access,
    ...(override?.path !== undefined ? { localPath: override.path } : {}),
    ...(excludedBy !== undefined ? { excludedBy } : {}),
  };
}

/** Escape Git ignore glob metacharacters so clone paths are matched literally. */
export function escapeGitignorePattern(repoRelPath: string): string {
  let out = "";
  for (let i = 0; i < repoRelPath.length; i++) {
    const ch = repoRelPath[i] ?? "";
    if (ch === "\\" || ch === "[" || ch === "]" || ch === "*" || ch === "?") {
      out += `\\${ch}`;
    } else if (i === 0 && (ch === "#" || ch === "!")) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Render the Vasco-managed root `.gitignore` block for all `"clone"` projects.
 * Entries are prefixed with `/` and have NO trailing `/` so both real
 * directories and symlinks to external storage are ignored.
 */
export function renderManagedGitignoreBlock(workspace: WorkspaceConfig): string {
  const clonePaths: string[] = [];
  for (const id of Object.keys(workspace.projects).toSorted()) {
    const p = workspace.projects[id];
    if (p === undefined || p.source !== "clone") continue;
    const canonical = resolveCanonicalProjectPath(id, p, workspace.layout);
    clonePaths.push(`/${escapeGitignorePattern(canonical)}`);
  }
  clonePaths.sort();
  return [MANAGED_GITIGNORE_START, ...clonePaths, MANAGED_GITIGNORE_END].join("\n");
}

/** Splice a rendered managed block into existing `.gitignore` text deterministically. */
export function reconcileManagedGitignoreContent(
  existing: string,
  block: string,
):
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly error: string } {
  const lines = existing.length === 0 ? [] : existing.replace(/\r\n/g, "\n").split("\n");
  // Preserve trailing newline semantics by working on logical lines without final empty sentinel.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const startIndices: number[] = [];
  const endIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed === MANAGED_GITIGNORE_START) startIndices.push(i);
    if (trimmed === MANAGED_GITIGNORE_END) endIndices.push(i);
  }

  if (startIndices.length > 1 || endIndices.length > 1) {
    return { ok: false, error: "duplicate managed `.gitignore` block markers found" };
  }
  if (startIndices.length !== endIndices.length) {
    return { ok: false, error: "unpaired managed `.gitignore` block marker found" };
  }

  const blockLines = block.split("\n");
  if (startIndices.length === 1 && endIndices.length === 1) {
    const start = startIndices[0] ?? 0;
    const end = endIndices[0] ?? 0;
    if (end < start) {
      return { ok: false, error: "managed `.gitignore` end marker appears before start marker" };
    }
    const next = [...lines.slice(0, start), ...blockLines, ...lines.slice(end + 1)];
    return { ok: true, content: `${next.join("\n")}\n` };
  }

  if (lines.length === 0) {
    return { ok: true, content: `${block}\n` };
  }
  const needsBlank = (lines[lines.length - 1] ?? "").trim().length > 0;
  const next = [...lines, ...(needsBlank ? [""] : []), ...blockLines];
  return { ok: true, content: `${next.join("\n")}\n` };
}

/** Pure read-only validation of the workspace root `.gitignore` managed clone block. */
export async function checkManagedGitignore(
  loaded: LoadedWorkspace,
): Promise<readonly Diagnostic[]> {
  const cloneCanonicalPaths: string[] = [];
  for (const id of loaded.projectNames) {
    const p = loaded.projects[id];
    if (p !== undefined && p.source === "clone") {
      cloneCanonicalPaths.push(resolveCanonicalProjectPath(id, p, loaded.workspace.layout));
    }
  }

  const giPath = join(loaded.root, ".gitignore");
  const hasGi = existsSync(giPath);

  if (cloneCanonicalPaths.length === 0) {
    if (!hasGi) return [];
    const existing = readFileSync(giPath, "utf8");
    if (!existing.includes(MANAGED_GITIGNORE_START) && !existing.includes(MANAGED_GITIGNORE_END)) {
      return [];
    }
  }

  if (!hasGi) {
    return [
      createDiagnostic({
        code: "MISSING_MANAGED_GITIGNORE",
        file: ".gitignore",
        message: "Workspace root `.gitignore` is missing the Vasco-managed clone ignore block.",
        fix: "Run `vasco setup` or `vasco fix` to write the managed `.gitignore` block.",
      }),
    ];
  }

  if (lstatSync(giPath).isSymbolicLink()) {
    return [
      createDiagnostic({
        code: "SYMLINK_FORBIDDEN",
        file: ".gitignore",
        message: "Workspace root `.gitignore` must be a regular file, not a symlink.",
        fix: "Replace `.gitignore` with a regular tracked file.",
      }),
    ];
  }

  const existing = readFileSync(giPath, "utf8");
  const block = renderManagedGitignoreBlock(loaded.workspace);
  const reconciled = reconcileManagedGitignoreContent(existing, block);
  if (!reconciled.ok) {
    return [
      createDiagnostic({
        code: "MALFORMED_MANAGED_GITIGNORE",
        file: ".gitignore",
        message: `Malformed managed block in \`.gitignore\`: ${reconciled.error}.`,
        fix: `Keep a single \`${MANAGED_GITIGNORE_START}\` .. \`${MANAGED_GITIGNORE_END}\` block in \`.gitignore\`.`,
      }),
    ];
  }

  const diagnostics: Diagnostic[] = [];
  if (existing !== reconciled.content) {
    diagnostics.push(
      createDiagnostic({
        code: "DRIFTED_MANAGED_GITIGNORE",
        file: ".gitignore",
        message:
          "Workspace root `.gitignore` managed clone block is out of sync with `vasco.config.ts`.",
        fix: "Run `vasco setup` or `vasco fix` to reconcile the managed `.gitignore` block.",
      }),
    );
  }

  // Inside a Git repo, verify git check-ignore actually ignores each clone canonical path.
  const isGitRepo = (await gitOut(loaded.root, ["rev-parse", "--git-dir"])) !== null;
  if (isGitRepo && cloneCanonicalPaths.length > 0 && diagnostics.length === 0) {
    for (const rel of cloneCanonicalPaths.toSorted()) {
      const checkRes = await runGit(["check-ignore", "--no-index", "--quiet", "--", rel], {
        cwd: loaded.root,
      });
      if (checkRes.exitCode !== 0) {
        diagnostics.push(
          createDiagnostic({
            code: "CLONE_NOT_IGNORED",
            file: ".gitignore",
            field: rel,
            message: `Clone path \`${rel}\` is not ignored by Git (\`git check-ignore --no-index\`).`,
            fix: `Ensure \`/${escapeGitignorePattern(rel)}\` is effective in \`.gitignore\` without a later negation rule.`,
          }),
        );
      }
    }
  }

  return diagnostics;
}

/** Atomically reconcile the workspace root `.gitignore` managed clone block. */
export function syncManagedGitignore(
  root: string,
  workspace: WorkspaceConfig,
): {
  readonly ok: boolean;
  readonly written: boolean;
  readonly diagnostics: readonly Diagnostic[];
} {
  const giPath = join(root, ".gitignore");
  const existing =
    existsSync(giPath) && !lstatSync(giPath).isSymbolicLink() ? readFileSync(giPath, "utf8") : "";
  const hasClones = Object.values(workspace.projects).some((p) => p.source === "clone");
  if (
    !hasClones &&
    !existing.includes(MANAGED_GITIGNORE_START) &&
    !existing.includes(MANAGED_GITIGNORE_END)
  ) {
    return { ok: true, written: false, diagnostics: [] };
  }
  const block = renderManagedGitignoreBlock(workspace);
  const reconciled = reconcileManagedGitignoreContent(existing, block);
  if (!reconciled.ok) {
    return {
      ok: false,
      written: false,
      diagnostics: [
        createDiagnostic({
          code: "MALFORMED_MANAGED_GITIGNORE",
          file: ".gitignore",
          message: `Cannot update \`.gitignore\`: ${reconciled.error}.`,
          fix: `Repair the \`${MANAGED_GITIGNORE_START}\` .. \`${MANAGED_GITIGNORE_END}\` markers in \`.gitignore\`.`,
        }),
      ],
    };
  }
  const emitRes = emitArtifacts({
    root,
    allowlist: [".gitignore"],
    artifacts: [{ path: ".gitignore", content: reconciled.content }],
    check: false,
    repairCommand: "vasco setup",
  });
  return {
    ok: emitRes.ok,
    written: emitRes.written.length > 0,
    diagnostics: emitRes.diagnostics,
  };
}

function lstatExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function isSymlinkToOutside(candidatePath: string, containerRoot: string): boolean {
  try {
    const lst = lstatSync(candidatePath);
    if (!lst.isSymbolicLink()) return false;
    const realTarget = realpathSync(candidatePath);
    const realRoot = realpathSync(containerRoot);
    return realTarget !== realRoot && !realTarget.startsWith(`${realRoot}/`);
  } catch {
    return false;
  }
}

/**
 * Inspect whether `dir` (following an outer symlink if `dir` is a symlink to
 * an external checkout) is an ordinary Git checkout (`.git` is a directory,
 * not a linked worktree `.git` file).
 */
export function inspectCloneCheckout(
  dir: string,
):
  | { readonly kind: "missing" }
  | { readonly kind: "dangling_symlink" }
  | { readonly kind: "linked_worktree" }
  | { readonly kind: "not_git" }
  | { readonly kind: "ordinary"; readonly realPath: string } {
  if (!lstatExists(dir)) {
    return { kind: "missing" };
  }
  if (!existsSync(dir)) {
    return { kind: "dangling_symlink" };
  }
  let realPath: string;
  try {
    realPath = realpathSync(dir);
    if (!lstatSync(realPath).isDirectory()) {
      return { kind: "not_git" };
    }
  } catch {
    return { kind: "not_git" };
  }
  const dotGit = join(realPath, ".git");
  try {
    const st = lstatSync(dotGit);
    if (st.isDirectory()) {
      return { kind: "ordinary", realPath };
    }
    if (st.isFile()) {
      return { kind: "linked_worktree" };
    }
    return { kind: "not_git" };
  } catch {
    return { kind: "not_git" };
  }
}

const GOVERNANCE_SEARCH_ENTRIES = [
  "vasco.config.ts",
  "vasco.ratchets.ts",
  "README.md",
  "AGENTS.md",
  "specs",
  "docs",
  ".agents",
] as const;

/**
 * Build the complete AI-first workspace context: strict `instanceRoot`
 * resolution, `.vasco/local.json` selection/access/placement evaluation,
 * runtime physical uniqueness check, and explicit `coverage` summary.
 */
export async function buildWorkspaceContext(
  loaded: LoadedWorkspace,
  cwd: string = process.cwd(),
): Promise<WorkspaceContext> {
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];
  const instRes = await resolveWorkspaceInstanceRoot(loaded.root);

  let instanceRoot: string | null = loaded.root;
  let instanceRootSource: "primary" | "env" | "git-common-dir" | "unavailable" = "primary";
  let inLinkedWorktree = false;

  if (!instRes.ok) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_INSTANCE_ROOT",
        file: "<env>",
        field: "VASCO_INSTANCE_ROOT",
        message: instRes.error,
        fix: "Set `VASCO_INSTANCE_ROOT` to an existing directory containing `vasco.config.ts`, or unset it.",
      }),
    );
    instanceRoot = null;
    instanceRootSource = "unavailable";
    inLinkedWorktree = true;
  } else {
    instanceRoot = instRes.instanceRoot;
    instanceRootSource = instRes.source;
    inLinkedWorktree = instRes.inLinkedWorktree;
  }

  // Load `.vasco/local.json` from current root first, falling back to instanceRoot when in a linked worktree.
  let overlay = loaded.localOverlay;
  let overlayPath = loaded.localOverlayPath ?? null;
  if (
    overlay === undefined &&
    overlayPath === null &&
    instanceRoot !== null &&
    instanceRoot !== loaded.root
  ) {
    const instOverlayPath = join(instanceRoot, VASCO_LOCAL_FILE);
    if (lstatExists(instOverlayPath)) {
      const res = loadLocalOverlayFromPath(instOverlayPath, loaded.projects);
      diagnostics.push(...res.diagnostics);
      if (res.overlay !== undefined) {
        overlay = res.overlay;
        overlayPath = instOverlayPath;
      }
    }
  }

  interface MutableProjectEntry {
    id: string;
    source: ProjectSource;
    description: string;
    tags: readonly string[];
    repo?: string;
    defaultBranch?: string;
    meta?: ProjectMeta;
    canonicalPath: string;
    resolvedPath: string | null;
    selected: boolean;
    state: ProjectCheckoutState;
    location: ProjectLocation;
    access: ProjectAccessMode;
    edit: ProjectEditPolicy;
    reason?: string;
    realPath?: string;
    commonDir?: string;
  }

  const entries: MutableProjectEntry[] = [];

  for (const id of loaded.projectNames) {
    const proj = loaded.projects[id];
    if (proj === undefined) continue;
    const canonicalPath = resolveCanonicalProjectPath(id, proj, loaded.workspace.layout);
    const sel = evaluateProjectSelection(id, proj, overlay);
    const tags = proj.tags ?? [];
    const defaultBranch =
      proj.source === "clone" ? (proj.defaultBranch ?? DEFAULT_PROJECT_BRANCH) : undefined;

    const base = {
      id,
      source: proj.source,
      description: proj.description,
      tags,
      ...(proj.source === "clone" ? { repo: proj.repo } : {}),
      ...(defaultBranch !== undefined ? { defaultBranch } : {}),
      ...(proj.meta !== undefined ? { meta: proj.meta } : {}),
      canonicalPath,
      selected: sel.selected,
      access: sel.access,
    };

    if (!sel.selected) {
      entries.push({
        ...base,
        resolvedPath: null,
        state: "not_selected",
        location: null,
        edit: "read-only",
        ...(sel.excludedBy !== undefined ? { reason: `excludedBy:${sel.excludedBy}` } : {}),
      });
      continue;
    }

    if (proj.source === "inline") {
      const inlinePath = join(loaded.root, canonicalPath);
      if (!existsSync(inlinePath)) {
        entries.push({
          ...base,
          resolvedPath: inlinePath,
          state: "broken",
          location: "worktree",
          edit: "read-only",
          reason: "inline_path_missing",
        });
      } else if (lstatExists(join(inlinePath, ".git"))) {
        entries.push({
          ...base,
          resolvedPath: inlinePath,
          state: "broken",
          location: "worktree",
          edit: "read-only",
          reason: "inline_contains_git",
        });
      } else {
        entries.push({
          ...base,
          resolvedPath: inlinePath,
          state: "present",
          location: "worktree",
          edit:
            sel.access === "read-only"
              ? "read-only"
              : inLinkedWorktree
                ? "allowed"
                : "worktree-required",
        });
      }
      continue;
    }

    // Clone project resolution
    let candidatePath: string | null = null;
    let location: ProjectLocation = null;

    if (sel.localPath !== undefined) {
      const baseRoot = instanceRoot ?? loaded.root;
      candidatePath = isAbsolute(sel.localPath) ? sel.localPath : resolve(baseRoot, sel.localPath);
      location = "external";
    } else {
      const inCurrent = join(loaded.root, canonicalPath);
      if (lstatExists(inCurrent)) {
        candidatePath = inCurrent;
        location = isSymlinkToOutside(inCurrent, loaded.root)
          ? "external"
          : inLinkedWorktree
            ? "worktree"
            : "instance";
      } else if (inLinkedWorktree) {
        if (instanceRoot === null) {
          entries.push({
            ...base,
            resolvedPath: null,
            state: "broken",
            location: null,
            edit: "read-only",
            reason: "instance_root_unavailable",
          });
          continue;
        }
        const inInstance = join(instanceRoot, canonicalPath);
        candidatePath = inInstance;
        location = isSymlinkToOutside(inInstance, instanceRoot) ? "external" : "instance";
      } else {
        candidatePath = inCurrent;
        location = "instance";
      }
    }

    const inspected = inspectCloneCheckout(candidatePath);
    if (inspected.kind === "missing") {
      entries.push({
        ...base,
        resolvedPath: null,
        state: "not_cloned",
        location,
        edit: "read-only",
        reason: "checkout_missing",
      });
    } else if (inspected.kind === "dangling_symlink") {
      entries.push({
        ...base,
        resolvedPath: candidatePath,
        state: "broken",
        location,
        edit: "read-only",
        reason: "dangling_symlink",
      });
    } else if (inspected.kind === "linked_worktree") {
      entries.push({
        ...base,
        resolvedPath: candidatePath,
        state: "broken",
        location,
        edit: "read-only",
        reason: "linked_worktree_not_allowed",
      });
    } else if (inspected.kind === "not_git") {
      entries.push({
        ...base,
        resolvedPath: candidatePath,
        state: "broken",
        location,
        edit: "read-only",
        reason: "not_ordinary_git_checkout",
      });
    } else {
      const commonDir = await gitOut(inspected.realPath, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]);
      entries.push({
        ...base,
        resolvedPath: candidatePath,
        state: "present",
        location,
        edit: sel.access === "read-only" ? "read-only" : "worktree-required",
        realPath: inspected.realPath,
        ...(commonDir !== null ? { commonDir } : {}),
      });
    }
  }

  // Runtime physical uniqueness across all present clones (`realpath` and `git-common-dir`).
  const byRealPath = new Map<string, MutableProjectEntry[]>();
  const byCommonDir = new Map<string, MutableProjectEntry[]>();
  for (const e of entries) {
    if (e.source !== "clone" || e.state !== "present") continue;
    if (e.realPath !== undefined) {
      const list = byRealPath.get(e.realPath) ?? [];
      list.push(e);
      byRealPath.set(e.realPath, list);
    }
    if (e.commonDir !== undefined) {
      const list = byCommonDir.get(e.commonDir) ?? [];
      list.push(e);
      byCommonDir.set(e.commonDir, list);
    }
  }
  const collidedIds = new Set<string>();
  for (const group of [...byRealPath.values(), ...byCommonDir.values()]) {
    if (group.length > 1) {
      const ids = group.map((g) => g.id).toSorted();
      for (const e of group) {
        if (!collidedIds.has(e.id)) {
          collidedIds.add(e.id);
          e.state = "broken";
          e.edit = "read-only";
          e.reason = `physical_collision:${ids.join(",")}`;
          diagnostics.push(
            createDiagnostic({
              code: "PROJECT_PHYSICAL_COLLISION",
              file: VASCO_LOCAL_FILE,
              field: `projects.${e.id}`,
              message: `Clone projects [${ids.join(", ")}] resolve to the same physical repository.`,
              fix: "Assign distinct physical clone directories so each registered clone has a unique realpath and git-common-dir.",
            }),
          );
        }
      }
    }
  }

  const projects: ProjectContextEntry[] = entries.map((e) => ({
    id: e.id,
    source: e.source,
    description: e.description,
    tags: e.tags,
    ...(e.repo !== undefined ? { repo: e.repo } : {}),
    ...(e.defaultBranch !== undefined ? { defaultBranch: e.defaultBranch } : {}),
    ...(e.meta !== undefined ? { meta: e.meta } : {}),
    canonicalPath: e.canonicalPath,
    resolvedPath: e.resolvedPath,
    selected: e.selected,
    state: e.state,
    location: e.location,
    access: e.access,
    edit: e.edit,
    ...(e.reason !== undefined ? { reason: e.reason } : {}),
  }));

  const inCwdTree: string[] = [];
  const atInstanceRoot: string[] = [];
  const external: string[] = [];
  const unverifiable: UnverifiableProject[] = [];
  const searchRootsSet = new Set<string>();

  for (const gov of GOVERNANCE_SEARCH_ENTRIES) {
    const abs = join(loaded.root, gov);
    if (existsSync(abs)) {
      searchRootsSet.add(abs);
    }
  }

  for (const p of projects) {
    if (p.state !== "present") {
      unverifiable.push({
        id: p.id,
        state: p.state,
        ...(p.reason !== undefined ? { reason: p.reason } : {}),
      });
      continue;
    }
    if (p.location === "worktree") {
      inCwdTree.push(p.id);
    } else if (p.location === "instance") {
      atInstanceRoot.push(p.id);
    } else if (p.location === "external") {
      external.push(p.id);
    }
    if (p.resolvedPath !== null) {
      searchRootsSet.add(p.resolvedPath);
    }
  }

  return {
    workspace: {
      name: loaded.workspace.name,
      root: loaded.root,
      cwd: resolve(cwd),
      instanceRoot,
      instanceRootSource,
      inLinkedWorktree,
      runtimes: loaded.workspace.runtimes,
    },
    localOverlay: {
      present: overlayPath !== null,
      path: overlayPath,
      managedBy: overlay?.managedBy ?? null,
    },
    projects,
    coverage: {
      inCwdTree,
      atInstanceRoot,
      external,
      unverifiable,
      searchRoots: Array.from(searchRootsSet),
    },
    diagnostics,
  };
}

/** Resolve one project's path strictly, returning a structured error code rather than a guessed path. */
export function resolveProjectPathStructured(
  ctx: WorkspaceContext,
  id: string,
): StructuredProjectPathResult {
  const entry = ctx.projects.find((p) => p.id === id);
  if (entry === undefined) {
    return {
      ok: false,
      id,
      code: "UNKNOWN_PROJECT",
      message: `Unknown project ${JSON.stringify(id)} (not declared in vasco.config.ts).`,
      fix: "Check `vasco project list --all` for registered project IDs.",
    };
  }
  if (entry.state === "present" && entry.resolvedPath !== null) {
    return { ok: true, id, path: entry.resolvedPath, project: entry };
  }
  if (entry.state === "not_selected") {
    return {
      ok: false,
      id,
      code: "PROJECT_NOT_SELECTED",
      message: `Project ${JSON.stringify(id)} is not selected on this host.`,
      ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
      fix: "Update `.vasco/local.json` selection rules or inspect from a host where this project is selected.",
    };
  }
  if (entry.state === "not_cloned") {
    return {
      ok: false,
      id,
      code: "PROJECT_NOT_CLONED",
      message: `Project ${JSON.stringify(id)} is selected but not cloned locally.`,
      ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
      fix: `Run \`vasco setup --only=${id}\` to bootstrap its stable checkout.`,
    };
  }
  if (entry.reason === "instance_root_unavailable") {
    return {
      ok: false,
      id,
      code: "INSTANCE_ROOT_UNAVAILABLE",
      message: `Cannot locate clone ${JSON.stringify(id)} from this linked worktree because no workspace instance root is available.`,
      reason: entry.reason,
      fix: "Set `VASCO_INSTANCE_ROOT` to the primary workspace directory containing `vasco.config.ts`.",
    };
  }
  return {
    ok: false,
    id,
    code: "PROJECT_BROKEN",
    message: `Project ${JSON.stringify(id)} checkout is broken (${entry.reason ?? "invalid state"}).`,
    ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
    fix: "Inspect `vasco context --format=json` and repair the checkout or `.vasco/local.json` entry.",
  };
}
