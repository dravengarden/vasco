// Pure in-memory DocGraph over a repository snapshot. SDD is an input to the
// graph, never a consumer of it: document syntax cannot alter spec evaluation.

import type { SpecConfig } from "../dsl/spec-contracts.ts";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import { anchorFileHint } from "../spec/anchors.ts";
import { parseSpecMarkdown } from "../spec/markdown.ts";
import type {
  Anchor,
  ChangePackage,
  DeltaEntry,
  RequirementBlock,
  SpecIndex,
} from "../spec/model.ts";
import {
  areasForSpec,
  changeDirectoryId,
  isLivingSpecPath,
  matchSpecGlob,
  pathWithin,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "../spec/paths.ts";
import { indexBundle, parseSpecConfig } from "../spec/pure.ts";
import { deltaIntegrated } from "../spec/validation.ts";
import { decodeDestination } from "./inline.ts";
import {
  markdownSlice,
  parseLineAnchor,
  scanMarkdown,
  type DocHeading,
  type DocLink,
  type LineSpan,
  type MarkdownDocument,
} from "./scanner.ts";

export type DocKind = "living" | "adr" | "change" | "doc";
export type DocScope = "specs" | "docs";
export type DocStatus = "draft" | "current" | "deprecated" | "historical";
export type DocSearchRegion = "headings" | "requirements" | "frontmatter" | "body";

/** Durable Living Specs (including ADRs) under current and, if present,
 * HEAD path registration. A plain directory has no historical evidence.
 */
export function isDurableSpecPath(
  path: string,
  headConfig: SpecConfig | undefined,
  workingConfig: SpecConfig,
): boolean {
  return (
    isLivingSpecPath(path, workingConfig) ||
    (headConfig !== undefined && isLivingSpecPath(path, headConfig))
  );
}

/** The transitional Spec Set cannot shrink just by editing the working config.
 * The map is navigation, not normative content, under either configuration.
 */
export function isSpecSetPath(
  path: string,
  headConfig: SpecConfig | undefined,
  workingConfig: SpecConfig,
): boolean {
  return (
    path !== "specs/README.md" &&
    (isDurableSpecPath(path, headConfig, workingConfig) || path.startsWith(SPEC_CHANGES_DIR + "/"))
  );
}

export function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown|mdown|mkd)$/i.test(path);
}

function basename(path: string): string {
  return path.split("/").at(-1) ?? path;
}

function stem(path: string): string {
  return basename(path).replace(/\.(?:md|markdown|mdown|mkd)$/i, "");
}

function changeDir(path: string): string | undefined {
  const dir = path.split("/").slice(0, 3).join("/");
  return path.startsWith(dir + "/") && changeDirectoryId(dir) !== undefined ? dir : undefined;
}

/** Only canonical package metadata participates in the spec index. */
export function isDocSpecMetadata(path: string): boolean {
  const dir = changeDir(path);
  return path === SPEC_CONFIG_PATH || (dir !== undefined && path === dir + "/spec.ts");
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].toSorted();
}

function pathAreas(path: string, configs: readonly (SpecConfig | undefined)[]): readonly string[] {
  return unique(
    configs.flatMap((config) =>
      Object.entries(config?.areas ?? {})
        .filter(
          ([, area]) =>
            area.paths.some((glob) => matchSpecGlob(path, glob)) ||
            area.specs.some((prefix) => pathWithin(path, prefix)),
        )
        .map(([name]) => name),
    ),
  );
}

