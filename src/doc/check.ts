// Read-only hygiene over the complete DocGraph. The independent spec parser
// remains the only authority on normative content, digests and metadata.
import {
  createAdvisory,
  createDiagnostic,
  type Advisory,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import type { SpecChange } from "../dsl/spec-contracts.ts";
import { anchorFileHint, isAnchorSource } from "../spec/anchors.ts";
import { normalizeSpecMarkdown } from "../spec/digest.ts";
import { renderSpecChange } from "../spec/lifecycle.ts";
import { matchSpecGlob, pathWithin, protectedSpecPaths } from "../spec/paths.ts";
import { parseChangeSpec } from "../spec/pure.ts";
import {
  isDocSpecMetadata,
  isExternalDocLink,
  isMarkdownPath,
  isSpecSetPath,
  localLink,
  type DocGraph,
  type DocumentNode,
} from "./graph.ts";
import { DOC_INDEX, SPEC_MAP } from "./auto-index.ts";
import { decodeDestination, scanHtmlAnchors } from "./inline.ts";
import { parseLineAnchor, type DocLink } from "./scanner.ts";

export { DOC_INDEX } from "./auto-index.ts";
const LINE_BUDGET = 150;

export interface DocFindings {
  readonly diagnostics: readonly Diagnostic[];
  readonly advisories: readonly Advisory[];
}

interface LinkCheck {
  readonly file: string;
  readonly link: DocLink;
  readonly target?: string;
  readonly problem?: "path" | "anchor" | "host";
}

function isDocsPage(path: string): boolean {
  return path.startsWith("docs/") && isMarkdownPath(path);
}

function isSpecMap(doc: DocumentNode): boolean {
  return doc.file === SPEC_MAP && doc.ast.autoIndexSpans.length > 0;
}

function isIndex(doc: DocumentNode): boolean {
  return doc.file.split("/").at(-1) === "INDEX.md" || isSpecMap(doc);
}

/** Catch machine-specific absolute paths in prose, code samples and links,
 * without treating portable repo-relative paths or web URL paths as leaks. */
function hostPath(text: string): boolean {
  const local = text.replace(/\b(?!file:)[a-z][a-z0-9+.-]+:\/\/[^\s<>"']+/gi, "");
  return (
    /\bfile:\/{1,3}/i.test(local) ||
    /(?:^|[\s"'`(<[={:])\/(?:Users|home|root|srv\/storage|(?:private\/)?var\/folders)\//.test(
      local,
    ) ||
    /(?:^|[^\w/\\])[a-z]:[\\/]+Users[\\/]+/i.test(local)
  );
}

function lineCount(text: string): number {
  const lines = text.split(/\r\n?|\n/);
  return lines.length - (lines.at(-1) === "" ? 1 : 0);
}

/** Validate local destinations only against the snapshot. Directories are
 * valid targets, but are not Markdown navigation edges. Read other regular
 * text files on demand for line anchors, never for ordinary file links. */
export function checkDocLinks(
  graph: DocGraph,
  readText: (path: string) => string | undefined = () => undefined,
): readonly LinkCheck[] {
  const directories = new Set([""]);
  for (const path of graph.paths)
    for (let slash = path.lastIndexOf("/"); slash >= 0; slash = path.lastIndexOf("/", slash - 1)) {
      const dir = path.slice(0, slash);
      if (directories.has(dir)) break;
      directories.add(dir);
    }
  const counts = new Map<string, number | undefined>();
  const htmlAnchors = new Map<string, ReadonlySet<string>>();
  const validFragment = (path: string, fragment: string): boolean => {
    if (!graph.paths.has(path)) return false;
    const doc = graph.documents.get(path);
    const lines = parseLineAnchor(fragment);
    if (lines !== undefined) {
      if (doc !== undefined) return lines.endLine <= doc.ast.lineCount;
      if (!counts.has(path)) {
        const text = readText(path);
        counts.set(path, text === undefined ? undefined : lineCount(text));
      }
      return lines.endLine <= (counts.get(path) ?? 0);
    }
    if (doc !== undefined)
      return (
        doc.ast.headings.some((heading) => heading.slug === fragment) ||
        doc.ast.anchors.some((anchor) => anchor.name === fragment)
      );
    if (/\.html?$/i.test(path)) {
      if (!htmlAnchors.has(path))
        htmlAnchors.set(path, new Set(scanHtmlAnchors(readText(path) ?? "").map((a) => a.name)));
      return htmlAnchors.get(path)?.has(fragment) === true;
    }
    // Other formats have their own fragment grammars (SVG IDs, PDF pages,
    // etc.). Only GitHub-style line fragments apply to those files here.
    return !isMarkdownPath(path) && !isAnchorSource(path) && !/^L(?:\d|[-+])/.test(fragment);
  };
  const checks: LinkCheck[] = [];
  for (const doc of graph.documents.values()) {
    for (const link of doc.ast.links) {
      const entry = { file: doc.file, link };
      if (hostPath(decodeDestination(link.destination))) {
        checks.push({ ...entry, problem: "host" });
        continue;
      }
      if (isExternalDocLink(link.destination)) continue;
      const reference = localLink(doc, link);
      if (reference === undefined) {
        checks.push({ ...entry, problem: "path" });
        continue;
      }
      const target = reference.targetFile;
      const directoryLink = decodeDestination(link.destination.split(/[?#]/, 1)[0] ?? "").endsWith(
        "/",
      );
      const exists = directories.has(target) || (!directoryLink && graph.paths.has(target));
      const problem = !exists
        ? "path"
        : reference.fragment !== undefined && !validFragment(target, reference.fragment)
          ? "anchor"
          : undefined;
      checks.push({ ...entry, target, ...(problem === undefined ? {} : { problem }) });
    }
  }
  return checks;
}

function budget(doc: DocumentNode, code: string): Advisory {
  return createAdvisory({
    code,
    file: doc.file,
    message: `Document has ${doc.ast.lineCount} lines (recommended maximum: ${LINE_BUDGET}).`,
    fix: "Move detail into linked, focused documents; keep the entry point concise.",
  });
}

export function checkDocuments(graph: DocGraph, links: readonly LinkCheck[]): DocFindings {
  const diagnostics: Diagnostic[] = [];
  const advisories: Advisory[] = [];
  const leaks = new Map<string, Set<number>>();
  for (const doc of graph.documents.values()) {
    if (doc.scope === "docs" && isDocsPage(doc.file) && doc.description === "")
      diagnostics.push(
        createDiagnostic({
          code: "DOC_DESCRIPTION_MISSING",
          severity: "warning",
          file: doc.file,
          message: "Non-spec documentation needs a description in frontmatter.",
          fix: "Add a non-empty description scalar in YAML frontmatter.",
        }),
      );
    for (const fence of doc.ast.unclosedFences)
      diagnostics.push(
        createDiagnostic({
          code: "DOC_UNCLOSED_FENCE",
          file: doc.file,
          line: fence.startLine,
          message: "Code fence has no matching closing marker.",
          fix: "Close the fence with the same marker and at least its opening length.",
        }),
      );
    const lines = new Set<number>();
    for (const [i, line] of doc.source.split(/\r\n?|\n/).entries())
      if (hostPath(line)) lines.add(i + 1);
    leaks.set(doc.file, lines);
    if (doc.file.split("/").at(-1) === "AGENTS.md" && doc.ast.lineCount > LINE_BUDGET)
      advisories.push(budget(doc, "AGENTS_OVER_LINE_BUDGET"));
  }
  for (const entry of links) {
    if (entry.problem === undefined) continue;
    if (entry.problem === "host") {
      leaks.get(entry.file)?.add(entry.link.startLine);
      continue;
    }
    const anchor = entry.problem === "anchor";
    diagnostics.push(
      createDiagnostic({
        code: anchor ? "DOC_BROKEN_ANCHOR" : "DOC_BROKEN_LINK",
        file: entry.file,
        line: entry.link.startLine,
        message: anchor
          ? "Local link fragment does not resolve to an existing anchor or line range."
          : "Local link target is missing or is outside the repository.",
        got: entry.link.destination,
        fix: anchor
          ? "Use an existing fragment in the target file."
          : "Link to an existing repository-relative target.",
      }),
    );
  }
  for (const [file, lines] of leaks)
    for (const line of lines)
      if (!graph.index.config.docRules?.allowHostPaths?.some((glob) => matchSpecGlob(file, glob)))
        diagnostics.push(
          createDiagnostic({
            code: "DOC_HOST_PATH",
            file,
            line,
            message: "Document contains a machine-specific absolute path or local file URL.",
            fix: "Use a repository-relative path, environment variable, or portable placeholder.",
          }),
        );
  return { diagnostics, advisories };
}

type Edges = Map<string, Set<string>>;

function addEdge(edges: Edges, from: string, to: string): void {
  const targets = edges.get(from) ?? new Set<string>();
  targets.add(to);
  edges.set(from, targets);
}

function reachable(edges: Edges, roots: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    for (const next of edges.get(file) ?? []) if (!seen.has(next)) pending.push(next);
  }
  return seen;
}

export function checkDocIndex(graph: DocGraph, links: readonly LinkCheck[]): DocFindings {
  const diagnostics: Diagnostic[] = [];
  const advisories: Advisory[] = [];
  const edges: Edges = new Map();
  for (const entry of links) {
    if (entry.problem === undefined && entry.target !== undefined && !entry.link.image)
      addEdge(edges, entry.file, entry.target);
    const doc = graph.documents.get(entry.file);
    if (doc === undefined || !isIndex(doc)) continue;
    if (entry.problem !== undefined)
      diagnostics.push(
        createDiagnostic({
          code: "INDEX_STALE_LINK",
          file: doc.file,
          line: entry.link.startLine,
          message: "Index contains a stale or invalid local link.",
          ...(entry.problem === "host" ? {} : { got: entry.link.destination }),
          fix: "Update or remove the link so the index points to a current target.",
        }),
      );
    const target = entry.target === undefined ? undefined : graph.documents.get(entry.target);
    if (
      !entry.link.image &&
      target?.scope === "docs" &&
      (target.status === "draft" || target.status === "historical") &&
      doc.ast.headings.some(
        (heading) =>
          /^(?:reading order|normative)\b/i.test(heading.text) &&
          heading.startLine <= entry.link.startLine &&
          entry.link.startLine <= heading.endLine,
      )
    )
      diagnostics.push(
        createDiagnostic({
          code: "INDEX_STATUS_MISCLASSIFICATION",
          file: doc.file,
          line: entry.link.startLine,
          message: `A ${target.status} document (${target.file}) is in a Reading order or Normative section.`,
          fix: "Link to draft or historical material in a clearly labeled non-normative section.",
        }),
      );
  }
  const index = graph.documents.get(DOC_INDEX);
  if (index === undefined)
    diagnostics.push(
      createDiagnostic({
        code: "INDEX_ROOT_MISSING",
        file: DOC_INDEX,
        message: "Missing canonical documentation index.",
        fix: "Create docs/INDEX.md with type: docs_index and links into the documentation tree.",
      }),
    );
  else if (index.scope === "docs" && index.ast.frontmatter?.fields.type !== "docs_index")
    diagnostics.push(
      createDiagnostic({
        code: "INDEX_INVALID_TYPE",
        file: DOC_INDEX,
        message: "The root documentation index needs type: docs_index in frontmatter.",
        fix: "Set type: docs_index in the index frontmatter.",
      }),
    );

  const cover = (root: string, include: (doc: DocumentNode) => boolean) => {
    const seen = reachable(edges, [root]);
    for (const doc of graph.documents.values())
      if (include(doc) && !seen.has(doc.file))
        diagnostics.push(
          createDiagnostic({
            code: "INDEX_UNREACHABLE",
            file: doc.file,
            message: `Page is not reachable by Markdown links from ${root}.`,
            fix: `Link it from ${root} or a page already reachable from that index.`,
          }),
        );
  };
  if (index !== undefined) cover(DOC_INDEX, (doc) => isDocsPage(doc.file));
  const map = graph.documents.get(SPEC_MAP);
  if (map !== undefined && isSpecMap(map))
    cover(SPEC_MAP, (doc) => doc.kind === "living" || doc.kind === "adr");
  for (const doc of graph.documents.values())
    if (isIndex(doc) && doc.ast.lineCount > LINE_BUDGET)
      advisories.push(budget(doc, "INDEX_OVER_LINE_BUDGET"));
  return { diagnostics, advisories };
}

function metadataValue(meta: SpecChange): string {
  // The emitter intentionally omits empty optional refs. That is semantically
  // equivalent to an explicit empty array, not a formatting error.
  const { refs, ...rest } = meta;
  return JSON.stringify({ ...rest, refs: refs ?? [] });
}

export function checkDocFormatting(
  graph: DocGraph,
  readText: (path: string) => string | undefined,
): DocFindings {
  const diagnostics: Diagnostic[] = [];
  const advisories: Advisory[] = [];
  for (const file of graph.paths) {
    const placeholder = file.split("/").at(-1) === ".gitkeep";
    const spec =
      isSpecSetPath(file, graph.headConfig, graph.index.config) ||
      (placeholder &&
        (file.startsWith("specs/") ||
          [graph.headConfig, graph.index.config].some(
            (config) =>
              config !== undefined &&
              protectedSpecPaths(config).some((prefix) => pathWithin(file, prefix)),
          )));

    const metadata = isDocSpecMetadata(file) && file.endsWith("/spec.ts");
    if (
      !spec &&
      !isDocsPage(file) &&
      file !== SPEC_MAP &&
      !(file.startsWith("docs/") && placeholder)
    )
      continue;
    // Auxiliary change evidence can be binary. Only text receives whitespace
    // notices; canonical spec files have already been read strictly.
    const source = readText(file);
    if (source === undefined || (source === "" && placeholder)) continue;
    if (
      (isMarkdownPath(file) || metadata || !source.includes("\0")) &&
      normalizeSpecMarkdown(source) !== source
    ) {
      const finding = {
        file,
        message: "Text differs from the four-step whitespace normalization.",
        fix: "Remove the BOM, use LF, strip trailing spaces/tabs, and end with exactly one LF.",
      };
      if (spec) advisories.push(createAdvisory({ code: "SPEC_WHITESPACE", ...finding }));
      else diagnostics.push(createDiagnostic({ code: "DOC_WHITESPACE", ...finding }));
    }
    if (!metadata) continue;
    // Check the actual inert contract, independent of Markdown/delta validity.
    // Comments, type-only imports, property layout and quoting are not format
    // errors. No external formatter or raw-byte equality is involved.
    const dir = file.slice(0, -"/spec.ts".length);
    const parsed = parseChangeSpec(dir, "# Change\n", source, graph.index.config);
    diagnostics.push(...parsed.diagnostics);
    const change = parsed.change;
    if (change === undefined) continue;
    const canonical = parseChangeSpec(
      dir,
      "# Change\n",
      renderSpecChange(change.meta, change.helperImport, change.exportName),
      graph.index.config,
    ).change;
    if (canonical === undefined || metadataValue(canonical.meta) !== metadataValue(change.meta))
      diagnostics.push(
        createDiagnostic({
          code: "SPEC_METADATA_FORMAT",
          file,
          message: "Metadata does not round-trip as an equivalent inert spec contract.",
          fix: "Use a supported defineSpecChange literal contract.",
        }),
      );
  }
  return { diagnostics, advisories };
}

/** Select affected files after full evaluation. Keep direct incoming links
 * (even to missing files) and INDEX/map ancestors on a root-to-page chain. */
export function affectedDocFiles(
  graph: DocGraph,
  changed: ReadonlySet<string>,
): ReadonlySet<string> {
  const affected = new Set(changed);
  const edges: Edges = new Map();
  const incoming: Edges = new Map();
  const roots: string[] = [];
  for (const doc of graph.documents.values()) {
    if (doc.file === DOC_INDEX || isSpecMap(doc)) roots.push(doc.file);
    for (const link of doc.ast.links) {
      const target = localLink(doc, link)?.targetFile;
      if (target === undefined) continue;
      if (changed.has(target)) affected.add(doc.file);
      if (link.image) continue;
      addEdge(edges, doc.file, target);
      addEdge(incoming, target, doc.file);
    }
    if (
      doc.anchors.some((anchor) => {
        const hint =
          anchor.kind === "story" || anchor.kind === "test"
            ? anchorFileHint(anchor.value)
            : undefined;
        return hint !== undefined && changed.has(hint.path);
      })
    )
      affected.add(doc.file);
  }
  for (const change of graph.index.changes)
    if (change.meta.targets.some((target) => changed.has(target))) {
      affected.add(change.metadataPath);
      affected.add(change.markdownPath);
    }
  const fromRoots = reachable(edges, roots);
  const ancestors = reachable(incoming, [...changed].filter(isMarkdownPath));
  for (const file of ancestors) {
    const doc = graph.documents.get(file);
    if (doc !== undefined && isIndex(doc) && fromRoots.has(file)) affected.add(file);
  }
  return affected;
}
