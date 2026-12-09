// Non-Spec Docs V1: plan a byte-surgical rename against a pinned repository
// snapshot, then apply the move and all navigation edits as one transaction.
import { createHash } from "node:crypto";
import { basename, dirname, relative } from "node:path";
import { createDiagnostic, sortDiagnostics, type Diagnostic } from "../dsl/diagnostics.ts";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import { applyTextEdits, rollbackEdits, type TextEdit } from "../spec/edits.ts";
import { encodeLinkPath, refreshManagedIndex } from "./auto-index.ts";
import { replaceSlices, type Replacement } from "./contract-paths.ts";
import { isDurableSpecPath, isMarkdownPath, localDestination } from "./graph.ts";
import { decodeDestination, destinationPathEnd } from "./inline.ts";
import {
  assertMoveIndex,
  assertMovePaths,
  cleanupMoveParents,
  createMoveParents,
  grepMentions,
  inspectPath,
  moveFile,
  moveInventory,
  rollbackMove,
  type MoveInventory,
} from "./move-files.ts";
import { scanMarkdown, type MarkdownDestination } from "./scanner.ts";
import { loadMoveWriteGuard, readWriteSource, WriteConflict } from "./write-guard.ts";

type Action = "links" | "template" | "index";
interface MoveEdit extends TextEdit {
  readonly actions: readonly Action[];
}

interface MoveSummary {
  readonly from: string;
  readonly to: string;
  readonly method: "git mv" | "rename" | null;
  readonly before_sha256: string | null;
  readonly after_sha256: string | null;
}

interface Mention {
  readonly file: string;
  readonly line?: number;
}

interface PlanSummary {
  readonly move: MoveSummary;
  readonly edits: readonly {
    readonly path: string;
    readonly actions: readonly Action[];
    readonly before_sha256: string;
    readonly after_sha256: string;
  }[];
  readonly indexUpdates: readonly string[];
  readonly unrewrittenMentions: readonly Mention[];
  readonly editorialTrailerHint: string | null;
  readonly conflicts: readonly Diagnostic[];
  readonly plan_digest: string;
}

export interface DocMoveResult extends PlanSummary {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly error_class?: "conflict";
}

export interface MoveOptions {
  readonly dryRun?: boolean;
  readonly planDigest?: string;
}

const EDITORIAL_HINT =
  "Vasco-Editorial: Update Living Spec navigation without changing requirements";

function sha256(text: string): string {
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}

function conflict(error: unknown, file: string, code = "DOC_MOVE_ERROR"): Diagnostic {
  return createDiagnostic({
    code: error instanceof WriteConflict ? error.code : code,
    file: error instanceof WriteConflict ? error.path : file,
    ...(error instanceof WriteConflict && error.line !== undefined ? { line: error.line } : {}),
    message: (error as Error).message,
    fix: "Resolve the conflicting path or change, then re-run doc mv --dry-run.",
  });
}

function uniqueConflicts(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return sortDiagnostics([...new Map(diagnostics.map((d) => [JSON.stringify(d), d])).values()]);
}

function validPath(path: string): boolean {
  return (
    isSpecRepoPath(path) &&
    isMarkdownPath(path) &&
    !Array.from(path).some((ch) => {
      const point = ch.codePointAt(0) ?? 0;
      return point < 32 || point === 127 || (point >= 0xd800 && point <= 0xdfff);
    })
  );
}

/** Keep bracket syntax, reference labels, titles, query strings, fragments
 * and every literal region unchanged. Only rebase the parsed path token. */