function frontmatterString(ast: MarkdownDocument, field: string): string | undefined {
  const value = ast.frontmatter?.fields[field];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function frontmatterAreas(ast: MarkdownDocument): readonly string[] {
  return ["area", "areas"]
    .flatMap((key) => {
      const value = ast.frontmatter?.fields[key];
      return value === undefined ? [] : typeof value === "string" ? [value] : value;
    })
    .map((area) => area.trim())
    .filter(Boolean);
}

type DocRequirement = RequirementBlock | DeltaEntry;

function isDelta(block: DocRequirement): block is DeltaEntry {
  return "operation" in block;
}

export interface DocumentNode {
  readonly file: string;
  readonly kind: DocKind;
  readonly scope: DocScope;
  readonly id?: string;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly areas: readonly string[];
  readonly ast: MarkdownDocument;
  readonly source: string;
  /** Normative ranges come exclusively from the frozen SDD parser/index. */
  readonly requirements: readonly DocRequirement[];
  readonly anchors: readonly Anchor[];
  readonly change?: ChangePackage;
}

export interface DocGraph {
  readonly documents: ReadonlyMap<string, DocumentNode>;
  readonly paths: ReadonlySet<string>;
  readonly index: SpecIndex;
  readonly headConfig: SpecConfig | undefined;
}

export interface DocGraphInput {
  /** Strictly decoded, repo-relative Markdown and inert spec metadata. */
  readonly files: Readonly<Record<string, string>>;
  /** Known regular repository files, including non-Markdown link/evidence targets. */
  readonly paths?: readonly string[];
  readonly headConfig?: SpecConfig | undefined;
}

/** Pure builder: no repo discovery, validation of links, or execution of metadata. */
export function buildDocGraph(input: DocGraphInput): DocGraph {
  const files = Object.entries(input.files)
    .filter(([path]) => isSpecRepoPath(path))
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const config = parseSpecConfig(input.files[SPEC_CONFIG_PATH]).config;
  const headConfig = input.headConfig;
  const specFiles: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [path, source] of files) {
    const dir = changeDir(path);
    if (
      isDocSpecMetadata(path) ||
      isLivingSpecPath(path, config) ||
      (dir !== undefined && path === dir + "/spec.md")
    )
      specFiles[path] = source;
  }
  // Reuse the SDD index, but never feed ordinary docs/links into its parser.
  // Incomplete or invalid SDD metadata must not prevent document exploration.
  const { index } = indexBundle(specFiles);
  const livingByPath = new Map(index.livingSpecs.map((living) => [living.path, living]));
  const changesByDir = new Map(index.changes.map((change) => [change.dir, change]));
  const documents = new Map<string, DocumentNode>();
  for (const [file, source] of files) {
    if (!isMarkdownPath(file)) continue;
    const ast = scanMarkdown(source);
    const inSpecs = isSpecSetPath(file, headConfig, config);
    const dir = changeDir(file);
    const change = dir === undefined ? undefined : changesByDir.get(dir);
    const canonicalChange = dir !== undefined && file === dir + "/spec.md";
    const kind: DocKind = !inSpecs
      ? "doc"
      : file.startsWith(SPEC_CHANGES_DIR + "/")
        ? "change"
        : basename(file).startsWith("adr-")
          ? "adr"
          : "living";
    const living = livingByPath.get(file);
    let requirements: readonly DocRequirement[] = [];
    let anchors: readonly Anchor[] = [];
    if (living !== undefined) {
      requirements = living.requirements;
      anchors = living.anchors;
    } else if (canonicalChange && change !== undefined) {
      requirements = change.deltas;
      anchors = change.anchors;
    } else if (kind === "living" || kind === "adr" || canonicalChange) {
      // A path protected only by HEAD, or an incomplete draft, is still a
      // useful read-only target. Never infer requirement ranges from Doc AST.
      const parsed = parseSpecMarkdown(file, source, canonicalChange ? "change" : "living");
      requirements = canonicalChange ? parsed.deltas : parsed.requirements;
      anchors = parsed.anchors;
    }
    const configs = [config, headConfig];
    const configuredAreas = pathAreas(file, configs);
    const areas = unique([
      ...configuredAreas,
      ...(kind === "living" || kind === "adr"
        ? configuredAreas.length > 0
          ? []
          : (living?.areas ?? areasForSpec(file, headConfig ?? config))
        : []),
      ...(change?.meta.areas ?? []),
      ...frontmatterAreas(ast),
    ]);
    const id = canonicalChange
      ? (change?.meta.id ?? changeDirectoryId(dir))
      : kind === "adr"
        ? /^adr-[a-z0-9]+/.exec(stem(file))?.[0]
        : undefined;
    documents.set(file, {
      file,
      kind,
      scope: inSpecs ? "specs" : "docs",
      ...(id === undefined ? {} : { id }),
      title:
        (canonicalChange ? change?.meta.title : undefined) ??
        frontmatterString(ast, "title") ??
        ast.headings.find((heading) => heading.level === 1)?.text ??
        ast.headings[0]?.text ??
        stem(file),
      description: frontmatterString(ast, "description") ?? "",
      status:
        frontmatterString(ast, "status")?.trim().toLowerCase() ??
        (kind === "change" ? "draft" : "current"),
      areas,
      ast,
      source,
      requirements,
      anchors,
      ...(change === undefined ? {} : { change }),
    });
  }
  return {
    documents,
    paths: new Set([
      ...(input.paths ?? []).filter((path) => isSpecRepoPath(path)),
      ...files.map(([path]) => path),
    ]),
    index,
    headConfig,
  };
}

