// Live read-only adapter. The pure builder/scanner above this boundary never
// consult Git, read host paths, or change the spec engine's input/diagnostics.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isSpecRepoPath, type SpecConfig } from "../dsl/spec-contracts.ts";
import { resolveSpecRepoRoot } from "../spec/bundle.ts";
import { readRepoText } from "../spec/filesystem.ts";
import { gitSourcePaths, headCommit, readTree, readTreeText } from "../spec/git-data.ts";
import { DEFAULT_CONFIG, SPEC_CONFIG_PATH } from "../spec/paths.ts";
import { parseSpecConfig } from "../spec/pure.ts";
import { buildDocGraph, isDocSpecMetadata, isMarkdownPath, type DocGraph } from "./graph.ts";

export * from "./graph.ts";
export * from "./scanner.ts";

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

/** Enumerate tracked + non-ignored untracked regular files at the Git root.
 * No checkout, writes, cache, Git status refresh or workspace registration.
 */
export async function loadDocGraph(cwd: string): Promise<DocGraph> {
  const root = await resolveSpecRepoRoot(cwd);
  const [paths, headConfig] = await Promise.all([gitSourcePaths(root), readHeadConfig(root)]);
  const regular = paths.filter((path) => regularPath(root, path));
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const path of regular) {
    if (!isMarkdownPath(path) && !isDocSpecMetadata(path)) continue;
    const text = readRepoText(root, path);
    if (text !== undefined) files[path] = text;
  }
  return buildDocGraph({ files, paths: regular, headConfig });
}
