// Live adapter: build a pre-read JSON bundle for the shared spec evaluator.
// The pure evaluator never imports this module.
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { gitReadOut } from "../core/git.ts";
import {
  createAdvisory,
  createDiagnostic,
  sortDiagnostics,
  type Advisory,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { parseInertTsContract } from "../dsl/inert-parser.ts";
import { isPlainObject, isProjectName } from "../dsl/schema.ts";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import { anchorFileHint, isAnchorSource } from "./anchors.ts";
import { fileIssue, readRepoText, readSpecFiles, repoEntry, type SpecFiles } from "./filesystem.ts";
import {
  closedChangeTrailers,
  gitMarkdownBlob,
  gitSourcePaths,
  headCommit,
  readTree,
  readTreeText,
  touchedSpecPaths,
  type GitTree,
} from "./git-data.ts";
import type {
  Anchor,
  EvalBundleResult,
  RangeAreaEvidence,
  SpecBundle,
  SpecIndex,
} from "./model.ts";
import { isLivingSpecPath, SPEC_CONFIG_PATH } from "./paths.ts";
import { evalBundle, indexBundle, parseSpecConfig } from "./pure.ts";

export interface LoadSpecOptions {
  readonly base?: string;
  /** If supplied, use this timestamp instead of the live clock for stale warnings. */
  readonly now?: string;
  /** Pre-read project references when the caller has already resolved the workspace. */
  readonly workspaceRefs?: Readonly<Record<string, readonly string[]>>;
  /** Include exact blob OIDs and touched paths for spec status. */
  readonly includeStatus?: boolean;
  readonly checkTargets?: readonly string[];
}

export interface LoadedSpecBundle {
  readonly root: string;
  readonly head?: string;
  readonly headTree: GitTree;
  readonly bundle: SpecBundle;
  readonly diagnostics: readonly Diagnostic[];
  readonly advisories?: readonly Advisory[];
}

export interface LiveEvalBundleResult extends EvalBundleResult {
  readonly advisories?: readonly Advisory[];
}

export function uniqueDiagnostics(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return sortDiagnostics([
    ...new Map(diagnostics.map((diagnostic) => [JSON.stringify(diagnostic), diagnostic])).values(),
  ]);
}

export function gitIssue(error: Error): Diagnostic {
  return createDiagnostic({
    code: "SPEC_GIT_ERROR",
    file: "<git>",
    message: error.message,
    fix: "Use an intact local Git repository and an available commit; do not rely on a missing baseline.",
  });
}

export async function resolveSpecRepoRoot(cwd: string): Promise<string> {
  const root = await gitReadOut(cwd, ["rev-parse", "--show-toplevel"]);
  if (root === null || root === "") throw new Error("Not inside a Git worktree.");
  return realpathSync(root);
}

async function loadHeadFiles(
  root: string,
  tree: GitTree,
  source: SpecFiles,
  diagnostics: Diagnostic[],
): Promise<Record<string, string>> {
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  const configEntry = tree.get(SPEC_CONFIG_PATH);
  if (configEntry !== undefined) {
    try {
      files[SPEC_CONFIG_PATH] = await readTreeText(root, configEntry);
    } catch (error) {
      diagnostics.push(fileIssue("HEAD:" + SPEC_CONFIG_PATH, error as Error));
    }
  }
  const parsed = parseSpecConfig(files[SPEC_CONFIG_PATH]);
  for (const [path, entry] of tree) {
    if (!isLivingSpecPath(path, source.config) && !isLivingSpecPath(path, parsed.config)) continue;
    try {
      files[path] = await readTreeText(root, entry);
    } catch (error) {
      diagnostics.push(fileIssue("HEAD:" + path, error as Error));
    }
  }
  return files;
}

/** Evidence is optional and never executed. Use the same safe reader for
 * discovered source files, explicit hints, manifests, and recipe files. */
export async function loadAnchorSources(
  root: string,
  files: Record<string, string>,
  anchors: readonly Anchor[],
  advisories: Advisory[],
): Promise<void> {
  if (anchors.length === 0) return;
  const paths = new Set<string>();
  if (anchors.some((anchor) => anchor.kind === "test")) {
    for (const path of await gitSourcePaths(root)) {
      if (isAnchorSource(path) && !path.startsWith("specs/")) paths.add(path);
    }
  }
  if (anchors.some((anchor) => anchor.kind === "check")) {
    for (const path of ["justfile", "Justfile", ".justfile", "package.json"]) paths.add(path);
  }
  for (const anchor of anchors) {
    if (anchor.kind !== "story" && anchor.kind !== "test") continue;
    const hint = anchorFileHint(anchor.value);
    if (hint !== undefined && isSpecRepoPath(hint.path)) paths.add(hint.path);
  }
  for (const path of [...paths].toSorted()) {
    if (Object.hasOwn(files, path)) continue;
    try {
      // repoEntry lstats every component, rejecting symlinks before opening
      // the final file. Do not read directories, special files or inaccessible
      // evidence, even on a host running with elevated privileges.
      const entry = repoEntry(root, path);
      if (entry === undefined) continue;
      if (!entry.isFile() || (entry.mode & 0o444) === 0) throw new Error("Not readable evidence.");
      const text = readRepoText(root, path);
      if (text !== undefined) files[path] = text;
    } catch {
      advisories.push(
        createAdvisory({
          code: "ANCHOR_SOURCE_SKIPPED",
          file: path,
          message: "Skipped anchor evidence that is not an accessible regular UTF-8 file.",
          fix: "Use accessible, non-symlink UTF-8 source files for verification anchors.",
        }),
      );
    }
  }
}

function localReferenceIds(index: SpecIndex, closed: readonly string[]): readonly string[] {
  const refs = new Set([...index.changes.map((change) => change.meta.id), ...closed]);
  for (const spec of index.livingSpecs) {
    const name = spec.path.split("/").at(-1)?.replace(/\.md$/, "");
    if (name?.startsWith("adr-") !== true) continue;
    refs.add(name);
    const short = /^adr-[a-z0-9]+/.exec(name)?.[0];
    if (short !== undefined) refs.add(short);
  }
  return [...refs].toSorted();
}

function workspaceIdentity(root: string): { readonly workspace: boolean; readonly name?: string } {
  for (const path of ["vasco.config.ts", "lattice.config.ts", "lasso.config.ts"]) {
    const text = readRepoText(root, path);
    if (text === undefined) continue;
    const parsed = parseInertTsContract(text, {
      file: path,
      allowedHelpers: ["vasco", "lattice", "lasso"].flatMap((prefix) =>
        ["./schema/", "./"].flatMap((base) =>
          ["contracts.ts", "index.ts"].map((file) => ({
            helperName: "defineWorkspace",
            modulePath: `${base}${prefix}-dsl/${file}`,
          })),
        ),
      ),
    });
    const name =
      parsed.ok && isPlainObject(parsed.value) && isProjectName(parsed.value.name)
        ? parsed.value.name
        : undefined;
    return { workspace: true, ...(name !== undefined ? { name } : {}) };
  }
  return {
    workspace:
      repoEntry(root, "project-defs/registry.toml") !== undefined ||
      repoEntry(root, "lasso.toml") !== undefined,
  };
}

function hasProjectCheckout(workspace: string, name: string): boolean {
  return (
    isProjectName(name) &&
    repoEntry(workspace, `projects/${name}`)?.isDirectory() === true &&
    (repoEntry(workspace, `project-defs/${name}/project.ts`)?.isFile() === true ||
      repoEntry(workspace, `project-defs/${name}/project.toml`)?.isFile() === true)
  );
}

/** Discover a workspace only at its own root or from a registered direct child checkout. */
async function referenceWorkspace(
  root: string,
): Promise<{ readonly root: string; readonly name?: string } | undefined> {
  const identity = workspaceIdentity(root);
  if (identity.workspace) return { root, ...(identity.name ? { name: identity.name } : {}) };

  // Do not use ambient workspace environment variables: a standalone task
  // worktree must not silently borrow references from an unrelated workspace.
  const projects = dirname(root);
  if (basename(projects) !== "projects") return undefined;
  const workspace = dirname(projects);
  if (!hasProjectCheckout(workspace, basename(root))) return undefined;
  const parent = workspaceIdentity(workspace);
  if (
    !parent.workspace ||
    (await gitReadOut(workspace, ["rev-parse", "--show-toplevel"])) !== workspace
  )
    return undefined;
  return { root: workspace, ...(parent.name ? { name: parent.name } : {}) };
}

async function resolveWorkspaceRefs(
  root: string,
  index: SpecIndex,
  closed: readonly string[],
  diagnostics: Diagnostic[],
): Promise<Readonly<Record<string, readonly string[]>> | undefined> {
  const prefixes = new Set(
    index.changes
      .flatMap((change) => change.meta.refs ?? [])
      .filter((ref) => ref.includes(":"))
      .map((ref) => ref.split(":")[0] ?? ""),
  );
  if (prefixes.size === 0) return undefined;
  const workspace = await referenceWorkspace(root);
  if (workspace === undefined) return undefined;
  const refs: Record<string, readonly string[]> = Object.create(null) as Record<
    string,
    readonly string[]
  >;
  for (const prefix of [...prefixes].toSorted()) {
    if (!isProjectName(prefix)) continue;
    const isWorkspace = prefix === workspace.name;
    const label = isWorkspace ? prefix : `projects/${prefix}`;
    try {
      if (!isWorkspace && !hasProjectCheckout(workspace.root, prefix)) continue;
      const project = isWorkspace ? workspace.root : join(workspace.root, "projects", prefix);
      if (project === root) {
        refs[prefix] = localReferenceIds(index, closed);
        continue;
      }
      const files = readSpecFiles(project);
      const parsed = indexBundle(files.files);
      const head = await headCommit(project);
      const history =
        head === undefined
          ? []
          : (await closedChangeTrailers(project, head)).map((entry) => entry.id);
      refs[prefix] = localReferenceIds(parsed.index, history);
      diagnostics.push(
        ...[...files.diagnostics, ...parsed.diagnostics].map((diagnostic) => ({
          ...diagnostic,
          file: `${label}/${diagnostic.file}`,
        })),
      );
    } catch (error) {
      diagnostics.push(fileIssue(label, error as Error));
    }
  }
  return refs;
}

/** Load real worktree files, a pinned HEAD snapshot and optional history/source evidence. */
export async function loadSpecBundle(
  root: string,
  options: LoadSpecOptions = {},
): Promise<LoadedSpecBundle> {
  const realRoot = realpathSync(root);
  const source = readSpecFiles(realRoot);
  const diagnostics = [...source.diagnostics];
  const advisories: Advisory[] = [];
  const parsed = indexBundle(source.files);
  let head: string | undefined;
  let tree: GitTree = new Map();
  let headFiles: Record<string, string> | undefined;
  let closed: readonly string[] = [];
  let touchedPaths: readonly string[] | undefined;
  let blobOids: Record<string, string> | undefined;
  let workspaceRefs = options.workspaceRefs;
  try {
    if ((await resolveSpecRepoRoot(realRoot)) !== realRoot)
      throw new Error("Spec operations require the repository root, not a subdirectory.");
    head = await headCommit(realRoot);
    if (head !== undefined) {
      tree = await readTree(realRoot, head);
      closed = (await closedChangeTrailers(realRoot, head)).map((entry) => entry.id);
    }
    headFiles = await loadHeadFiles(realRoot, tree, source, diagnostics);
    await loadAnchorSources(
      realRoot,
      source.files,
      [
        ...parsed.index.livingSpecs.flatMap((spec) => spec.anchors),
        ...parsed.index.changes.flatMap((change) => change.anchors),
      ],
      advisories,
    );
    if (workspaceRefs === undefined)
      workspaceRefs = await resolveWorkspaceRefs(realRoot, parsed.index, closed, diagnostics);
    if (
      options.includeStatus === true ||
      Object.values(source.config.areas ?? {}).some((area) => area.requireSpec === true)
    ) {
      touchedPaths = await touchedSpecPaths(realRoot, head, options.base);
    }
    if (options.includeStatus === true) {
      blobOids = Object.create(null) as Record<string, string>;
      for (const change of parsed.index.changes) {
        blobOids[change.markdownPath] = await gitMarkdownBlob(realRoot, change.text);
      }
    }
  } catch (error) {
    diagnostics.push(gitIssue(error as Error));
  }
  const bundle: SpecBundle = {
    files: source.files,
    ...(headFiles !== undefined ? { headFiles } : {}),
    closedChanges: closed,
    ...(workspaceRefs !== undefined ? { workspaceRefs } : {}),
    ...(options.checkTargets !== undefined ? { checkTargets: options.checkTargets } : {}),
    ...(blobOids !== undefined ? { blobOids } : {}),
    ...(touchedPaths !== undefined ? { touchedPaths } : {}),
    now: options.now ?? new Date().toISOString(),
  };
  return {
    root: realRoot,
    ...(head !== undefined ? { head } : {}),
    headTree: tree,
    bundle,
    diagnostics,
    ...(advisories.length > 0 ? { advisories: sortDiagnostics(advisories) } : {}),
  };
}

export function evaluateLoaded(
  loaded: LoadedSpecBundle,
  rangeEvidence?: RangeAreaEvidence,
): LiveEvalBundleResult {
  const evaluated = evalBundle(loaded.bundle, rangeEvidence);
  return {
    ...evaluated,
    diagnostics: uniqueDiagnostics([...loaded.diagnostics, ...evaluated.diagnostics]),
    ...(loaded.advisories === undefined ? {} : { advisories: loaded.advisories }),
  };
}
