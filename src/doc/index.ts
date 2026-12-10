// Live read-only adapter. The pure builder/scanner above this boundary never
// consult Git, read host paths, or change the spec engine's input/diagnostics.

import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { decodeStrictUtf8, runReadOnlyGitBytes } from "../core/git.ts";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { isSpecRepoPath, type SpecConfig } from "../dsl/spec-contracts.ts";
import { fileIssue, readRepoText } from "../spec/filesystem.ts";
import { gitSourcePaths, headCommit, readTree, readTreeText } from "../spec/git-data.ts";
import { DEFAULT_CONFIG, SPEC_CONFIG_PATH } from "../spec/paths.ts";
import { parseSpecConfig } from "../spec/pure.ts";
import { buildDocGraph, isDocSpecMetadata, isMarkdownPath, type DocGraph } from "./graph.ts";

export * from "./graph.ts";
export * from "./scanner.ts";
export * from "./check.ts";

/** Skip deleted paths, symlinks (including ancestors), and non-regular files.
 * Never traverse a working-tree replacement for a Git-tracked directory.
 */
function regularPath(root: string, path: string): boolean {
  if (!isSpecRepoPath(path)) return false;
  const segments = path.split("/");
  let absolute = root;
  for (const [i, segment] of segments.entries()) {
    absolute = join(absolute, segment);
    try {
      const entry = lstatSync(absolute);
      if (entry.isSymbolicLink()) return false;
      if (i === segments.length - 1) return entry.isFile();
      if (!entry.isDirectory()) return false;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "ENOTDIR")
      )
        return false;
      throw error;
    }
  }
  return false;
}

async function readHeadConfig(root: string): Promise<SpecConfig> {
  const head = await headCommit(root);
  if (head === undefined) return DEFAULT_CONFIG;
  const entry = (await readTree(root, head, [SPEC_CONFIG_PATH])).get(SPEC_CONFIG_PATH);
  return entry === undefined || (entry.mode !== "100644" && entry.mode !== "100755")
    ? DEFAULT_CONFIG
    : parseSpecConfig(await readTreeText(root, entry)).config;
}

export interface DocSnapshot {
  readonly graph: DocGraph;
  readonly files: Readonly<Record<string, string>>;
  readonly diagnostics: readonly Diagnostic[];
}

function readSnapshot(
  root: string,
  paths: readonly string[],
  headConfig: SpecConfig | undefined,
  diagnostics?: Diagnostic[],
): DocSnapshot {
  const regular: string[] = [];
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const path of paths) {
    const markdown = isMarkdownPath(path);
    const metadata = isDocSpecMetadata(path);
    try {
      if (!regularPath(root, path)) {
        // Metadata remains a strict contract read even when a check is
        // selecting only formatting. This rejects (rather than follows)
        // symlinks and non-regular files. Exploration still skips them.
        if (diagnostics !== undefined && metadata) readRepoText(root, path);
        continue;
      }
      regular.push(path);
      if (!markdown && !metadata) continue;
      const text = readRepoText(root, path);
      if (text !== undefined) files[path] = text;
    } catch (error) {
      // Exploration keeps its existing strict read semantics. The unified
      // check collects errors and still builds the rest of the graph. A
      // non-document evidence file is never decoded during graph discovery.
      if (diagnostics === undefined) throw error;
      if (metadata) diagnostics.push(fileIssue(path, error as Error));
      else if (markdown)
        diagnostics.push(
          createDiagnostic({
            code: "DOC_FILE_ERROR",
            file: path,
            message: "Could not read a regular UTF-8 Markdown document.",
            fix: "Restore an accessible regular UTF-8 document.",
          }),
        );
    }
  }
  return {
    graph: buildDocGraph({ files, paths: regular, headConfig }),
    files,
    diagnostics: diagnostics ?? [],
  };
}

/** Git can report "not a git repository" even when discovery encountered
 * a damaged worktree (e.g. a missing HEAD). In that case, do not reinterpret
 * its files as an ordinary directory. Include gitfiles and dangling markers.
 */
