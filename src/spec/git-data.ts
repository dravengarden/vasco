// Bounded raw Git snapshot readers. All inspection uses the hardened runner.
import {
  gitReadOut,
  runReadOnlyGitBytes,
  type GitBytesResult,
  type GitRunOptions,
} from "../core/git.ts";
import { SPEC_BLOB_PATTERN, SPEC_CHANGE_ID_PATTERN } from "../dsl/spec-contracts.ts";
import { decodeSpecText } from "./digest.ts";

export interface TreeEntry {
  readonly path: string;
  readonly mode: string;
  readonly oid: string;
}

export type GitTree = ReadonlyMap<string, TreeEntry>;

function succeeded(result: GitBytesResult): boolean {
  return result.exitCode === 0 && !result.timedOut && !result.stdoutTruncated;
}

export async function readGit(
  root: string,
  args: readonly string[],
  options?: Omit<GitRunOptions, "cwd">,
): Promise<Uint8Array> {
  const result = await runReadOnlyGitBytes(args, {
    ...options,
    cwd: root,
    env: { ...options?.env, GIT_LITERAL_PATHSPECS: "1" },
  });
  if (!succeeded(result))
    throw new Error(
      `Git ${args[0] ?? "query"} failed or produced truncated output: ${result.stderr.trim()}`,
    );
  return result.stdout;
}

export async function gitText(
  root: string,
  args: readonly string[],
  options?: Omit<GitRunOptions, "cwd">,
): Promise<string> {
  return decodeSpecText(await readGit(root, args, options));
}

function nulRecords(text: string): string[] {
  if (text === "") return [];
  if (!text.endsWith("\0")) throw new Error("Expected NUL-terminated Git records.");
  return text.slice(0, -1).split("\0");
}

export async function resolveCommit(root: string, ref: string): Promise<string> {
  const oid = await gitReadOut(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  if (oid === null || !SPEC_BLOB_PATTERN.test(oid))
    throw new Error(`Cannot resolve Git commit ${ref}.`);
  return oid;
}

/** Undefined only for an unborn Git branch, never for a failed inspection. */
export async function headCommit(root: string): Promise<string | undefined> {
  const head = await gitReadOut(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    "HEAD^{commit}",
  ]);
  if (head !== null && SPEC_BLOB_PATTERN.test(head)) return head;
  const symbolic = await gitReadOut(root, ["symbolic-ref", "--quiet", "HEAD"]);
  if (symbolic !== null && symbolic.startsWith("refs/heads/")) {
    const result = await runReadOnlyGitBytes(["show-ref", "--exists", symbolic], { cwd: root });
    if (result.exitCode === 2 && !result.timedOut && !result.stdoutTruncated) return undefined;
  }
  throw new Error(
    "Cannot inspect HEAD; run this operation at a Git repository root with an intact HEAD.",
  );
}

export async function readTree(
  root: string,
  commit: string,
  paths: readonly string[] = [],
): Promise<GitTree> {
  const entries = new Map<string, TreeEntry>();
  const text = await gitText(root, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths]);
  for (const record of nulRecords(text)) {
    const tab = record.indexOf("\t");
    const header = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    const [mode, type, oid] = header;
    if (
      tab < 0 ||
      mode === undefined ||
      oid === undefined ||
      !SPEC_BLOB_PATTERN.test(oid) ||
      (type !== "blob" && type !== "commit")
    )
      throw new Error("Invalid Git tree entry.");
    entries.set(path, { path, mode, oid });
  }
  return entries;
}

export async function readTreeText(root: string, entry: TreeEntry): Promise<string> {
  if (entry.mode !== "100644" && entry.mode !== "100755")
    throw new Error(`Expected a regular Git blob at ${entry.path}.`);
  return gitText(root, ["cat-file", "blob", entry.oid]);
}

export async function commitParents(root: string, commit: string): Promise<readonly string[]> {
  const fields = (await gitText(root, ["rev-list", "--parents", "-n", "1", commit]))
    .trim()
    .split(" ");
  if (fields[0] !== commit || fields.some((field) => !SPEC_BLOB_PATTERN.test(field)))
    throw new Error("Invalid Git parent list.");
  return fields.slice(1);
}

function trailerFormat(key: string): string {
  return `%(trailers:key=${key},valueonly=true,unfold=true,separator=%x1f)`;
}

function trailerKeyFormat(key: string): string {
  return `%(trailers:key=${key},keyonly=true,separator=%x1f)`;
}