export type LocationKind =
  | DocKind
  | "heading"
  | "requirement"
  | "delta"
  | "anchor"
  | "lines"
  | "frontmatter";

export interface DocLocation extends LineSpan {
  readonly file: string;
  readonly kind: LocationKind;
  readonly documentKind: DocKind;
  readonly scope: DocScope;
  readonly title: string;
  readonly description: string;
  readonly lineCount: number;
  readonly status: string;
  readonly areas: readonly string[];
  readonly id?: string;
  readonly legacyAlias?: string;
  readonly slug?: string;
  readonly anchorCount?: number;
  readonly operation?: DeltaEntry["operation"];
  readonly changeId?: string;
}

export interface DocRequirementSymbol extends LineSpan {
  readonly id: string;
  readonly title: string;
  readonly legacyAlias?: string;
  readonly anchorCount: number;
  readonly operation?: DeltaEntry["operation"];
}

function requirementSymbol(block: DocRequirement): DocRequirementSymbol {
  return {
    id: block.id,
    title: block.title,
    startLine: block.line,
    endLine: block.endLine,
    anchorCount: block.anchors.length,
    ...(block.legacyAlias === undefined ? {} : { legacyAlias: block.legacyAlias }),
    ...(isDelta(block) ? { operation: block.operation } : {}),
  };
}

function location(
  doc: DocumentNode,
  kind: LocationKind,
  span: LineSpan,
  title: string,
): DocLocation {
  return {
    file: doc.file,
    startLine: span.startLine,
    endLine: span.endLine,
    kind,
    documentKind: doc.kind,
    scope: doc.scope,
    title,
    description: doc.description,
    lineCount: span.endLine - span.startLine + 1,
    status: doc.status,
    areas: doc.areas,
    ...(doc.change === undefined ? {} : { changeId: doc.change.meta.id }),
  };
}

function whole(doc: DocumentNode): DocLocation {
  return {
    ...location(doc, doc.kind, { startLine: 1, endLine: doc.ast.lineCount }, doc.title),
    ...(doc.id === undefined ? {} : { id: doc.id }),
  };
}

function requirementLocation(doc: DocumentNode, block: DocRequirement, slug?: string): DocLocation {
  const symbol = requirementSymbol(block);
  return {
    ...location(doc, isDelta(block) ? "delta" : "requirement", symbol, block.title),
    ...symbol,
    ...(slug === undefined ? {} : { slug }),
  };
}

function headingLocation(doc: DocumentNode, heading: DocHeading): DocLocation {
  const requirement = doc.requirements.find((block) => block.line === heading.startLine);
  return requirement === undefined
    ? { ...location(doc, "heading", heading, heading.text), slug: heading.slug }
    : requirementLocation(doc, requirement, heading.slug);
}

export class DocQueryError extends Error {
  readonly errorClass: "diagnostic" | "conflict";
  readonly target: string;
  readonly candidates: readonly DocLocation[];

  constructor(target: string, candidates: readonly DocLocation[] = []) {
    super(
      candidates.length === 0
        ? `No document target found for ${JSON.stringify(target)}.`
        : `Ambiguous document target ${JSON.stringify(target)}: ${candidates.map((candidate) => `${candidate.file}#L${candidate.startLine}`).join(", ")}.`,
    );
    this.target = target;
    this.errorClass = candidates.length === 0 ? "diagnostic" : "conflict";
    this.candidates = candidates;
  }
}

/** Normalize a repository-relative path without walking above the root or
 * interpreting it as a host path. Root-relative links are rooted at the repo.
 */
function repoPath(raw: string, base = "", allowRoot = false): string | undefined {
  if (raw.includes("\\") || raw.startsWith("//")) return undefined;
  const parts = raw.startsWith("/") ? [] : base.split("/").filter(Boolean);
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.pop() === undefined) return undefined;
    } else if (part.toLowerCase() === ".git") return undefined;
    else parts.push(part);
  }
  const path = parts.join("/");
  return (allowRoot && path === "") || isSpecRepoPath(path) ? path : undefined;
}