function hasGitMarker(directory: string): boolean {
  for (let path = directory; ; path = dirname(path)) {
    try {
      lstatSync(join(path, ".git"));
      return true;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    if (dirname(path) === path) return false;
  }
}

/** Unlike the Git-only spec resolver, distinguish absence from inspection
 * failure. Keep this fallback private to the read-only exploration adapter.
 */
async function docGitRoot(directory: string): Promise<string | undefined> {
  const result = await runReadOnlyGitBytes(["rev-parse", "--show-toplevel"], {
    cwd: directory,
    env: { LC_ALL: "C" },
  });
  const stderr = result.stderr.trim();
  if (!result.timedOut && !result.stdoutTruncated) {
    if (result.exitCode === 0) {
      const root = decodeStrictUtf8(result.stdout)?.trim();
      if (root) return realpathSync(root);
    }
    if (
      result.exitCode === 128 &&
      result.stdout.length === 0 &&
      (stderr === "fatal: not a git repository (or any of the parent directories): .git" ||
        /^fatal: not a git repository \(or any parent up to mount point .+\)\nStopping at filesystem boundary \(GIT_DISCOVERY_ACROSS_FILESYSTEM not set\)\.$/.test(
          stderr,
        )) &&
      !hasGitMarker(directory)
    )
      return undefined;
  }
  throw new Error(
    `Cannot inspect Git worktree at ${directory}: ${stderr || "git rev-parse failed or returned an invalid root."}`,
  );
}

/** Read-only exploration uses the Git root when available, and otherwise
 * the selected directory. No checkout, writes, cache or workspace discovery.
 */
export async function loadDocGraph(cwd: string): Promise<DocGraph> {
  const directory = realpathSync(cwd);
  // Validate the requested directory itself, even if Git could discover
  // a readable worktree from an unreadable subdirectory.
  lstatSync(directory + "/."); // requires directory search permission
  readdirSync(directory);
  const root = await docGitRoot(directory);
  if (root === undefined) return loadDocDirectory(directory, { strict: true }).graph;
  const [paths, headConfig] = await Promise.all([gitSourcePaths(root), readHeadConfig(root)]);
  return readSnapshot(root, paths, headConfig).graph;
}

/** Full working-tree snapshot for the check; take no changed-file subset. */
export async function loadDocSnapshot(root: string): Promise<DocSnapshot> {
  const diagnostics: Diagnostic[] = [];
  let headConfig = DEFAULT_CONFIG;
  try {
    headConfig = await readHeadConfig(root);
  } catch (error) {
    diagnostics.push(fileIssue("HEAD:" + SPEC_CONFIG_PATH, error as Error));
  }
  return readSnapshot(root, await gitSourcePaths(root), headConfig, diagnostics);
}

/** A Git-less source distribution (e.g. a Nix source snapshot) supports the
 * same queries and index check over its regular files. Never follow links.
 * Exploration fails on read errors; the index check collects diagnostics.
 */
export function loadDocDirectory(root: string, options: { strict?: boolean } = {}): DocSnapshot {
  const paths: string[] = [];
  const walk = (prefix: string) => {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      if (entry.name.toLowerCase() === ".git") continue;
      const path = prefix === "" ? entry.name : prefix + "/" + entry.name;
      if (!isSpecRepoPath(path)) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) paths.push(path);
    }
  };
  walk("");
  return readSnapshot(root, paths.toSorted(), undefined, options.strict ? undefined : []);
}

/** Read additional line-anchor evidence only when a link needs it. */
export function docTextReader(
  root: string,
  snapshot: DocSnapshot,
): (path: string) => string | undefined {
  return (path) => {
    if (Object.hasOwn(snapshot.files, path)) return snapshot.files[path];
    if (!snapshot.graph.paths.has(path)) return undefined;
    try {
      return readRepoText(root, path);
    } catch {
      return undefined;
    }
  };
}

/** Reconstruct the previous Markdown topology for changed/deleted pages.
 * Unchanged pages are already in the working snapshot; only changed blobs
 * need to be read. Old findings are not evaluated or reported. */
export async function priorDocGraph(
  root: string,
  snapshot: DocSnapshot,
  changed: ReadonlySet<string>,
  baseline: string,
): Promise<DocGraph> {
  const paths = [...changed].filter(isMarkdownPath);
  if (paths.length === 0) return snapshot.graph;
  const files: Record<string, string> = Object.assign(Object.create(null), snapshot.files);
  for (const path of paths) delete files[path];
  for (const [path, entry] of await readTree(root, baseline, paths)) {
    if (!changed.has(path) || !isMarkdownPath(path)) continue;
    if (entry.mode !== "100644" && entry.mode !== "100755") continue;
    try {
      files[path] = await readTreeText(root, entry);
    } catch {
      // An unreadable old document has no inspectable navigation edges.
      // Do not import old document errors into a working-tree check.
    }
  }
  return buildDocGraph({
    files,
    paths: [...snapshot.graph.paths],
    headConfig: snapshot.graph.headConfig,
  });
}
