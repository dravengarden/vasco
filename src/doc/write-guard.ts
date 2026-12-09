// Write authorization for document operations only. SDD lifecycle operations
// retain their own checkpoint/delta rules; only their navigation edits use this.
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { hasDiagnosticErrors } from "../dsl/diagnostics.ts";
import { isSpecRepoPath, type SpecConfig } from "../dsl/spec-contracts.ts";
import { resolveSpecRepoRoot } from "../spec/bundle.ts";
import { canonicalRequirementHash, canonicalSpecDigest, decodeSpecText } from "../spec/digest.ts";
import {
  applyTextEdits,
  assertSnapshots,
  rollbackEdits,
  type FileEdit,
  type TextWrite,
} from "../spec/edits.ts";
import { readRepoText, repoEntry } from "../spec/filesystem.ts";
import { headCommit, readTree, readTreeText } from "../spec/git-data.ts";
import { parseSpecMarkdown } from "../spec/markdown.ts";
import {
  changeDirectoryId,
  pathWithin,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "../spec/paths.ts";
import { parseChangeSpec, parseSpecConfig } from "../spec/pure.ts";
import { isSpecSetPath } from "./graph.ts";

export class WriteConflict extends Error {
  readonly path: string;
  readonly code: string;

  constructor(path: string, code: string, message: string) {
    super(message);
    this.name = "WriteConflict";
    this.path = path;
    this.code = code;
  }
}

/** Strict path inspection for both planning and the eventual snapshot check. */
export function readWriteSource(root: string, path: string): string | undefined {
  try {
    return readRepoText(root, path);
  } catch (error) {
    throw new WriteConflict(path, "DOC_WRITE_PATH", (error as Error).message);
  }
}

function checkedConfig(source: string | undefined, path: string): SpecConfig {
  const parsed = parseSpecConfig(source);
  // Unlike read-only exploration, a writer cannot safely fall back to the
  // default protection set when a configured path registration is unreadable.
  if (hasDiagnosticErrors(parsed.diagnostics))
    throw new WriteConflict(
      path,
      "DOC_WRITE_CONFIG",
      "Cannot establish the Spec Set from an invalid config.",
    );
  return parsed.config;
}

function requirementHashes(path: string, text: string): string {
  const parsed = parseSpecMarkdown(path, text, "living");
  if (hasDiagnosticErrors(parsed.diagnostics))
    throw new WriteConflict(
      path,
      "DOC_WRITE_REQUIREMENTS",
      "Cannot verify malformed normative Markdown.",
    );
  // Keep order and multiplicity as well as IDs and hashes. A normalization
  // must not introduce, delete, hide, reorder or modify a requirement block.
  return JSON.stringify(
    parsed.requirements.map((block) => [block.id, canonicalRequirementHash(block.markdown)]),
  );
}

/** Inspect actual package directories (including untracked/ignored ones),
 * not just successful entries in a best-effort document graph. */
function approvedDigests(
  root: string,
  config: SpecConfig,
  overlay: ReadonlyMap<string, string | undefined> = new Map(),
): ReadonlyMap<string, string> {
  const digests = new Map<string, string>();
  const entry = repoEntry(root, SPEC_CHANGES_DIR);
  if (entry === undefined) return digests;
  if (!entry.isDirectory()) throw new Error("Expected a regular change package directory.");
  const read = (path: string) => (overlay.has(path) ? overlay.get(path) : readRepoText(root, path));
  for (const child of readdirSync(join(root, SPEC_CHANGES_DIR), { withFileTypes: true })) {
    const dir = SPEC_CHANGES_DIR + "/" + child.name;
    if (child.isFile() && child.name === ".gitkeep") continue;
    if (!child.isDirectory() || changeDirectoryId(dir) === undefined)
      throw new Error(`Cannot inspect change package ${dir}.`);
    const parsed = parseChangeSpec(dir, read(dir + "/spec.md"), read(dir + "/spec.ts"), config);
    if (parsed.change === undefined) throw new Error(`Cannot inspect change approval in ${dir}.`);
    const change = parsed.change;
    // Include stale/amended receipts too: preserve the current canonical
    // digest, not just packages whose receipt still matches that digest.
    if (change.meta.approved !== undefined)
      digests.set(dir, canonicalSpecDigest(change.text, change.meta));
  }
  return digests;
}

type ApprovalSnapshot =
  | { readonly digests: ReadonlyMap<string, string> }
  | { readonly error: string };

export interface WriteGuard {
  readonly headConfig: SpecConfig;
  readonly workingConfig: SpecConfig;
  isProtected(path: string): boolean;
  /** Recheck the pinned Git/config boundary after asynchronous planning. */
  assertCurrent(): Promise<void>;
  /** Check an entire transaction, or call separately per file for best-effort fix.
   * Call after assertCurrent and immediately before snapshot-checked writes. */
  assertSafe(edits: readonly FileEdit[]): void;
  /** Apply a verified transaction and check approvals again against disk
   * when it contains editorial writes. Lifecycle callers with their own
   * transaction instead use assertSafe on just the navigation edit. */
  apply(edits: readonly TextWrite[]): void;
}

/** Protected writes are opt-in at guard creation, so their approval snapshot
 * is captured before planning. Failure to establish that snapshot prevents
 * protected writes only, not unrelated ordinary documentation edits. */
export async function loadWriteGuard(root: string, includeProtected = false): Promise<WriteGuard> {
  root = realpathSync(root);
  if (root !== (await resolveSpecRepoRoot(root)))
    throw new WriteConflict(".", "DOC_WRITE_PATH", "Write guard requires the repository root.");
  const head = await headCommit(root);
  const headEntry =
    head === undefined
      ? undefined
      : (await readTree(root, head, [SPEC_CONFIG_PATH])).get(SPEC_CONFIG_PATH);
  const headSource = headEntry === undefined ? undefined : await readTreeText(root, headEntry);
  const headConfig = checkedConfig(headSource, "HEAD:" + SPEC_CONFIG_PATH);
  const workingSource = readWriteSource(root, SPEC_CONFIG_PATH);
  const workingConfig = checkedConfig(workingSource, SPEC_CONFIG_PATH);

  let approvals: ApprovalSnapshot | undefined;
  if (includeProtected) {
    try {
      approvals = { digests: approvedDigests(root, workingConfig) };
    } catch (error) {
      approvals = { error: (error as Error).message };
    }
  }
  const isProtected = (path: string) => isSpecSetPath(path, headConfig, workingConfig);
  const assertConfig = () => {
    if (readWriteSource(root, SPEC_CONFIG_PATH) !== workingSource)
      throw new WriteConflict(
        SPEC_CONFIG_PATH,
        "DOC_WRITE_CONFIG",
        "Spec config changed during planning; re-run the operation.",
      );
  };

  function assertApprovals(
    protectedPath: string,
    overlay?: ReadonlyMap<string, string | undefined>,
  ): void {
    try {
      if (approvals === undefined) throw new Error("No approval snapshot.");
      if ("error" in approvals) throw new Error(approvals.error);
      const projected = approvedDigests(root, workingConfig, overlay);
      if (
        projected.size !== approvals.digests.size ||
        [...approvals.digests].some(([dir, digest]) => projected.get(dir) !== digest)
      )
        throw new Error("An existing approved package's canonical digest would not be preserved.");
    } catch (error) {
      throw new WriteConflict(protectedPath, "DOC_WRITE_APPROVALS", (error as Error).message);
    }
  }

  function assertSafe(edits: readonly FileEdit[]): string | undefined {
    assertConfig();
    const overlay = new Map<string, string | undefined>();
    let protectedPath: string | undefined;
    for (const edit of edits) {
      const { path, before, after } = edit;
      if (!isSpecRepoPath(path) || overlay.has(path))
        throw new WriteConflict(
          path,
          "DOC_WRITE_PATH",
          "Expected unique, clean repository-relative edit paths.",
        );
      if (
        path === SPEC_CONFIG_PATH ||
        path.endsWith("/spec.ts") ||
        path === "spec.ts" ||
        pathWithin(path, SPEC_CHANGES_DIR)
      )
        throw new WriteConflict(
          path,
          "DOC_WRITE_PROTECTED",
          "Document operations cannot edit change packages or spec metadata.",
        );
      if (isProtected(path)) {
        if (!includeProtected || before === undefined || after === undefined)
          throw new WriteConflict(
            path,
            "DOC_WRITE_PROTECTED",
            "Living Spec writes require explicit editorial opt-in.",
          );
        if (requirementHashes(path, before) !== requirementHashes(path, after))
          throw new WriteConflict(
            path,
            "DOC_WRITE_REQUIREMENTS",
            "Edit would change canonical requirement blocks.",
          );
        protectedPath = path;
      }
      try {
        if (after !== undefined) decodeSpecText(after);
      } catch (error) {
        throw new WriteConflict(path, "DOC_WRITE_PATH", (error as Error).message);
      }
      overlay.set(path, after);
      // Reject symlinks, non-regular files, and changed/missing snapshots,
      // including when checking a proposed creation during a dry run.
      try {
        assertSnapshots(root, [edit]);
      } catch (error) {
        throw new WriteConflict(path, "DOC_WRITE_PATH", (error as Error).message);
      }
    }
    if (protectedPath !== undefined) assertApprovals(protectedPath, overlay);
    return protectedPath;
  }

  return {
    headConfig,
    workingConfig,
    isProtected,
    async assertCurrent() {
      if ((await headCommit(root)) !== head)
        throw new WriteConflict(
          "HEAD",
          "DOC_WRITE_CONFIG",
          "HEAD changed during planning; re-run the operation.",
        );
      assertConfig();
    },
    assertSafe,
    apply(edits) {
      const protectedPath = assertSafe(edits);
      const applied = applyTextEdits(root, edits);
      try {
        if (protectedPath !== undefined) {
          assertConfig();
          assertSnapshots(
            root,
            applied.map((edit) => ({ ...edit, before: edit.after })),
          );
          assertApprovals(protectedPath);
        }
      } catch (error) {
        rollbackEdits(root, applied);
        throw error;
      }
    },
  };
}