function knownPath(graph: DocGraph, target: string): string | undefined {
  if (target.startsWith("/")) return undefined;
  const raw = repoPath(target);
  if (raw !== undefined && graph.paths.has(raw)) return raw;
  const decodedTarget = decodeDestination(target);
  if (decodedTarget.startsWith("/")) return undefined;
  const decoded = repoPath(decodedTarget);
  return decoded !== undefined && graph.paths.has(decoded) ? decoded : undefined;
}

interface Selection {
  readonly doc: DocumentNode;
  readonly location: DocLocation;
  readonly requirement?: DocRequirement;
}

function selectedRequirement(doc: DocumentNode, block: DocRequirement, slug?: string): Selection {
  return { doc, location: requirementLocation(doc, block, slug), requirement: block };
}

function fragmentSelections(doc: DocumentNode, fragment: string): readonly Selection[] {
  const line = parseLineAnchor(fragment);
  if (line !== undefined)
    return line.endLine <= doc.ast.lineCount
      ? [{ doc, location: location(doc, "lines", line, doc.title) }]
      : [];
  const matches: Selection[] = [];
  for (const heading of doc.ast.headings) {
    if (heading.slug !== fragment) continue;
    const requirement = doc.requirements.find((block) => block.line === heading.startLine);
    matches.push(
      requirement === undefined
        ? { doc, location: headingLocation(doc, heading) }
        : selectedRequirement(doc, requirement, heading.slug),
    );
  }
  for (const anchor of doc.ast.anchors) {
    if (anchor.name === fragment)
      matches.push({
        doc,
        location: { ...location(doc, "anchor", anchor, anchor.name), slug: anchor.name },
      });
  }
  return matches;
}

// Match exactly the basename/prefix boundary used by spec validation's
// localRefExists. "adr-ab" matches "adr-ab-name.md", not "adr-abcd.md".
function matchesAdrRef(doc: DocumentNode, ref: string): boolean {
  const name = stem(doc.file);
  return (
    doc.kind === "adr" &&
    /^adr-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ref) &&
    (name === ref || name.startsWith(ref + "-"))
  );
}

function symbolMatches(graph: DocGraph, target: string): readonly Selection[] {
  const needle = target.toLowerCase();
  const live: { doc: DocumentNode; block: RequirementBlock }[] = [];
  const deltas: { doc: DocumentNode; block: DeltaEntry }[] = [];
  const matches: Selection[] = [];
  for (const doc of graph.documents.values()) {
    if (
      (doc.kind === "adr" && matchesAdrRef(doc, needle)) ||
      (doc.kind === "change" && doc.id === needle)
    )
      matches.push({ doc, location: whole(doc) });
    for (const block of doc.requirements) {
      if (isDelta(block)) deltas.push({ doc, block });
      else live.push({ doc, block });
    }
  }
  const liveIds = new Map<string, typeof live>();
  for (const entry of live) {
    const prior = liveIds.get(entry.block.id) ?? [];
    prior.push(entry);
    liveIds.set(entry.block.id, prior);
  }
  const symbol = (block: DocRequirement) =>
    block.id === needle || block.legacyAlias?.toLowerCase() === needle;
  for (const { doc, block } of live)
    if (symbol(block)) matches.push(selectedRequirement(doc, block));
  for (const { doc, block } of deltas) {
    if (!symbol(block)) continue;
    const definitions = liveIds.get(block.id) ?? [];
    // MODIFIED/REMOVED deltas reference the existing declaration rather than
    // defining a second symbol. An exactly integrated ADDED delta is also
    // the same declaration; a competing addition is an actual conflict.
    if (definitions.length > 0 && block.operation !== "ADDED") {
      for (const entry of definitions)
        if (!symbol(entry.block) && !matches.some((match) => match.requirement === entry.block))
          matches.push(selectedRequirement(entry.doc, entry.block));
      continue;
    }
    if (
      block.operation === "ADDED" &&
      deltas.filter((entry) => entry.block.id === block.id && entry.block.operation === "ADDED")
        .length === 1 &&
      doc.change !== undefined &&
      deltaIntegrated(
        doc.change,
        block,
        graph.index.livingSpecs.flatMap((spec) =>
          spec.requirements.filter((req) => req.id === block.id),
        ),
      )
    )
      continue;
    matches.push(selectedRequirement(doc, block));
  }
  return matches;
}

