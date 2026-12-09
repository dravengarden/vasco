// Write authorization for document operations only. SDD lifecycle operations
// retain their own checkpoint/delta rules; only their navigation edits use this.
import { readdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { hasDiagnosticErrors } from "../dsl/diagnostics.ts";
import { isSpecRepoPath, type SpecConfig } from "../dsl/spec-contracts.ts";
import { resolveSpecRepoRoot } from "../spec/bundle.ts";
import { canonicalRequirementHash, canonicalSpecDigest, decodeSpecText } from "../spec/digest.ts";
import {
  applyTextEdits,
  assertSnapshots,
  rollbackEdits,
  type FileEdit,
  type TextEdit,
  type TextWrite,
} from "../spec/edits.ts";
import { readRepoText, repoEntry } from "../spec/filesystem.ts";
import { headCommit, readTree, readTreeText } from "../spec/git-data.ts";
import { parseSpecMarkdown } from "../spec/markdown.ts";
import type { ChangePackage } from "../spec/model.ts";
import {
  changeDirectoryId,
  pathWithin,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "../spec/paths.ts";
import { parseChangeSpec, parseSpecConfig } from "../spec/pure.ts";
import { rewriteTemplatePaths } from "./contract-paths.ts";
import { isMarkdownPath, isSpecSetPath } from "./graph.ts";
import type { LineSpan } from "./scanner.ts";

export class WriteConflict extends Error {
  readonly path: string;
  readonly code: string;
  readonly line: number | undefined;

  constructor(path: string, code: string, message: string, line?: number) {
    super(message);
    this.name = "WriteConflict";
    this.path = path;
    this.code = code;
    this.line = line;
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
function readChangePackages(
  root: string,
  config: SpecConfig,
  overlay: ReadonlyMap<string, string | undefined> = new Map(),
): readonly ChangePackage[] {
  const changes: ChangePackage[] = [];
  const entry = repoEntry(root, SPEC_CHANGES_DIR);
  if (entry === undefined) return changes;
  if (!entry.isDirectory()) throw new Error("Expected a regular change package directory.");
  const read = (path: string) => (overlay.has(path) ? overlay.get(path) : readRepoText(root, path));
  for (const child of readdirSync(join(root, SPEC_CHANGES_DIR), { withFileTypes: true }).toSorted(
    (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  )) {
    const dir = SPEC_CHANGES_DIR + "/" + child.name;
    if (child.isFile() && child.name === ".gitkeep") continue;
    if (!child.isDirectory() || changeDirectoryId(dir) === undefined)
      throw new Error(`Cannot inspect change package ${dir}.`);
    const parsed = parseChangeSpec(dir, read(dir + "/spec.md"), read(dir + "/spec.ts"), config);
    if (parsed.change === undefined)
      throw new WriteConflict(
        dir + "/spec.ts",
        "DOC_WRITE_APPROVALS",
        `Cannot inspect active change targets, refs and approval in ${dir}.`,
      );
    changes.push(parsed.change);
  }
  return changes;
}

function approvalDigests(changes: readonly ChangePackage[]): ReadonlyMap<string, string> {
  const digests = new Map<string, string>();
  for (const change of changes) {
    // Include stale/amended receipts too: preserve the current canonical
    // digest, not just packages whose receipt still matches that digest.
    if (change.meta.approved !== undefined)
      digests.set(change.dir, canonicalSpecDigest(change.text, change.meta));
  }
  return digests;
}

function approvedDigests(
  root: string,
  config: SpecConfig,
  overlay?: ReadonlyMap<string, string | undefined>,
): ReadonlyMap<string, string> {
  return approvalDigests(readChangePackages(root, config, overlay));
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

async function loadBoundary(root: string) {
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

  const isProtected = (path: string) => isSpecSetPath(path, headConfig, workingConfig);
  const assertConfig = (expected = workingSource) => {
    if (readWriteSource(root, SPEC_CONFIG_PATH) !== expected)
      throw new WriteConflict(
        SPEC_CONFIG_PATH,
        "DOC_WRITE_CONFIG",
        "Spec config changed during planning; re-run the operation.",
      );
  };
  const assertHead = async () => {
    if ((await headCommit(root)) !== head)
      throw new WriteConflict(
        "HEAD",
        "DOC_WRITE_CONFIG",
        "HEAD changed during planning; re-run the operation.",
      );
  };
  return {
    root,
    head,
    headConfig,
    workingConfig,
    workingSource,
    isProtected,
    assertConfig,
    assertHead,
    async assertCurrent() {
      await assertHead();
      assertConfig();
    },
  };
}

/** Protected writes are opt-in at guard creation, so their approval snapshot
 * is captured before planning. Failure to establish that snapshot prevents
 * protected writes only, not unrelated ordinary documentation edits. */
export async function loadWriteGuard(root: string, includeProtected = false): Promise<WriteGuard> {
  const boundary = await loadBoundary(root);
  const { headConfig, workingConfig, isProtected, assertConfig } = boundary;
  root = boundary.root;
  let approvals: ApprovalSnapshot | undefined;
  if (includeProtected) {
    try {
      approvals = { digests: approvedDigests(root, workingConfig) };
    } catch (error) {
      approvals = { error: (error as Error).message };
    }
  }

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
    assertCurrent: boundary.assertCurrent,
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

// The move's authority is deliberately narrower than a general "include
// protected" switch. It can rebase navigation in a Draft or Living Spec
// prose and change named template path tokens, but never move a Spec Set
// member, edit approved package evidence or regenerate a protected INDEX.
export async function loadMoveWriteGuard(root: string, from: string, to: string) {
  const boundary = await loadBoundary(root);
  root = boundary.root;
  const { workingConfig, workingSource, isProtected } = boundary;
  const packages = readChangePackages(root, workingConfig);
  const approvals = approvalDigests(packages);
  const scopeConflicts: WriteConflict[] = [];
  for (const path of [from, to])
    if (pathWithin(path, "specs") || isProtected(path))
      scopeConflicts.push(
        new WriteConflict(
          path,
          "DOC_MOVE_SPEC_SET",
          "Cannot move a document into or out of the Spec Set or specs/.",
        ),
      );
  for (const change of packages) {
    const stem = basename(from).replace(/\.md$/, "");
    for (const field of ["targets", "refs"] as const)
      if (
        change.meta[field]?.some(
          (ref) =>
            ref === from ||
            (field === "refs" &&
              ref.startsWith("adr-") &&
              (stem === ref || stem.startsWith(ref + "-"))),
        )
      )
        scopeConflicts.push(
          new WriteConflict(
            change.metadataPath,
            "DOC_MOVE_CHANGE_REFERENCE",
            `Active change ${change.meta.id} names the source in ${field}.`,
          ),
        );
  }

  let configEdit: TextEdit | undefined;
  if (workingSource !== undefined && scopeConflicts.length === 0) {
    try {
      const after = rewriteTemplatePaths(workingSource, workingConfig, from, to);
      if (after !== workingSource)
        configEdit = { path: SPEC_CONFIG_PATH, before: workingSource, after };
    } catch (error) {
      scopeConflicts.push(
        new WriteConflict(SPEC_CONFIG_PATH, "DOC_MOVE_CONTRACT", (error as Error).message),
      );
    }
  }
  const projectedConfig =
    configEdit === undefined ? workingConfig : checkedConfig(configEdit.after, SPEC_CONFIG_PATH);
  const packageAt = (path: string) => packages.find((change) => pathWithin(path, change.dir));

  // Active package directories are authoritative even if excluded from Git's
  // ordinary documentation inventory. Do not miss ignored approval evidence.
  function packagePaths(): readonly string[] {
    const files: string[] = [];
    function walk(dir: string): void {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = dir + "/" + entry.name;
        if (!isSpecRepoPath(path)) continue;
        if (entry.isDirectory()) walk(path);
        else if (entry.isSymbolicLink() || (entry.isFile() && isMarkdownPath(path)))
          files.push(path);
      }
    }
    for (const change of packages) {
      if (!repoEntry(root, change.dir)?.isDirectory())
        throw new WriteConflict(
          change.dir,
          "DOC_WRITE_APPROVALS",
          "Active change directory changed during planning.",
        );
      walk(change.dir);
    }
    return files.toSorted();
  }

  function inboundConflicts(
    path: string,
    source: string,
    inbound: readonly LineSpan[],
  ): readonly WriteConflict[] {
    if (inbound.length === 0) return [];
    const change = packageAt(path);
    if (change?.meta.approved !== undefined)
      return inbound.map(
        (link) =>
          new WriteConflict(
            path,
            "DOC_MOVE_APPROVED_LINK",
            "Inbound link is in a change package with an approval record.",
            link.startLine,
          ),
      );
    if (change !== undefined || !isProtected(path)) return [];
    const { requirements } = parseSpecMarkdown(path, source, "living");
    return inbound.flatMap((link) =>
      requirements.some((block) => link.startLine <= block.endLine && link.endLine >= block.line)
        ? [
            new WriteConflict(
              path,
              "DOC_MOVE_REQUIREMENT_LINK",
              "Inbound link is inside a Living Spec requirement block.",
              link.startLine,
            ),
          ]
        : [],
    );
  }

  // Compare complete package identities/metadata and canonical Markdown to
  // the pinned snapshot. Only explicitly planned Draft Markdown may differ.
  // Re-use canonicalSpecDigest as the approval invariant, not raw equality to
  // the receipt (Amended packages also have to remain exactly as they were).
  function assertPackages(edits: readonly TextEdit[], applied: boolean): void {
    const overlay = new Map(edits.map((edit) => [edit.path, edit.after]));
    try {
      const actual = readChangePackages(root, applied ? projectedConfig : workingConfig);
      if (
        actual.length !== packages.length ||
        packages.some((change, i) => {
          const current = actual[i];
          return (
            current?.dir !== change.dir ||
            current.metadataText !== change.metadataText ||
            current.text !==
              (applied ? (overlay.get(change.markdownPath) ?? change.text) : change.text)
          );
        })
      )
        throw new Error("Active change packages changed since inspection.");
      const projected = applied ? actual : readChangePackages(root, projectedConfig, overlay);
      const digests = approvalDigests(projected);
      if (
        digests.size !== approvals.size ||
        [...approvals].some(([dir, digest]) => digests.get(dir) !== digest)
      )
        throw new Error("An existing approved package's canonical digest would not be preserved.");
    } catch (error) {
      throw new WriteConflict(SPEC_CHANGES_DIR, "DOC_WRITE_APPROVALS", (error as Error).message);
    }
  }

  function assertSafe(edits: readonly TextEdit[]): void {
    if (scopeConflicts[0] !== undefined) throw scopeConflicts[0];
    boundary.assertConfig();
    const paths = new Set<string>();
    for (const edit of edits) {
      const { path, before, after } = edit;
      if (!isSpecRepoPath(path) || paths.has(path))
        throw new WriteConflict(
          path,
          "DOC_WRITE_PATH",
          "Expected unique repository-relative edit paths.",
        );
      paths.add(path);
      if (path === SPEC_CONFIG_PATH) {
        if (configEdit?.before !== before || configEdit.after !== after)
          throw new WriteConflict(
            path,
            "DOC_MOVE_CONTRACT",
            "Only the planned template path tokens may change.",
          );
      } else if (!isMarkdownPath(path)) {
        throw new WriteConflict(
          path,
          "DOC_WRITE_PROTECTED",
          "Document moves may not edit source or spec metadata.",
        );
      } else {
        const change = packageAt(path);
        if (isProtected(path) && basename(path) === "INDEX.md")
          throw new WriteConflict(
            path,
            "DOC_WRITE_PROTECTED",
            "Cannot edit an INDEX in the Spec Set.",
          );
        if (pathWithin(path, SPEC_CHANGES_DIR)) {
          if (change === undefined || change.meta.approved !== undefined)
            throw new WriteConflict(
              path,
              "DOC_WRITE_PROTECTED",
              "Only Draft package Markdown may be edited.",
            );
        } else if (isProtected(path)) {
          if (requirementHashes(path, before) !== requirementHashes(path, after))
            throw new WriteConflict(
              path,
              "DOC_WRITE_REQUIREMENTS",
              "Edit would change canonical requirement blocks.",
            );
        }
      }
      decodeSpecText(after);
      try {
        assertSnapshots(root, [edit]);
      } catch (error) {
        throw new WriteConflict(path, "DOC_WRITE_PATH", (error as Error).message);
      }
    }
    if (configEdit !== undefined && !paths.has(SPEC_CONFIG_PATH))
      throw new WriteConflict(
        SPEC_CONFIG_PATH,
        "DOC_MOVE_CONTRACT",
        "Missing required template path edits.",
      );
    assertPackages(edits, false);
  }

  return {
    headConfig: boundary.headConfig,
    workingConfig,
    projectedConfig,
    isProtected,
    scopeConflicts,
    configEdit,
    packagePaths,
    inboundConflicts,
    assertSafe,
    assertCurrent: boundary.assertCurrent,
    async assertApplied(edits: readonly TextEdit[]) {
      await boundary.assertHead();
      boundary.assertConfig(configEdit?.after ?? workingSource);
      assertPackages(edits, true);
    },
    // The plan digest binds the policy inputs, not just the edit summaries.
    policySnapshot: JSON.stringify([
      boundary.head,
      workingSource,
      packages.map((change) => [change.dir, change.metadataText, change.text]),
    ]),
  };
}
