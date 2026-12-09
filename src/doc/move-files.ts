// Git and filesystem boundary for doc mv. The inventory is case-exact and
// does not follow symlinks, even when a tracked directory has been replaced.
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync as removeEmptyDirectory,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { runGitBytes } from "../core/git.ts";
import { isSpecRepoPath, SPEC_BLOB_PATTERN } from "../dsl/spec-contracts.ts";
import { decodeSpecText } from "../spec/digest.ts";
import { gitSourcePaths, gitText } from "../spec/git-data.ts";
import { readWriteSource, WriteConflict } from "./write-guard.ts";

// The minimal Bun runtime declarations do not otherwise need rmdir. Unlike
// recursive removal, this can never remove files added by another writer.
declare module "node:fs" {
  export function rmdirSync(path: string): void;
}

function missing(error: unknown): boolean {
  return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

type PathState = {
  readonly kind: "file" | "directory" | "symlink" | "missing" | "wrong-case" | "other";
  /** The actual boundary inspected (can be an ancestor). */
  readonly path: string;
};

export function inspectPath(
  root: string,
  path: string,
  directories = new Map<string, ReadonlySet<string>>(),
): PathState {
  if (!isSpecRepoPath(path)) return { kind: "other", path };
  let prefix = "";
  for (const part of path.split("/")) {
    const parent = join(root, prefix);
    prefix = prefix === "" ? part : prefix + "/" + part;
    let entry;
    try {
      entry = lstatSync(join(root, prefix));
    } catch (error) {
      if (missing(error)) return { kind: "missing", path: prefix };
      throw error;
    }
    let names = directories.get(parent);
    if (names === undefined) {
      names = new Set(readdirSync(parent));
      directories.set(parent, names);
    }
    if (!names.has(part)) return { kind: "wrong-case", path: prefix };
    if (entry.isSymbolicLink()) return { kind: "symlink", path: prefix };
    if (!entry.isDirectory())
      return { kind: entry.isFile() && prefix === path ? "file" : "other", path: prefix };
  }
  return { kind: "directory", path };
}

export function assertMovePaths(root: string, from: string, to: string, expected: string): void {
  const source = inspectPath(root, from);
  if (source.kind !== "file" || readWriteSource(root, from) !== expected)
    throw new WriteConflict(
      from,
      "DOC_MOVE_SNAPSHOT",
      "Source must be an unchanged, case-exact regular file.",
    );
  const destination = inspectPath(root, to);
  if (destination.kind !== "missing")
    throw new WriteConflict(
      to,
      "DOC_MOVE_PATH",
      "Destination must be absent, with only real, case-exact directory ancestors.",
    );
}

interface IndexEntry {
  readonly mode: string;
  readonly oid: string;
  readonly stage: string;
}
type Index = ReadonlyMap<string, readonly IndexEntry[]>;

function records(text: string): string[] {
  if (text === "") return [];
  if (!text.endsWith("\0")) throw new Error("Expected NUL-delimited Git records.");
  return text.slice(0, -1).split("\0");
}

async function readIndex(root: string, paths: readonly string[] = []): Promise<Index> {
  const index = new Map<string, IndexEntry[]>();
  for (const record of records(
    await gitText(root, ["ls-files", "--stage", "-z", "--", ...paths]),
  )) {
    const tab = record.indexOf("\t");
    const [mode, oid, stage] = record.slice(0, tab).split(" ");
    if (
      tab < 0 ||
      mode === undefined ||
      oid === undefined ||
      stage === undefined ||
      !SPEC_BLOB_PATTERN.test(oid) ||
      !/^[0-3]$/.test(stage)
    )
      throw new Error("Invalid Git index entry.");
    const path = record.slice(tab + 1);
    const entries = index.get(path) ?? [];
    entries.push({ mode, oid, stage });
    index.set(path, entries);
  }
  return index;
}

function sameEntries(a: readonly IndexEntry[] = [], b: readonly IndexEntry[] = []): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface MoveInventory {
  readonly paths: ReadonlySet<string>;
  readonly regular: ReadonlySet<string>;
  readonly sourceEntries: readonly IndexEntry[];
  readonly destinationEntries: readonly IndexEntry[];
  readonly destinationIndexCollisions: readonly string[];
  readonly blockingSymlinks: readonly string[];
}

/** Follow stored link targets as well as real paths. A tracked symlink
 * chain may be dangling in this working tree but valid in the index. */
function storedPointsTo(
  root: string,
  absolute: string,
  source: string,
  links: ReadonlyMap<string, readonly string[]>,
  seen = new Set<string>(),
): boolean {
  if (absolute === source) return true;
  const path = relative(root, absolute);
  if (!isSpecRepoPath(path) || seen.size >= 40) return false;
  const parts = path.split("/");
  for (let i = 0; i < parts.length; i++) {
    const prefix = parts.slice(0, i + 1).join("/");
    const targets = links.get(prefix);
    if (targets === undefined) continue;
    if (seen.has(prefix)) return false;
    const visited = new Set([...seen, prefix]);
    return targets.some((target) =>
      storedPointsTo(
        root,
        resolve(root, dirname(prefix), target, ...parts.slice(i + 1)),
        source,
        links,
        visited,
      ),
    );
  }
  return false;
}

function pointsTo(
  root: string,
  path: string,
  target: string,
  source: string,
  links: ReadonlyMap<string, readonly string[]>,
  tracked = false,
): boolean {
  const absolute = isAbsolute(target) ? target : dirname(join(root, path)) + "/" + target;
  try {
    if (realpathSync(absolute) === source) return true;
    if (!tracked) return false;
  } catch {
    // Also inspect the stored target of a missing or dangling tracked
    // symlink, rather than losing the edge because lstat/realpath fails.
  }
  return storedPointsTo(root, resolve(absolute), source, links);
}

export async function moveInventory(
  root: string,
  from: string,
  to: string,
  packagePaths: readonly string[],
): Promise<MoveInventory> {
  const [gitPaths, index] = await Promise.all([gitSourcePaths(root), readIndex(root)]);
  const paths = new Set(gitPaths);
  const regular = new Set<string>();
  const realpaths = new Set<string>();
  const symlinks = new Set<string>();
  const directories = new Map<string, ReadonlySet<string>>();
  const blocking = new Set<string>();
  const source = join(root, from);
  for (const path of [...new Set([...paths, ...packagePaths])].toSorted()) {
    const state = inspectPath(root, path, directories);
    if (state.kind === "symlink") symlinks.add(state.path);
    if (state.kind !== "file") continue;
    if (index.get(path)?.some((entry) => entry.mode === "120000")) continue;
    const real = realpathSync(join(root, path));
    if (realpaths.has(real)) continue;
    realpaths.add(real);
    regular.add(path);
  }

  const workingLinks = new Map(
    [...symlinks].map((path) => [path, [readlinkSync(join(root, path))]]),
  );
  const trackedLinks = new Map<string, string[]>();
  for (const [path, entries] of index) {
    if (!isSpecRepoPath(path)) continue;
    for (const entry of entries) {
      if (entry.mode !== "120000") continue;
      const target = await gitText(root, ["cat-file", "blob", entry.oid]);
      const targets = trackedLinks.get(path) ?? [];
      targets.push(target);
      trackedLinks.set(path, targets);
    }
  }
  for (const [path, targets] of workingLinks)
    if (targets.some((target) => pointsTo(root, path, target, source, workingLinks)))
      blocking.add(path);
  for (const [path, targets] of trackedLinks)
    if (targets.some((target) => pointsTo(root, path, target, source, trackedLinks, true)))
      blocking.add(path);
  return {
    paths,
    regular,
    sourceEntries: index.get(from) ?? [],
    destinationEntries: index.get(to) ?? [],
    destinationIndexCollisions: [...index.keys()]
      .filter((path) => path === to || path.startsWith(to + "/") || to.startsWith(path + "/"))
      .toSorted(),
    blockingSymlinks: [...blocking].toSorted(),
  };
}

const GIT_PREFIX = [
  "--no-pager",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hookspath=/dev/null",
  "--literal-pathspecs",
];
const GIT_ENV = {
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_ALLOW_PROTOCOL: "",
  GIT_OPTIONAL_LOCKS: "0",
};

/** Git's fixed-string search is reporting only, never a source rewrite.
 * Filename-only NUL records handle colons/spaces and binary matches safely. */
export async function grepMentions(root: string, from: string): Promise<readonly string[]> {
  const result = await runGitBytes(
    [
      ...GIT_PREFIX,
      "grep",
      "--untracked",
      "--no-textconv",
      "--no-recurse-submodules",
      "--no-color",
      "--full-name",
      "-l",
      "-z",
      "-F",
      "-e",
      from,
      "--",
    ],
    { cwd: root, env: GIT_ENV },
  );
  if (
    result.timedOut ||
    result.stdoutTruncated ||
    (result.exitCode !== 0 && !(result.exitCode === 1 && result.stderr === ""))
  )
    throw new WriteConflict(
      from,
      "DOC_MOVE_GREP",
      "Could not complete Git's repository mention search.",
    );
  return [...new Set(records(decodeSpecText(result.stdout)))].toSorted();
}

export async function assertMoveIndex(
  root: string,
  from: string,
  to: string,
  entries: readonly IndexEntry[],
  moved = false,
): Promise<void> {
  const index = await readIndex(root, [from, to]);
  if (
    !sameEntries(index.get(from), moved ? [] : entries) ||
    !sameEntries(index.get(to), moved ? entries : [])
  )
    throw new WriteConflict(
      from,
      "DOC_MOVE_SNAPSHOT",
      "Source or destination Git index entry changed during planning.",
    );
}

export function createMoveParents(root: string, to: string, created: string[]): void {
  let parent = "";
  for (const part of to.split("/").slice(0, -1)) {
    parent = parent === "" ? part : parent + "/" + part;
    const state = inspectPath(root, parent);
    if (state.kind === "directory") continue;
    if (state.kind !== "missing" || state.path !== parent)
      throw new WriteConflict(
        parent,
        "DOC_MOVE_PATH",
        "Destination ancestor changed during planning.",
      );
    mkdirSync(join(root, parent), { mode: 0o755 });
    created.push(parent);
  }
}

export function cleanupMoveParents(root: string, created: readonly string[]): void {
  for (const path of [...created].toReversed()) {
    if (inspectPath(root, path).kind === "directory" && readdirSync(join(root, path)).length === 0)
      removeEmptyDirectory(join(root, path));
  }
}

async function gitMove(root: string, from: string, to: string): Promise<void> {
  const result = await runGitBytes([...GIT_PREFIX, "mv", "--", from, to], {
    cwd: root,
    env: GIT_ENV,
  });
  if (result.exitCode !== 0 || result.timedOut || result.stdoutTruncated)
    throw new WriteConflict(from, "DOC_MOVE_GIT", "git mv failed: " + result.stderr.trim());
}

export async function moveFile(
  root: string,
  from: string,
  to: string,
  entries: readonly IndexEntry[],
): Promise<void> {
  if (entries.length > 0) await gitMove(root, from, to);
  else renameSync(join(root, from), join(root, to));
}

/** A failed git mv may have renamed the file before failing to commit the
 * index. Inspect both sides and undo just this move; never restore the
 * whole index (which could erase unrelated staged changes). */
export async function rollbackMove(
  root: string,
  from: string,
  to: string,
  entries: readonly IndexEntry[],
  expected: string,
): Promise<void> {
  const index = await readIndex(root, [from, to]);
  const before = sameEntries(index.get(from), entries) && sameEntries(index.get(to));
  const after = sameEntries(index.get(from)) && sameEntries(index.get(to), entries);
  const source = inspectPath(root, from);
  const destination = inspectPath(root, to);
  if (source.kind === "file" && destination.kind === "missing" && before) return;
  if (
    source.kind !== "missing" ||
    destination.kind !== "file" ||
    readWriteSource(root, to) !== expected ||
    (!before && !after)
  )
    throw new Error("Move paths or index changed; cannot safely reverse the move.");

  if (after && entries.length > 0) {
    try {
      await gitMove(root, to, from);
    } catch {
      // The inverse can also fail after completing; verify the outcome below.
    }
  } else renameSync(join(root, to), join(root, from));

  await assertMoveIndex(root, from, to, entries);
  assertMovePaths(root, from, to, expected);
}