function trailerValues(text: string, keys: string): string[] {
  // Count keys as well as values to distinguish absence from an empty trailer
  // and fail closed if a value contains the reserved record delimiter.
  const count = keys === "" ? 0 : keys.split("\x1f").length;
  const values = count === 0 && text === "" ? [] : text.split("\x1f").map((value) => value.trim());
  if (values.length !== count) throw new Error("Malformed structured spec trailer values.");
  return values;
}

export interface ClosedChangeTrailer {
  readonly id: string;
  readonly commit: string;
}

async function changeTrailersByKey(
  root: string,
  head: string,
  key: "Vasco-Closed" | "Vasco-Dropped",
): Promise<readonly ClosedChangeTrailer[]> {
  const records = nulRecords(
    await gitText(root, [
      "log",
      "-z",
      "--no-notes",
      "--no-decorate",
      `--format=%H%x00${trailerFormat(key)}%x00${trailerKeyFormat(key)}`,
      head,
      "--",
    ]),
  );
  if (records.length % 3 !== 0) throw new Error("Invalid Git history trailer records.");
  const result: ClosedChangeTrailer[] = [];
  for (let i = 0; i < records.length; i += 3) {
    const commit = records[i] ?? "";
    if (!SPEC_BLOB_PATTERN.test(commit)) throw new Error("Invalid closure commit OID.");
    for (const id of trailerValues(records[i + 1] ?? "", records[i + 2] ?? "")) {
      if (SPEC_CHANGE_ID_PATTERN.test(id)) result.push({ id, commit });
    }
  }
  return result;
}

/** All valid-shaped Closed trailer records in the selected commit's ancestry. */
export async function closedChangeTrailers(
  root: string,
  head: string,
): Promise<readonly ClosedChangeTrailer[]> {
  return changeTrailersByKey(root, head, "Vasco-Closed");
}

/** All valid-shaped Dropped trailer records in the selected commit's ancestry. */
export async function droppedChangeTrailers(
  root: string,
  head: string,
): Promise<readonly ClosedChangeTrailer[]> {
  return changeTrailersByKey(root, head, "Vasco-Dropped");
}

/** Resolve merge-base between base and head, falling back to base if histories are disjoint. */
export async function mergeBaseCommit(root: string, base: string, head: string): Promise<string> {
  const oid = await gitReadOut(root, ["merge-base", "--end-of-options", base, head]);
  if (oid !== null && SPEC_BLOB_PATTERN.test(oid)) return oid;
  return base;
}

/** Repo-relative paths changed between two commits (two-tree diff, no renames). */
export async function changedRangePaths(
  root: string,
  fromCommit: string,
  toCommit: string,
): Promise<readonly string[]> {
  return nulRecords(
    await gitText(root, ["diff", "--name-only", "--no-renames", "-z", fromCommit, toCommit, "--"]),
  );
}

/** Compute raw Git Markdown blob OID without writing to the object database. */
export async function gitMarkdownBlob(root: string, text: string): Promise<string> {
  const stdin = new TextEncoder().encode(text);
  const oid = (await gitText(root, ["hash-object", "--no-filters", "--stdin"], { stdin })).trim();
  if (!SPEC_BLOB_PATTERN.test(oid)) throw new Error("Invalid Git Markdown blob OID.");
  return oid;
}

export async function worktreePaths(
  root: string,
  paths: readonly string[] = [],
  ignored = false,
): Promise<readonly string[]> {
  const records = nulRecords(
    await gitText(root, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      ...(ignored ? ["--ignored"] : []),
      "--",
      ...paths,
    ]),
  );
  return records.map((record) => {
    if (record.length < 4 || record[2] !== " ") throw new Error("Invalid Git status record.");
    return record.slice(3);
  });
}

export async function touchedSpecPaths(
  root: string,
  head: string | undefined,
  base?: string,
): Promise<readonly string[]> {
  const paths = new Set(await worktreePaths(root));
  if (head !== undefined && base !== undefined) {
    const baseOid = await resolveCommit(root, base);
    const changed = nulRecords(
      await gitText(root, [
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        `${baseOid}...${head}`,
        "--",
      ]),
    );
    for (const path of changed) paths.add(path);
  }
  return [...paths].toSorted();
}

export async function gitSourcePaths(root: string): Promise<readonly string[]> {
  return [
    ...new Set(
      nulRecords(
        await gitText(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
      ),
    ),
  ].toSorted();
}
