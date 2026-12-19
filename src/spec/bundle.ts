// Live adapter: build a pre-read JSON bundle for the shared spec evaluator.
// The pure evaluator never imports this module.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { evaluateProjectSelection } from "../core/context.ts";
import { gitReadOut } from "../core/git.ts";
import { resolveCanonicalProjectPath } from "../dsl/contracts.ts";
import {
  createAdvisory,
  createDiagnostic,
  sortDiagnostics,
  type Advisory,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import {
  findRetiredMarker,
  loadWorkspace,
  rejectRetiredMarkers,
  type LoadedWorkspace,
} from "../core/root.ts";
import { hasDiagnosticErrors } from "../dsl/diagnostics.ts";
import { verifyClosedArchive } from "./write-barrier.ts";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import { anchorFileHint, isAnchorSource } from "./anchors.ts";
import { fileIssue, readRepoText, readSpecFiles, repoEntry, type SpecFiles } from "./filesystem.ts";
import {
  closedChangeTrailers,
  droppedChangeTrailers,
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
  ReferenceEvidence,
  RefObservation,
  SpecBundle,
  SpecIndex,
} from "./model.ts";
import { isLivingSpecPath, SPEC_CONFIG_PATH } from "./paths.ts";
import { evalBundle, indexBundle, parseSpecConfig } from "./pure.ts";

export interface LoadSpecOptions {
  readonly base?: string;
  readonly workspace?: string;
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
  readonly references?: ReferenceEvidence;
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

/** Explicit reference context never uses ambient workspace discovery. */
export async function loadReferenceWorkspace(path: string): Promise<LoadedWorkspace> {
  return readReferenceWorkspace(path);
}

async function readReferenceWorkspace(path: string): Promise<LoadedWorkspace> {
  const root = realpathSync(path);
  if ((await resolveSpecRepoRoot(root)) !== root)
    throw new Error("Workspace must be a Git worktree root.");
  await headCommit(root);
  rejectRetiredMarkers(root);
  if (readRepoText(root, "vasco.config.ts") === undefined)
    throw new Error("Workspace requires a valid vasco.config.ts.");
  const workspace = loadWorkspace(root, { allowLocalRepoPaths: true });
  if (workspace.diagnostics.length)
    throw new Error(
      "Invalid workspace registry: " + workspace.diagnostics.map((d) => d.message).join("; "),
    );
  return workspace;
}

/** Resolve the local checkout path for a registered project inside a reference workspace. */
function resolveReferenceProjectPath(
  workspace: LoadedWorkspace,
  id: string,
): { readonly selected: boolean; readonly path: string } | undefined {
  const proj = workspace.projects[id];
  if (proj === undefined) return undefined;
  const sel = evaluateProjectSelection(id, proj, workspace.localOverlay);
  const canonical = resolveCanonicalProjectPath(id, proj, workspace.workspace.layout);
  const resolvedPath =
    proj.source === "clone" && sel.localPath !== undefined
      ? isAbsolute(sel.localPath)
        ? sel.localPath
        : resolve(workspace.root, sel.localPath)
      : join(workspace.root, canonical);
  return { selected: sel.selected, path: resolvedPath };
}

/** A current or retired root marker; retired ones fail when the workspace is read. */
function workspaceMarker(root: string): boolean {
  return repoEntry(root, "vasco.config.ts") !== undefined || findRetiredMarker(root) !== undefined;
}

async function referenceWorkspace(root: string): Promise<LoadedWorkspace | undefined> {
  if (workspaceMarker(root)) return readReferenceWorkspace(root);
  const realChild = realpathSync(root);
  let dir = dirname(root);
  while (dir !== dirname(dir)) {
    if (workspaceMarker(dir)) {
      const loaded = await readReferenceWorkspace(dir);
      for (const id of loaded.projectNames) {
        const target = resolveReferenceProjectPath(loaded, id);
        if (target === undefined || !existsSync(target.path)) continue;
        try {
          if (realpathSync(target.path) === realChild) return loaded;
        } catch {
          // ignore unresolvable target
        }
      }
      return undefined;
    }
    dir = dirname(dir);
  }
  return undefined;
}

async function resolveWorkspaceRefs(
  root: string,
  index: SpecIndex,
  diagnostics: Diagnostic[],
  explicit?: LoadedWorkspace,
): Promise<ReferenceEvidence> {
  const refs = [
    ...new Set(
      index.changes.flatMap((change) => change.meta.refs ?? []).filter((ref) => ref.includes(":")),
    ),
  ];
  const observations = new Map<string, RefObservation>();
  const workspace = explicit ?? (refs.length ? await referenceWorkspace(root) : undefined);
  const peers = new Map<
    string,
    {
      index: SpecIndex;
      history: Awaited<ReturnType<typeof closedChangeTrailers>>;
      dropped: Awaited<ReturnType<typeof droppedChangeTrailers>>;
    }
  >();
  for (const ref of refs) {
    if (!workspace) {
      observations.set(ref, { ref, state: "unchecked" });
      continue;
    }
    const [prefix = "", id = ""] = ref.split(":");
    const isWorkspace = prefix === workspace.workspace.name;
    const label = isWorkspace ? prefix : prefix;
    try {
      let project: string;
      if (isWorkspace) {
        project = workspace.root;
      } else {
        const resolved = resolveReferenceProjectPath(workspace, prefix);
        if (resolved === undefined) {
          observations.set(ref, { ref, state: "missing" });
          continue;
        }
        if (!resolved.selected || !existsSync(resolved.path)) {
          observations.set(ref, { ref, state: "unavailable_locally" });
          continue;
        }
        project = realpathSync(resolved.path);
      }
      let peer = peers.get(project);
      if (!peer) {
        if ((await resolveSpecRepoRoot(project)) !== project)
          throw new Error("Project checkout is not an intact Git worktree root.");
        const head = await headCommit(project);
        const files = readSpecFiles(project);
        const parsed = indexBundle(files.files);
        const findings = [...files.diagnostics, ...parsed.diagnostics];
        if (hasDiagnosticErrors(findings))
          throw new Error(findings.map((d) => d.message).join("; "));
        peer = {
          index: parsed.index,
          history: head === undefined ? [] : await closedChangeTrailers(project, head),
          dropped: head === undefined ? [] : await droppedChangeTrailers(project, head),
        };
        peers.set(project, peer);
      }
      if (id.startsWith("chg-")) {
        const active = peer.index.changes.filter((change) => change.meta.id === id);
        const closed = peer.history.filter((entry) => entry.id === id);
        const dropped = peer.dropped.filter((entry) => entry.id === id);
        if (active.length + closed.length + dropped.length > 1)
          throw new Error(`Conflicting active, closed, or dropped evidence for ${ref}.`);
        if (active[0])
          observations.set(ref, { ref, state: "active", changeState: active[0].state });
        else if (closed[0]) {
          const result = await verifyClosedArchive(project, closed[0].commit, id);
          if (!result.archive || hasDiagnosticErrors(result.diagnostics))
            throw new Error(
              `Invalid archive for ${ref}: ${result.diagnostics.map((d) => d.message).join("; ")}`,
            );
          observations.set(ref, {
            ref,
            state: "closed",
            closingCommit: result.archive.closingCommit,
          });
        } else if (dropped[0]) {
          observations.set(ref, {
            ref,
            state: "dropped",
            droppingCommit: dropped[0].commit,
          });
        } else observations.set(ref, { ref, state: "missing" });
      } else {
        const found = peer.index.livingSpecs.some((spec) => {
          const name = basename(spec.path, ".md");
          return name.startsWith("adr-") && (name === id || name.startsWith(id + "-"));
        });
        observations.set(ref, { ref, state: found ? "resolved_adr" : "missing" });
      }
    } catch (error) {
      diagnostics.push(fileIssue(label, error as Error));
    }
  }
  const sameWorkspace =
    workspace &&
    (workspace.root === root ||
      (await gitReadOut(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])) ===
        (await gitReadOut(workspace.root, [
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ])));
  return {
    observations,
    ...(workspace && !sameWorkspace ? { workspaceBacklink: workspace.workspace.name } : {}),
  };
}

/** Load real worktree files, a pinned HEAD snapshot and optional history/source evidence. */
export async function loadSpecBundle(
  root: string,
  options: LoadSpecOptions = {},
): Promise<LoadedSpecBundle> {
  const realRoot = realpathSync(root);
  const explicit =
    options.workspace === undefined ? undefined : await loadReferenceWorkspace(options.workspace);
  const source = readSpecFiles(realRoot);
  const diagnostics = [...source.diagnostics];
  const advisories: Advisory[] = [];
  const parsed = indexBundle(source.files);
  let head: string | undefined;
  let tree: GitTree = new Map();
  let headFiles: Record<string, string> | undefined;
  let closed: readonly string[] = [];
  let dropped: readonly string[] = [];
  let touchedPaths: readonly string[] | undefined;
  let blobOids: Record<string, string> | undefined;
  const workspaceRefs = options.workspaceRefs;
  let references: ReferenceEvidence | undefined;
  try {
    if ((await resolveSpecRepoRoot(realRoot)) !== realRoot)
      throw new Error("Spec operations require the repository root, not a subdirectory.");
    head = await headCommit(realRoot);
    if (head !== undefined) {
      tree = await readTree(realRoot, head);
      closed = (await closedChangeTrailers(realRoot, head)).map((entry) => entry.id);
      dropped = (await droppedChangeTrailers(realRoot, head)).map((entry) => entry.id);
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
    if (workspaceRefs === undefined || options.workspace !== undefined)
      references = await resolveWorkspaceRefs(realRoot, parsed.index, diagnostics, explicit);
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
    ...(dropped.length > 0 ? { droppedChanges: dropped } : {}),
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
    ...(references === undefined ? {} : { references }),
    bundle,
    diagnostics,
    ...(advisories.length > 0 ? { advisories: sortDiagnostics(advisories) } : {}),
  };
}

export function evaluateLoaded(
  loaded: LoadedSpecBundle,
  rangeEvidence?: RangeAreaEvidence,
): LiveEvalBundleResult {
  const evaluated = evalBundle(loaded.bundle, rangeEvidence, loaded.references);
  return {
    ...evaluated,
    diagnostics: uniqueDiagnostics([...loaded.diagnostics, ...evaluated.diagnostics]),
    ...(loaded.advisories === undefined ? {} : { advisories: loaded.advisories }),
  };
}
