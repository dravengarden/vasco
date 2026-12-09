import { basename, dirname } from "node:path";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import { normalizeSpecMarkdown } from "../spec/digest.ts";
import type { TextWrite, TextEdit } from "../spec/edits.ts";
import { gitSourcePaths } from "../spec/git-data.ts";
import { pathWithin } from "../spec/paths.ts";
import {
  DOC_INDEX,
  hasManagedIndex,
  isDocsMarkdown,
  markdownLabel,
  readIndexDocuments,
  refreshManagedIndex,
} from "./auto-index.ts";
import type { DocWriteResult, DocWriteSummary } from "./fix.ts";
import { isMarkdownPath, type DocStatus } from "./graph.ts";
import { loadWriteGuard, readWriteSource, WriteConflict } from "./write-guard.ts";

export interface NewDocumentOptions {
  readonly description: string;
  readonly status?: DocStatus;
  readonly category?: string;
  readonly title?: string;
  readonly dryRun?: boolean;
}

function scaffold(path: string, options: NewDocumentOptions): string {
  const stem = basename(path)
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  const title = options.title?.trim() ?? (stem[0]?.toUpperCase() ?? "") + stem.slice(1);
  // JSON double-quoted scalars are a supported subset of inert YAML. Quotes,
  // colons and comment punctuation in the user's metadata stay literal.
  return normalizeSpecMarkdown(
    [
      "---",
      ...(path === DOC_INDEX ? ["type: docs_index"] : []),
      "description: " + JSON.stringify(options.description.trim()),
      "status: " + (options.status ?? "current"),
      ...(options.category === undefined
        ? []
        : ["category: " + JSON.stringify(options.category.trim())]),
      "---",
      "",
      "# " + markdownLabel(title || "Document"),
      "",
    ].join("\n"),
  );
}

function nearestManagedIndex(
  root: string,
  path: string,
): { path: string; source: string } | undefined {
  if (!isDocsMarkdown(path)) return undefined;
  for (let dir = dirname(path); pathWithin(dir, "docs"); dir = dirname(dir)) {
    const index = dir + "/INDEX.md";
    if (index === path) continue;
    const source = readWriteSource(root, index);
    if (source !== undefined && hasManagedIndex(source)) return { path: index, source };
  }
  return undefined;
}

/** Scaffold one ordinary document and update its nearest opted-in index.
 * The two edit snapshots form one transaction, including in dry-run mode. */
export async function newDocument(
  root: string,
  path: string,
  options: NewDocumentOptions,
): Promise<DocWriteResult> {
  if (!isSpecRepoPath(path) || !isMarkdownPath(path))
    throw new WriteConflict(
      path,
      "DOC_WRITE_PATH",
      "Expected a clean repository-relative Markdown path.",
    );
  const guard = await loadWriteGuard(root);
  if (pathWithin(path, "specs") || guard.isProtected(path))
    throw new WriteConflict(
      path,
      "DOC_WRITE_PROTECTED",
      "Create Living Specs and change packages with the spec lifecycle, not doc new.",
    );
  if (readWriteSource(root, path) !== undefined)
    throw new WriteConflict(path, "DOC_WRITE_EXISTS", "A file already exists at this path.");

  const content = scaffold(path, options);
  const index = nearestManagedIndex(root, path);
  let indexEdit: TextEdit | undefined;
  if (index !== undefined) {
    if (guard.isProtected(index.path))
      throw new WriteConflict(
        index.path,
        "DOC_WRITE_PROTECTED",
        "The nearest managed INDEX is in the Spec Set.",
      );
    const files = readIndexDocuments(root, (await gitSourcePaths(root)).filter(isDocsMarkdown));
    files.set(path, content);
    const after = refreshManagedIndex(
      index.path,
      index.source,
      files,
      guard.headConfig,
      guard.workingConfig,
    );
    if (after !== undefined) indexEdit = { path: index.path, before: index.source, after };
  }

  // Apply the index first, so an index replacement failure cannot leave a
  // new document behind. If creation fails, restore the original index.
  const plan: TextWrite[] = [
    ...(indexEdit === undefined ? [] : [indexEdit]),
    { path, before: undefined, after: content },
  ];
  await guard.assertCurrent();
  if (options.dryRun === true) guard.assertSafe(plan);
  else guard.apply(plan);
  const edits: DocWriteSummary[] = [{ path, actions: ["create"] }];
  if (indexEdit !== undefined && indexEdit.before !== indexEdit.after)
    edits.push({ path: indexEdit.path, actions: ["index"] });
  return { ok: true, dryRun: options.dryRun === true, edits, skipped: [] };
}