function rebaseDestination(
  source: string,
  file: string,
  site: MarkdownDestination,
  from: string,
  to: string,
): Replacement | undefined {
  const local = localDestination(file, site.destination);
  if (local === undefined) return undefined;
  const target = local.targetFile === from ? to : local.targetFile;
  const nextFile = file === from ? to : file;
  if (localDestination(nextFile, site.destination)?.targetFile === target) return undefined;
  const raw = source.slice(site.start, site.end);
  const boundary = destinationPathEnd(raw);
  const path = site.destination.startsWith("/")
    ? "/" + target
    : relative(dirname(nextFile), target || ".") || ".";
  const trailingSlash =
    local.targetFile !== from &&
    decodeDestination(site.destination.split(/[?#]/, 1)[0] ?? "").endsWith("/") &&
    !path.endsWith("/");
  return {
    start: site.start,
    end: site.start + boundary,
    text: encodeLinkPath(path) + (trailingSlash ? "/" : ""),
  };
}

function inventoryKey(inventory: MoveInventory): string {
  return JSON.stringify([
    [...inventory.paths],
    [...inventory.regular],
    inventory.sourceEntries,
    inventory.destinationEntries,
    inventory.destinationIndexCollisions,
    inventory.blockingSymlinks,
  ]);
}

function affectedByPath(index: string, path: string): boolean {
  const parent = dirname(index);
  return parent === "." || path.startsWith(parent + "/");
}

function projectedMentions(
  root: string,
  hits: readonly string[],
  regular: ReadonlySet<string>,
  edits: ReadonlyMap<string, MoveEdit>,
  from: string,
  to: string,
): readonly Mention[] {
  const mentions: Mention[] = [];
  for (const path of hits) {
    if (!regular.has(path)) continue; // symlinks, Git links, deletions
    const file = path === from ? to : path;
    let source: string | undefined;
    try {
      source = edits.get(path)?.after ?? readWriteSource(root, path);
    } catch {
      // A binary/non-UTF8 match is still a mention, never an edit target.
      mentions.push({ file });
      continue;
    }
    if (source === undefined) continue;
    if (source.includes("\0")) {
      if (source.includes(from)) mentions.push({ file });
      continue;
    }
    for (const [i, line] of source.split(/\r\n?|\n/).entries())
      if (line.includes(from)) mentions.push({ file, line: i + 1 });
  }
  return mentions.toSorted((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0),
  );
}

interface MovePlan {
  readonly summary: PlanSummary;
  readonly guard: Awaited<ReturnType<typeof loadMoveWriteGuard>>;
  readonly inventory: MoveInventory;
  readonly documents: ReadonlyMap<string, string>;
  readonly edits: readonly MoveEdit[];
}

function summarize(
  from: string,
  to: string,
  inventory: MoveInventory | undefined,
  documents: ReadonlyMap<string, string>,
  edits: readonly MoveEdit[],
  indexes: readonly string[],
  mentions: readonly Mention[],
  editorial: boolean,
  conflicts: readonly Diagnostic[],
  policySnapshot?: string,
): PlanSummary {
  const finalPath = (path: string) => (path === from ? to : path);
  const before = documents.get(from);
  const after = edits.find((edit) => edit.path === from)?.after ?? before;
  const summary = {
    move: {
      from,
      to,
      method:
        inventory === undefined
          ? null
          : inventory.sourceEntries.length > 0
            ? ("git mv" as const)
            : ("rename" as const),
      before_sha256: before === undefined ? null : sha256(before),
      after_sha256: after === undefined ? null : sha256(after),
    },
    edits: edits.map((edit) => ({
      path: finalPath(edit.path),
      actions: edit.actions,
      before_sha256: sha256(edit.before),
      after_sha256: sha256(edit.after),
    })),
    indexUpdates: indexes.map(finalPath).toSorted(),
    unrewrittenMentions: mentions,
    editorialTrailerHint: editorial ? EDITORIAL_HINT : null,
    conflicts: uniqueConflicts(conflicts),
  };
  // Bind exact content, the index identities and all policy inputs used by
  // planning. Never hash time, absolute host paths or the dry-run flag.
  return {
    ...summary,
    plan_digest: sha256(
      JSON.stringify([
        "vasco-doc-mv-v1",
        summary,
        policySnapshot === undefined ? null : sha256(policySnapshot),
        inventory?.sourceEntries ?? [],
        inventory?.destinationEntries ?? [],
        inventory?.destinationIndexCollisions ?? [],
        [...documents].map(([path, text]) => [path, sha256(text)]),
      ]),
    ),
  };
}

async function planMove(root: string, from: string, to: string): Promise<MovePlan> {
  for (const path of [from, to])
    if (!validPath(path))
      throw new WriteConflict(
        path,
        "DOC_MOVE_PATH",
        "Expected a clean, single-line repository-relative Markdown path.",
      );
  if (from === to)
    throw new WriteConflict(from, "DOC_MOVE_PATH", "Source and destination must be different.");

  const guard = await loadMoveWriteGuard(root, from, to);
  const conflicts = guard.scopeConflicts.map((error) => conflict(error, from));
  const [inventory, hits] = await Promise.all([
    moveInventory(root, from, to, guard.packagePaths()),
    grepMentions(root, from),
  ]);
  for (const path of inventory.blockingSymlinks)
    conflicts.push(
      conflict(
        new WriteConflict(path, "DOC_MOVE_SYMLINK", "Symlink points to the source document."),
        path,
      ),
    );
  if (!inventory.paths.has(from) || !inventory.regular.has(from))
    conflicts.push(
      conflict(
        new WriteConflict(
          from,
          "DOC_MOVE_PATH",
          "Source is not an existing, case-exact regular Git source file.",
        ),
        from,
      ),
    );
  if (
    inventory.sourceEntries.length > 1 ||
    inventory.sourceEntries.some(
      (entry) => entry.stage !== "0" || !/^100(?:644|755)$/.test(entry.mode),
    )
  )
    conflicts.push(
      conflict(
        new WriteConflict(
          from,
          "DOC_MOVE_PATH",
          "Source Git index entry is not an ordinary, merged file.",
        ),
        from,
      ),
    );
  if (inspectPath(root, to).kind !== "missing" || inventory.destinationIndexCollisions.length > 0)
    conflicts.push(
      conflict(
        new WriteConflict(
          to,
          "DOC_MOVE_PATH",
          "Destination already exists, is tracked, or has an unsafe ancestor.",
        ),
        to,
      ),
    );
  const canProjectMove = conflicts.length === 0;

  const documents = new Map<string, string>();
  const edits = new Map<string, MoveEdit>();
  const affectedBlocks = new Set<string>();
  const projected = new Map<string, string>();
  for (const path of inventory.regular) {
    if (!isMarkdownPath(path)) continue;
    try {
      const before = readWriteSource(root, path);
      if (before === undefined)
        throw new WriteConflict(path, "DOC_MOVE_SNAPSHOT", "Document disappeared during planning.");
      documents.set(path, before);
      const sites: MarkdownDestination[] = [];
      const ast = scanMarkdown(before, (site) => sites.push(site));
      const inbound = [...ast.links, ...sites].filter(
        (link) => localDestination(path, link.destination)?.targetFile === from,
      );
      const blockers = guard.inboundConflicts(path, before, inbound);
      conflicts.push(...blockers.map((error) => conflict(error, path)));
      if (
        inbound.some((link) =>
          ast.autoIndexSpans.some(
            (span) => link.startLine <= span.endLine && link.endLine >= span.startLine,
          ),
        )
      )
        affectedBlocks.add(path);

      // Still inspect every document for blockers, even when another one
      // has already refused the move. Never put a prohibited edit in a plan.
      const replacements =
        !canProjectMove || blockers.length > 0
          ? []
          : sites.flatMap((site) => {
              const replacement = rebaseDestination(before, path, site, from, to);
              return replacement === undefined ? [] : [replacement];
            });
      const after = replaceSlices(before, replacements);
      if (before !== after) edits.set(path, { path, before, after, actions: ["links"] });
      if (canProjectMove) projected.set(path === from ? to : path, after);
    } catch (error) {
      conflicts.push(conflict(error, path));
    }
  }

  const indexUpdates: string[] = [];
  for (const [path, source] of projected) {
    if (basename(path) !== "INDEX.md") continue;
    const original = path === to ? from : path;
    if (
      original !== from &&
      !affectedByPath(path, from) &&
      !affectedByPath(path, to) &&
      !affectedBlocks.has(original)
    )
      continue;
    if (scanMarkdown(source).autoIndexSpans.length === 0) continue;
    if (guard.isProtected(original) || guard.isProtected(path)) {
      conflicts.push(
        conflict(
          new WriteConflict(
            original,
            "DOC_MOVE_PROTECTED_INDEX",
            "An affected managed INDEX is in the Spec Set.",
          ),
          original,
        ),
      );
      continue;
    }
    try {
      const after = refreshManagedIndex(
        path,
        source,
        projected,
        guard.headConfig,
        guard.projectedConfig,
      );
      const before = documents.get(original);
      if (before === undefined || after === undefined) continue;
      projected.set(path, after);
      if (after === before) {
        edits.delete(original);
        continue;
      }
      const actions = [...(edits.get(original)?.actions ?? []), "index" as const];
      edits.set(original, { path: original, before, after, actions });
      indexUpdates.push(original);
    } catch (error) {
      conflicts.push(conflict(error, original));
    }
  }
  if (canProjectMove && guard.configEdit !== undefined)
    edits.set(guard.configEdit.path, { ...guard.configEdit, actions: ["template"] });

  const writes = [...edits.values()].toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const before = documents.get(from);
  if (conflicts.length === 0) {
    try {
      if (before === undefined)
        throw new WriteConflict(from, "DOC_MOVE_PATH", "Missing source document snapshot.");
      await guard.assertCurrent();
      assertMovePaths(root, from, to, before);
      guard.assertSafe(writes);
    } catch (error) {
      conflicts.push(conflict(error, from));
    }
  }
  const summary = summarize(
    from,
    to,
    inventory,
    documents,
    writes,
    indexUpdates,
    projectedMentions(root, hits, inventory.regular, edits, from, to),
    writes.some((edit) => isDurableSpecPath(edit.path, guard.headConfig, guard.workingConfig)),
    conflicts,
    guard.policySnapshot,
  );
  return { summary, guard, inventory, documents, edits: writes };
}

function assertDocuments(
  root: string,
  documents: ReadonlyMap<string, string>,
  edits: readonly MoveEdit[] = [],
  move?: MoveSummary,
): void {
  const after = new Map(edits.map((edit) => [edit.path, edit.after]));
  const directories = new Map<string, ReadonlySet<string>>();
  for (const [path, text] of documents) {
    const actual = move !== undefined && path === move.from ? move.to : path;
    if (
      inspectPath(root, actual, directories).kind !== "file" ||
      readWriteSource(root, actual) !== (after.get(path) ?? text)
    )
      throw new WriteConflict(actual, "DOC_MOVE_SNAPSHOT", "Markdown changed since inspection.");
  }
}

/** CAS every edit and the move endpoints. Roll back the inverse move first
 * (both index and disk), then the byte edits, retaining concurrent user
 * writes rather than trying to force an old snapshot over them. */
async function executeMove(root: string, plan: MovePlan): Promise<void> {
  const { guard, inventory, documents, edits, summary } = plan;
  const { from, to } = summary.move;
  const before = documents.get(from);
  if (before === undefined) throw new Error("Missing source document snapshot.");
  const after = edits.find((edit) => edit.path === from)?.after ?? before;

  const current = await moveInventory(root, from, to, guard.packagePaths());
  if (inventoryKey(current) !== inventoryKey(inventory))
    throw new WriteConflict(
      from,
      "DOC_MOVE_SNAPSHOT",
      "Repository inventory or source index changed during planning.",
    );
  await guard.assertCurrent();
  assertDocuments(root, documents);
  assertMovePaths(root, from, to, before);
  guard.assertSafe(edits);

  const created: string[] = [];
  let applied: readonly MoveEdit[] = [];
  let attempted = false;
  try {
    applied = applyTextEdits(root, edits);
    createMoveParents(root, to, created);
    await assertMoveIndex(root, from, to, inventory.sourceEntries);
    // Git inspection above is asynchronous; check again immediately before
    // the rename. In particular do not overwrite a newly created destination.
    assertDocuments(root, documents, edits);
    assertMovePaths(root, from, to, after);
    attempted = true;
    await moveFile(root, from, to, inventory.sourceEntries);
    await assertMoveIndex(root, from, to, inventory.sourceEntries, true);
    await guard.assertApplied(edits);
    assertDocuments(root, documents, edits, summary.move);
    if (inspectPath(root, from).kind !== "missing")
      throw new WriteConflict(from, "DOC_MOVE_SNAPSHOT", "Source path reappeared during the move.");
  } catch (error) {
    const failures: string[] = [];
    if (attempted) {
      try {
        await rollbackMove(root, from, to, inventory.sourceEntries, after);
      } catch (failure) {
        failures.push((failure as Error).message);
      }
    }
    try {
      rollbackEdits(root, applied);
    } catch (failure) {
      failures.push((failure as Error).message);
    }
    try {
      cleanupMoveParents(root, created);
    } catch (failure) {
      failures.push((failure as Error).message);
    }
    if (failures.length > 0)
      throw new WriteConflict(
        from,
        "DOC_MOVE_ROLLBACK",
        (error as Error).message + " Rollback: " + failures.join("; "),
      );
    throw error;
  }
}

export async function moveDocument(
  root: string,
  from: string,
  to: string,
  options: MoveOptions = {},
): Promise<DocMoveResult> {
  const dryRun = options.dryRun === true;
  const report = (summary: PlanSummary, extra: readonly Diagnostic[] = []): DocMoveResult => {
    const conflicts = uniqueConflicts([...summary.conflicts, ...extra]);
    return {
      ...summary,
      conflicts,
      dryRun,
      ok: conflicts.length === 0,
      ...(conflicts.length > 0 ? { error_class: "conflict" as const } : {}),
    };
  };
  let plan: MovePlan;
  try {
    plan = await planMove(root, from, to);
  } catch (error) {
    return report(
      summarize(from, to, undefined, new Map(), [], [], [], false, [conflict(error, from)]),
    );
  }
  if (plan.summary.conflicts.length > 0) return report(plan.summary);
  if (options.planDigest !== undefined && options.planDigest !== plan.summary.plan_digest)
    return report(plan.summary, [
      conflict(
        new WriteConflict(
          from,
          "DOC_MOVE_PLAN_DIGEST",
          "Plan digest no longer matches; inspect a fresh dry run.",
        ),
        from,
      ),
    ]);
  if (dryRun) return report(plan.summary);
  try {
    await executeMove(root, plan);
    return report(plan.summary);
  } catch (error) {
    return report(plan.summary, [conflict(error, from, "DOC_MOVE_TRANSACTION")]);
  }
}