function choose(target: string, matches: readonly Selection[]): Selection {
  if (matches.length !== 1 || matches[0] === undefined)
    throw new DocQueryError(
      target,
      matches.map((match) => match.location),
    );
  return matches[0];
}

function resolveDocTarget(graph: DocGraph, target: string): Selection {
  const path = knownPath(graph, target);
  const doc = path === undefined ? undefined : graph.documents.get(path);
  if (doc !== undefined) return { doc, location: whole(doc) };
  // Prefer a real filename, then the longest real path prefix (a filename
  // itself may contain '#'). URI-encoded filenames also work.
  for (let hash = target.lastIndexOf("#"); hash >= 0; hash = target.lastIndexOf("#", hash - 1)) {
    const file = knownPath(graph, target.slice(0, hash));
    const node = file === undefined ? undefined : graph.documents.get(file);
    if (node !== undefined)
      return choose(target, fragmentSelections(node, decodeDestination(target.slice(hash + 1))));
    if (hash === 0) break;
  }
  return choose(target, symbolMatches(graph, target));
}

export interface DocOutline {
  readonly file: string;
  readonly lineCount: number;
  readonly headings: readonly DocHeading[];
  readonly requirements: readonly DocRequirementSymbol[];
  readonly frontmatter?: MarkdownDocument["frontmatter"];
  readonly anchors: MarkdownDocument["anchors"];
  readonly autoIndexSpans: readonly LineSpan[];
}

export function outlineDoc(graph: DocGraph, file: string): DocOutline {
  const path = knownPath(graph, file);
  const doc = path === undefined ? undefined : graph.documents.get(path);
  if (!doc) throw new DocQueryError(file);
  return {
    file: doc.file,
    lineCount: doc.ast.lineCount,
    headings: doc.ast.headings,
    requirements: doc.requirements.map(requirementSymbol),
    ...(doc.ast.frontmatter === undefined ? {} : { frontmatter: doc.ast.frontmatter }),
    anchors: doc.ast.anchors,
    autoIndexSpans: doc.ast.autoIndexSpans,
  };
}

export interface DocShow extends DocLocation {
  readonly text?: string;
}

export function showDoc(graph: DocGraph, target: string, spanOnly = false): DocShow {
  const selected = resolveDocTarget(graph, target);
  return {
    ...selected.location,
    ...(spanOnly
      ? {}
      : { text: markdownSlice(selected.doc.source, selected.doc.ast, selected.location) }),
  };
}

export interface DocFindFilters {
  readonly text?: string;
  readonly scope?: "all" | DocScope;
  readonly areas?: readonly string[];
  readonly status?: DocStatus;
  readonly kind?: DocKind;
  readonly unverified?: boolean;
  readonly in?: DocSearchRegion;
}

export interface DocFindResult {
  readonly matches: readonly DocLocation[];
}

function within(inner: LineSpan, outer: LineSpan): boolean {
  return inner.startLine >= outer.startLine && inner.endLine <= outer.endLine;
}

function overlaps(a: LineSpan, b: LineSpan): boolean {
  return a.startLine <= b.endLine && b.startLine <= a.endLine;
}

