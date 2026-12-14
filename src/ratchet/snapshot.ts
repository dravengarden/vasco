// Read-only tree-addressed Git snapshots (`commit` and `staged`) for ratchets.
// Never writes `.git/objects`, never takes an index lock, and never reads untracked files.

import { createHash } from "node:crypto";
import { gitReadOut, runReadOnlyGitBytes } from "../core/git.ts";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { RATCHET_TREE_OID_PATTERN } from "../dsl/ratchet-contracts.ts";
import { decodeSpecText } from "../spec/digest.ts";
import { gitText, headCommit, readTree, resolveCommit, type TreeEntry } from "../spec/git-data.ts";

export type RatchetSnapshotKind = "commit" | "staged";
export type GitHashAlgorithm = "sha1" | "sha256";

export interface RatchetSnapshot {
  readonly kind: RatchetSnapshotKind;
  readonly treeOid: string;
  readonly commitOid?: string;
  readonly hashAlgorithm: GitHashAlgorithm;
  readonly entries: ReadonlyMap<string, TreeEntry>;
}

export class RatchetSnapshotError extends Error {
  readonly diagnostic: Diagnostic;

  constructor(diagnostic: Diagnostic) {
    super(diagnostic.message);
    this.name = "RatchetSnapshotError";
    this.diagnostic = diagnostic;
  }
}

const UTF8_ENCODER = new TextEncoder();

interface TreeNode {
  readonly files: Map<string, { readonly mode: string; readonly oidHex: string }>;
  readonly dirs: Map<string, TreeNode>;
}

function emptyNode(): TreeNode {
  return { files: new Map(), dirs: new Map() };
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

interface EncodedTreeEntry {
  readonly nameBytes: Uint8Array;
  readonly isDir: boolean;
  readonly mode: string;
  readonly oidBytes: Uint8Array;
}

function compareGitTreeEntries(a: EncodedTreeEntry, b: EncodedTreeEntry): number {
  const minLen = Math.min(a.nameBytes.length, b.nameBytes.length);
  for (let i = 0; i < minLen; i++) {
    const diff = (a.nameBytes[i] ?? 0) - (b.nameBytes[i] ?? 0);
    if (diff !== 0) return diff;
  }
  const aNext = a.nameBytes.length > minLen ? (a.nameBytes[minLen] ?? 0) : a.isDir ? 0x2f : 0;
  const bNext = b.nameBytes.length > minLen ? (b.nameBytes[minLen] ?? 0) : b.isDir ? 0x2f : 0;
  return aNext - bNext;
}

function hashTreeNode(node: TreeNode, algorithm: GitHashAlgorithm): Uint8Array {
  const children: EncodedTreeEntry[] = [];
  for (const [name, file] of node.files) {
    children.push({
      nameBytes: UTF8_ENCODER.encode(name),
      isDir: false,
      mode: file.mode.replace(/^0+/, "") || "0",
      oidBytes: hexToBytes(file.oidHex),
    });
  }
  for (const [name, child] of node.dirs) {
    children.push({
      nameBytes: UTF8_ENCODER.encode(name),
      isDir: true,
      mode: "40000",
      oidBytes: hashTreeNode(child, algorithm),
    });
  }
  children.sort(compareGitTreeEntries);

  let bodyLength = 0;
  const parts: Uint8Array[] = [];
  for (const child of children) {
    const modePrefix = UTF8_ENCODER.encode(`${child.mode} `);
    const entryLength = modePrefix.length + child.nameBytes.length + 1 + child.oidBytes.length;
    const buf = new Uint8Array(entryLength);
    let offset = 0;
    buf.set(modePrefix, offset);
    offset += modePrefix.length;
    buf.set(child.nameBytes, offset);
    offset += child.nameBytes.length;
    buf[offset] = 0;
    offset += 1;
    buf.set(child.oidBytes, offset);
    parts.push(buf);
    bodyLength += entryLength;
  }

  const hash = createHash(algorithm);
  hash.update(`tree ${bodyLength}\0`);
  for (const part of parts) hash.update(part);
  return hash.digest();
}

/**
 * Compute the exact Git tree OID for a flat set of index entries in pure TypeScript,
 * matching `git write-tree` for both SHA-1 and SHA-256 repositories without writing
 * to `.git/objects` or locking the index.
 */
export function computeGitTreeOid(
  entries: Iterable<TreeEntry>,
  algorithm: GitHashAlgorithm,
): string {
  const root = emptyNode();
  const expectedHexLen = algorithm === "sha256" ? 64 : 40;
  for (const entry of entries) {
    if (entry.oid.length !== expectedHexLen) {
      throw new Error(
        `Entry OID length mismatch for ${algorithm} repository at ${entry.path}: ${entry.oid}`,
      );
    }
    const segments = entry.path.split("/");
    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i] ?? "";
      let next = current.dirs.get(seg);
      if (next === undefined) {
        next = emptyNode();
        current.dirs.set(seg, next);
      }
      current = next;
    }
    const leaf = segments[segments.length - 1] ?? "";
    current.files.set(leaf, { mode: entry.mode, oidHex: entry.oid });
  }
  return bytesToHex(hashTreeNode(root, algorithm));
}

