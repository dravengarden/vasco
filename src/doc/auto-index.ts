// Managed navigation contains only durable document metadata. Never render
// requirements, approval state, active change packages or execution counts.
import { basename, dirname, relative } from "node:path";
import { isSpecChangePath, type SpecConfig } from "../dsl/spec-contracts.ts";
import { editMarkdown } from "../spec/edits.ts";
import { readRepoText } from "../spec/filesystem.ts";
import { isDurableSpecPath, isMarkdownPath } from "./graph.ts";
import { markdownSlice, scanMarkdown } from "./scanner.ts";
import { WriteConflict } from "./write-guard.ts";

export const DOC_INDEX = "docs/INDEX.md";
export const SPEC_MAP = "specs/README.md";
export const AUTO_INDEX_START = "<!-- vasco:auto-index:start -->";
export const AUTO_INDEX_END = "<!-- vasco:auto-index:end -->";

export function isDocsMarkdown(path: string): boolean {
  return path.startsWith("docs/") && isMarkdownPath(path);
}

export function isManagedIndexPath(path: string): boolean {
  return path === SPEC_MAP || (path.startsWith("docs/") && basename(path) === "INDEX.md");
}

/** Escape inline Markdown syntax while preserving the visible single-line text. */
export function markdownLabel(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<>#&!~]/g, "\\$&");
}

export function encodeLinkPath(path: string): string {
  // Encode individual path segments rather than wrapping destinations in
  // angle brackets, emitting reference links, or using absolute host paths.
  return path
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join("/");
}

function linkPath(index: string, target: string): string {
  return encodeLinkPath(relative(dirname(index), target));
}

export function hasManagedIndex(source: string): boolean {
  return scanMarkdown(source).autoIndexSpans.length > 0;
}

/** Read only regular, strictly decoded Markdown. A deleted, inaccessible or
 * symlinked path is not a linkable page. Writers inspect their own edit
 * targets strictly rather than silently dropping such failures. */
export function readIndexDocuments(root: string, paths: Iterable<string>): Map<string, string> {
  const files = new Map<string, string>();
  for (const path of paths) {
    if (!isMarkdownPath(path)) continue;
    try {
      const source = readRepoText(root, path);
      if (source !== undefined) files.set(path, source);
    } catch {
      // No link through a symlink or to an unreadable document.
    }
  }
  return files;
}

/** Rebuild the one unambiguous, top-level managed block in an existing map.
 * All bytes outside the markers, including their EOLs and any manual reading
 * order, stay untouched. Return undefined for a non-opted-in document. */
export function refreshManagedIndex(
  index: string,
  source: string,
  files: ReadonlyMap<string, string>,
  headConfig: SpecConfig,
  workingConfig: SpecConfig,
): string | undefined {
  const ast = scanMarkdown(source);
  const span = ast.autoIndexSpans[0];
  if (span === undefined) return undefined;
  const marker = (line: number) =>
    markdownSlice(source, ast, { startLine: line, endLine: line })
      .replace(/^\uFEFF/, "")
      .trimEnd();
  if (
    ast.autoIndexSpans.length !== 1 ||
    marker(span.startLine) !== AUTO_INDEX_START ||
    marker(span.endLine) !== AUTO_INDEX_END
  )
    throw new WriteConflict(
      index,
      "DOC_INDEX_MARKERS",
      "Expected one top-level managed index marker pair.",
    );

  const parent = dirname(index) === "." ? "" : dirname(index) + "/";
  const groups = new Map<string, string[]>();
  for (const [path, text] of [...files].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (path === index || !isMarkdownPath(path) || isSpecChangePath(path)) continue;
    if (index === SPEC_MAP) {
      if (!isDurableSpecPath(path, headConfig, workingConfig)) continue;
    } else if (!path.startsWith(parent)) continue;

    const doc = scanMarkdown(text);
    const field = (key: string): string | undefined => {
      const value = doc.frontmatter?.fields[key];
      return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
    };
    const category = field("category") ?? dirname(path);
    const title =
      field("title") ??
      doc.headings.find((heading) => heading.level === 1 && heading.text !== "")?.text ??
      basename(path).replace(/\.[^.]+$/, "");
    const description = field("description");
    const item =
      `- [${markdownLabel(title) || markdownLabel(basename(path))}](${linkPath(index, path)})` +
      (description === undefined ? "" : ` — ${markdownLabel(description)}`);
    const items = groups.get(category) ?? [];
    items.push(item);
    groups.set(category, items);
  }

  const sections = [...groups.keys()]
    .toSorted()
    .map((category) => `## ${markdownLabel(category)}\n\n${groups.get(category)?.join("\n")}\n`);
  return editMarkdown(source, [
    {
      start: span.startLine,
      end: span.endLine - 1,
      replacement: sections.length === 0 ? "" : "\n" + sections.join("\n") + "\n",
    },
  ]);
}