function folded(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function frontmatterText(doc: DocumentNode): string[] {
  return Object.entries(doc.ast.frontmatter?.fields ?? {}).flatMap(([key, value]) => [
    key,
    ...(typeof value === "string" ? [value] : value),
  ]);
}

/** Search only parsed regions. No source/digest string or literal block is a
 * search haystack. Exact symbol/alias matches sort ahead of substring matches.
 */
export function findDocs(graph: DocGraph, filters: DocFindFilters = {}): DocFindResult {
  const needle = folded(filters.text ?? "");
  const matches: { match: DocLocation; rank: number }[] = [];
  const add = (match: DocLocation, haystack: readonly string[], exact = true) => {
    const rank =
      exact &&
      needle !== "" &&
      (match.id?.toLowerCase() === needle || match.legacyAlias?.toLowerCase() === needle)
        ? match.kind === "delta"
          ? 1
          : 2
        : 0;
    if (needle === "" || rank > 0 || haystack.some((value) => folded(value).includes(needle)))
      matches.push({ match, rank });
  };
  const region = filters.in;
  for (const doc of graph.documents.values()) {
    if (filters.scope !== undefined && filters.scope !== "all" && filters.scope !== doc.scope)
      continue;
    if (filters.kind !== undefined && filters.kind !== doc.kind) continue;
    if (filters.status !== undefined && filters.status !== doc.status) continue;
    if (filters.areas?.length && !doc.areas.some((area) => filters.areas?.includes(area))) continue;

    const headings = doc.ast.headings.map((heading) => heading.text);
    const body = doc.ast.body.map((paragraph) => paragraph.text);
    if (!filters.unverified) {
      if (region === "headings") {
        for (const heading of doc.ast.headings) add(headingLocation(doc, heading), [heading.text]);
      } else if (region === "frontmatter") {
        if (doc.ast.frontmatter !== undefined)
          add(
            location(doc, "frontmatter", doc.ast.frontmatter, doc.title),
            frontmatterText(doc),
            false,
          );
      } else if (region === "body") {
        if (body.length > 0) add(whole(doc), body, false);
      } else if (region === undefined) {
        add(whole(doc), [
          doc.file,
          doc.title,
          doc.description,
          doc.id ?? "",
          doc.status,
          ...doc.areas,
          ...frontmatterText(doc),
          ...headings,
          ...body,
        ]);
      }
    }
    if (
      region === "requirements" ||
      filters.unverified ||
      (needle !== "" && (region === undefined || region === "body"))
    ) {
      if (region === "frontmatter") continue; // requirement blocks have no frontmatter region
      for (const block of doc.requirements) {
        if (filters.unverified && block.anchors.length > 0) continue;
        const match = requirementLocation(doc, block);
        const reqHeadings = doc.ast.headings
          .filter(
            (heading) => heading.startLine >= block.line && heading.startLine <= block.endLine,
          )
          .map((heading) => heading.text);
        const reqBody = doc.ast.body
          .filter((paragraph) => within(paragraph, match))
          .map((paragraph) => paragraph.text);
        if (region === "body") {
          if (reqBody.length > 0) add(match, reqBody, false);
        } else if (region === "headings") {
          if (reqHeadings.length > 0) add(match, reqHeadings);
        } else
          add(match, [block.id, block.legacyAlias ?? "", block.title, ...reqHeadings, ...reqBody]);
      }
    }
  }
  return {
    matches: matches
      .toSorted(
        (a, b) =>
          b.rank - a.rank ||
          (a.match.file < b.match.file ? -1 : a.match.file > b.match.file ? 1 : 0) ||
          a.match.startLine - b.match.startLine,
      )
      .map(({ match }) => match),
  };
}

export interface MarkdownReference extends DocLink {
  readonly file: string;
  readonly targetFile: string;
  readonly fragment?: string;
}

export interface SpecTargetReference {
  readonly changeId: string;
  readonly file: string;
  readonly relation: "target" | "ref";
  readonly target: string;
}

export interface VerificationReference extends Anchor {
  readonly requirementId?: string;
  readonly changeId?: string;
}

export interface DocRefsResult {
  readonly file: string;
  readonly target: string;
  readonly markdownLinks: readonly MarkdownReference[];
  readonly activeChangeDeltas: readonly DocLocation[];
  readonly specTargets: readonly SpecTargetReference[];
  readonly verifiedByAnchors: readonly VerificationReference[];
  readonly coveredAreas: readonly string[];
}

export function isExternalDocLink(destination: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(destination);
}

/** Resolve a local link even when its target does not exist. Deleted paths
 * remain useful edges for changed-file filtering. */
export function localDestination(
  file: string,
  raw: string,
): { targetFile: string; fragment?: string } | undefined {
  if (isExternalDocLink(raw)) return undefined;
  const hash = raw.indexOf("#");
  const path = (hash < 0 ? raw : raw.slice(0, hash)).split("?", 1)[0] ?? "";
  const targetFile =
    path === ""
      ? file
      : repoPath(decodeDestination(path), file.split("/").slice(0, -1).join("/"), true);
  if (targetFile === undefined) return undefined;
  const fragment = hash < 0 ? "" : decodeDestination(raw.slice(hash + 1));
  return {
    targetFile,
    ...(fragment === "" ? {} : { fragment }),
  };
}

export function localLink(doc: DocumentNode, link: DocLink): MarkdownReference | undefined {
  const resolved = localDestination(doc.file, link.destination);
  return resolved === undefined ? undefined : { ...link, file: doc.file, ...resolved };
}

function fileSelection(selected: Selection): boolean {
  return selected.location.kind === selected.doc.kind;
}

function anchorTargetsPath(anchor: Anchor, path: string): boolean {
  if (anchor.kind !== "test" && anchor.kind !== "story") return false;
  return anchorFileHint(anchor.value)?.path === path;
}

/** Incoming structural references; do not run checks or infer bare test
 * identities to be file paths. Area coverage comes from the declared globs.
 */
export function refsForDoc(graph: DocGraph, target: string): DocRefsResult {
  const path = knownPath(graph, target);
  const selected =
    path !== undefined && !graph.documents.has(path) ? undefined : resolveDocTarget(graph, target);
  const file = selected?.doc.file ?? path;
  if (file === undefined) throw new DocQueryError(target);
  const fullFile = selected === undefined || fileSelection(selected);
  const selection = selected?.location;
  const inSelection = (span: LineSpan) =>
    fullFile || (selection !== undefined && overlaps(span, selection));
  const selectedIds = new Set(
    selected?.doc.requirements
      .filter((block) => inSelection({ startLine: block.line, endLine: block.endLine }))
      .map((block) => block.id) ?? [],
  );
  const markdownLinks: MarkdownReference[] = [];
  const activeChangeDeltas: DocLocation[] = [];
  const specTargets: SpecTargetReference[] = [];
  const verifiedByAnchors: VerificationReference[] = [];
  for (const doc of graph.documents.values()) {
    for (const link of doc.ast.links) {
      const incoming = localLink(doc, link);
      if (incoming?.targetFile !== file) continue;
      if (
        fullFile ||
        (selected !== undefined &&
          incoming.fragment !== undefined &&
          fragmentSelections(selected.doc, incoming.fragment).some(({ location: linked }) =>
            linked.kind === "lines"
              ? inSelection(linked)
              : inSelection({ startLine: linked.startLine, endLine: linked.startLine }),
          ))
      )
        markdownLinks.push(incoming);
    }
    for (const anchor of doc.anchors) {
      if (
        !(
          (doc.file === file && inSelection({ startLine: anchor.line, endLine: anchor.line })) ||
          (fullFile && anchorTargetsPath(anchor, file))
        )
      )
        continue;
      const requirement = doc.requirements.find(
        (block) => block.line <= anchor.line && anchor.line <= block.endLine,
      );
      verifiedByAnchors.push({
        ...anchor,
        ...(requirement === undefined ? {} : { requirementId: requirement.id }),
        ...(doc.change === undefined ? {} : { changeId: doc.change.meta.id }),
      });
    }
  }
  for (const change of graph.index.changes) {
    const doc = graph.documents.get(change.markdownPath);
    if (!doc) continue;
    for (const delta of change.deltas) {
      if (
        selectedIds.has(delta.id) ||
        (fullFile &&
          ((change.meta.targets.length === 1 && change.meta.targets[0] === file) ||
            delta.anchors.some((anchor) => anchorTargetsPath(anchor, file))))
      )
        activeChangeDeltas.push(requirementLocation(doc, delta));
    }
    if (change.meta.targets.includes(file))
      specTargets.push({
        changeId: change.meta.id,
        file: change.metadataPath,
        relation: "target",
        target: file,
      });
    for (const ref of change.meta.refs ?? []) {
      if (
        selected !== undefined &&
        (matchesAdrRef(selected.doc, ref) ||
          (selected.doc.kind === "change" && selected.doc.id === ref))
      )
        specTargets.push({
          changeId: change.meta.id,
          file: change.metadataPath,
          relation: "ref",
          target: ref,
        });
    }
  }
  return {
    file,
    target,
    markdownLinks,
    activeChangeDeltas,
    specTargets,
    verifiedByAnchors,
    coveredAreas: unique([
      ...pathAreas(file, [graph.index.config, graph.headConfig]),
      ...(selected?.doc.areas ?? []),
    ]),
  };
}