export async function repoHashAlgorithm(root: string): Promise<GitHashAlgorithm> {
  const format = await gitReadOut(root, ["rev-parse", "--show-object-format"]);
  if (format === "sha256") return "sha256";
  if (format === "sha1") return "sha1";
  throw new RatchetSnapshotError(
    createDiagnostic({
      code: "RATCHET_GIT_ERROR",
      file: "<git>",
      message: "Could not determine the repository Git object hash format.",
      fix: "Run this command inside an intact Git repository.",
    }),
  );
}

/** Load a read-only commit tree snapshot for an explicit commit OID or ref. */
export async function loadCommitSnapshot(root: string, ref = "HEAD"): Promise<RatchetSnapshot> {
  let commitOid: string;
  if (ref === "HEAD") {
    const head = await headCommit(root);
    if (head === undefined) {
      throw new RatchetSnapshotError(
        createDiagnostic({
          code: "RATCHET_UNBORN_HEAD",
          file: "<git>",
          message: "Cannot evaluate a commit snapshot on an unborn branch with no commits.",
          fix: "Create an initial commit or evaluate the staged index with `--snapshot=staged`.",
        }),
      );
    }
    commitOid = head;
  } else {
    try {
      commitOid = await resolveCommit(root, ref);
    } catch {
      throw new RatchetSnapshotError(
        createDiagnostic({
          code: "RATCHET_INVALID_BASE",
          file: "<git>",
          message: `Cannot resolve Git commit ref ${JSON.stringify(ref)}.`,
          fix: "Pass a valid commit-ish ref to `--base=<ref>`.",
        }),
      );
    }
  }

  const treeOid = await gitReadOut(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${commitOid}^{tree}`,
  ]);
  if (treeOid === null || !RATCHET_TREE_OID_PATTERN.test(treeOid)) {
    throw new RatchetSnapshotError(
      createDiagnostic({
        code: "RATCHET_GIT_ERROR",
        file: "<git>",
        message: `Cannot resolve tree OID for commit ${commitOid}.`,
        fix: "Verify repository integrity and retry.",
      }),
    );
  }
  const hashAlgorithm: GitHashAlgorithm = treeOid.length === 64 ? "sha256" : "sha1";
  const entries = await readTree(root, commitOid);
  return {
    kind: "commit",
    treeOid,
    commitOid,
    hashAlgorithm,
    entries,
  };
}

function nulRecords(text: string): string[] {
  if (text === "") return [];
  if (!text.endsWith("\0")) throw new Error("Expected NUL-terminated Git index records.");
  return text.slice(0, -1).split("\0");
}

/** Load a read-only staged index snapshot and compute its exact Git tree OID in pure TypeScript. */
export async function loadStagedSnapshot(root: string): Promise<RatchetSnapshot> {
  const hashAlgorithm = await repoHashAlgorithm(root);
  const result = await runReadOnlyGitBytes(["ls-files", "--stage", "-z"], {
    cwd: root,
    env: { GIT_LITERAL_PATHSPECS: "1" },
  });
  if (result.exitCode !== 0 || result.timedOut || result.stdoutTruncated) {
    throw new RatchetSnapshotError(
      createDiagnostic({
        code: "RATCHET_GIT_ERROR",
        file: "<git>",
        message: `Could not read staged Git index: ${result.stderr.trim() || "git ls-files failed"}`,
        fix: "Ensure the repository index is intact and readable.",
      }),
    );
  }
  let text: string;
  try {
    text = decodeSpecText(result.stdout);
  } catch {
    throw new RatchetSnapshotError(
      createDiagnostic({
        code: "RATCHET_NON_UTF8_PATH",
        file: "<git>",
        message: "Git index contains a non-UTF-8 file path.",
        fix: "Rename non-UTF-8 staged paths to valid UTF-8 POSIX paths.",
      }),
    );
  }

  const entries = new Map<string, TreeEntry>();
  const conflicts: string[] = [];
  for (const record of nulRecords(text)) {
    const tab = record.indexOf("\t");
    if (tab < 0) {
      throw new RatchetSnapshotError(
        createDiagnostic({
          code: "RATCHET_GIT_ERROR",
          file: "<git>",
          message: "Malformed Git index stage record.",
          fix: "Check Git index integrity.",
        }),
      );
    }
    const header = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    const [mode, oid, stage] = header;
    if (
      mode === undefined ||
      oid === undefined ||
      stage === undefined ||
      !RATCHET_TREE_OID_PATTERN.test(oid)
    ) {
      throw new RatchetSnapshotError(
        createDiagnostic({
          code: "RATCHET_GIT_ERROR",
          file: "<git>",
          message: `Malformed Git index entry at ${path}.`,
          fix: "Check Git index integrity.",
        }),
      );
    }
    if (stage !== "0") {
      conflicts.push(path);
      continue;
    }
    entries.set(path, { path, mode, oid });
  }

  if (conflicts.length > 0) {
    const uniqueConflicts = [...new Set(conflicts)].toSorted();
    throw new RatchetSnapshotError(
      createDiagnostic({
        code: "RATCHET_STAGED_CONFLICT",
        file: uniqueConflicts[0] ?? "<git>",
        message: `Staged index contains unmerged conflict entries (${uniqueConflicts.join(", ")}).`,
        fix: "Resolve and stage all merge conflicts before evaluating ratchets.",
      }),
    );
  }

  const treeOid = computeGitTreeOid(entries.values(), hashAlgorithm);
  return {
    kind: "staged",
    treeOid,
    hashAlgorithm,
    entries,
  };
}

export async function loadRatchetSnapshot(
  root: string,
  kind: RatchetSnapshotKind,
): Promise<RatchetSnapshot> {
  return kind === "staged" ? loadStagedSnapshot(root) : loadCommitSnapshot(root, "HEAD");
}

export function isRegularBlob(entry: TreeEntry): boolean {
  return entry.mode === "100644" || entry.mode === "100755";
}

/** Cached read-only blob text reader for a snapshot. */
export class SnapshotBlobReader {
  private readonly root: string;
  private readonly snapshot: RatchetSnapshot;
  private readonly textCache = new Map<string, string>();

  constructor(root: string, snapshot: RatchetSnapshot) {
    this.root = root;
    this.snapshot = snapshot;
  }

  entry(path: string): TreeEntry | undefined {
    return this.snapshot.entries.get(path);
  }

  regularPaths(): readonly string[] {
    const paths: string[] = [];
    for (const entry of this.snapshot.entries.values()) {
      if (isRegularBlob(entry)) paths.push(entry.path);
    }
    return paths.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  async readText(path: string): Promise<string> {
    const entry = this.snapshot.entries.get(path);
    if (entry === undefined) throw new Error(`Missing blob in snapshot: ${path}`);
    if (!isRegularBlob(entry))
      throw new Error(`Expected a regular Git blob at ${path} (mode ${entry.mode}).`);
    const cached = this.textCache.get(entry.oid);
    if (cached !== undefined) return cached;
    const text = await gitText(this.root, ["cat-file", "blob", entry.oid]);
    this.textCache.set(entry.oid, text);
    return text;
  }
}
