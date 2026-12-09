// Independent documentation AST. One CommonMark block walk, followed by
// inline recognition within the collected blocks (forward reference labels
// need the complete definition table). Nothing here reads files, renders
// HTML, validates SDD, or changes the frozen normative Markdown parser.

import { parseFrontmatter, type Frontmatter, type LineSpan } from "./frontmatter.ts";
import {
  consumeDefinitions,
  decodeDestination,
  readHtmlTag,
  scanHtmlAnchors,
  scanInline,
  type InlineLink,
  type OffsetSpan,
  type References,
} from "./inline.ts";

export type { Frontmatter, FrontmatterValue, LineSpan } from "./frontmatter.ts";

export interface DocHeading extends LineSpan {
  readonly level: number;
  readonly text: string;
  readonly slug: string;
  /** Inclusive section size, including descendants and separator lines. */
  readonly lineCount: number;
}

export interface DocAnchor extends LineSpan {
  readonly name: string;
}

export interface DocLink extends LineSpan, Omit<InlineLink, "start" | "end" | "destinationSpan"> {
  /** Percent-decoded display target. Keep destination for URI component splitting. */
  readonly target: string;
}

/** Writable destination in the original source, not a reference usage.
 * Offsets are UTF-16 string indices and exclude brackets and titles. */
export interface MarkdownDestination extends LineSpan, OffsetSpan {
  readonly destination: string;
}

export interface DocBody extends LineSpan {
  /** Searchable paragraph/list/quote text (no literal blocks or definition syntax). */
  readonly text: string;
}

export interface MarkdownDocument {
  readonly lineCount: number;
  /** Original source offsets, including CRLF/BOM; no synthetic EOF line. */
  readonly lineOffsets: readonly number[];
  readonly frontmatter?: Frontmatter;
  readonly headings: readonly DocHeading[];
  readonly anchors: readonly DocAnchor[];
  readonly links: readonly DocLink[];
  readonly body: readonly DocBody[];
  readonly autoIndexSpans: readonly LineSpan[];
  /** Fences terminated by a container boundary or EOF, without a closing marker. */
  readonly unclosedFences: readonly LineSpan[];
}

function sourceLines(text: string): { lines: string[]; offsets: number[] } {
  const lines: string[] = [];
  const offsets = [0];
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g)) {
    lines.push(match[0].replace(/(?:\r\n|\r|\n)$/, ""));
    offsets.push(match.index + match[0].length);
  }
  if (lines[0] !== undefined) lines[0] = lines[0].replace(/^\uFEFF/, "");
  return { lines, offsets };
}

/** Slice exactly what the caller supplied, retaining original line endings. */
export function markdownSlice(text: string, doc: MarkdownDocument, span: LineSpan): string {
  return text.slice(doc.lineOffsets[span.startLine - 1], doc.lineOffsets[span.endLine]);
}

function indentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width++;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

function trimIndent(line: string): string {
  return line.replace(/^[ \t]*/, "");
}

function removeIndent(line: string, columns: number): string {
  let i = 0;
  let width = 0;
  while (width < columns && i < line.length) {
    const ch = line[i];
    if (ch === " ") width++;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
    i++;
  }
  return " ".repeat(Math.max(0, width - columns)) + line.slice(i);
}

const BLANK = /^[ \t]*$/;
const THEMATIC = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT = /^(?:=+|-+)[ \t]*$/;

type Literal =
  | { readonly kind: "fence"; readonly marker: string; readonly length: number }
  | { readonly kind: "html"; readonly terminator: RegExp | "blank" };

function fenceStart(text: string): Literal | undefined {
  const match = /^(`{3,}|~{3,})(.*)$/.exec(text);
  const marker = match?.[1];
  if (!marker || (marker[0] === "`" && match[2]?.includes("`"))) return undefined;
  return { kind: "fence", marker: marker[0] ?? "", length: marker.length };
}

const BLOCK_TAG =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|\/?>|$)/i;

function htmlStart(text: string, inParagraph: boolean): Literal | undefined {
  // CommonMark types 1–5 terminate by marker; types 6/7 end at a blank
  // line. Type 7 is the only HTML block that cannot interrupt a paragraph.
  if (/^<(?:pre|script|style|textarea)(?:[ \t]|>|$)/i.test(text))
    return { kind: "html", terminator: /<\/(?:pre|script|style|textarea)>/i };
  if (text.startsWith("<!--")) return { kind: "html", terminator: /-->/ };
  if (text.startsWith("<?")) return { kind: "html", terminator: /\?>/ };
  if (text.startsWith("<![CDATA[")) return { kind: "html", terminator: /\]\]>/ };
  if (/^<![A-Za-z]/.test(text)) return { kind: "html", terminator: />/ };
  if (BLOCK_TAG.test(text) || (!inParagraph && readHtmlTag(text) === text.trimEnd()))
    return { kind: "html", terminator: "blank" };
  return undefined;
}

function endsLiteral(block: Literal, relative: string): boolean {
  if (block.kind === "html")
    return block.terminator === "blank" ? BLANK.test(relative) : block.terminator.test(relative);
  if (indentWidth(relative) >= 4) return false;
  const marker = /^(`+|~+)[ \t]*$/.exec(trimIndent(relative))?.[1];
  return marker !== undefined && marker[0] === block.marker && marker.length >= block.length;
}

interface Atx {
  readonly level: number;
  readonly text: string;
  readonly offset: number;
}

function atx(text: string): Atx | undefined {
  const match = /^(#{1,6})(?:[ \t]+(.*)|$)/.exec(text);
  if (match?.[1] === undefined) return undefined;
  const raw = match[2] ?? "";
  const content = raw.trimEnd();
  return {
    level: match[1].length,
    text: (/^#+$/.test(content) ? "" : content.replace(/[ \t]+#+$/, "")).trim(),
    offset: match[0].length - raw.trimStart().length,
  };
}

type Container = { readonly kind: "quote" } | { readonly kind: "list"; readonly indent: number };

function stripQuote(text: string): string | undefined {
  if (indentWidth(text) >= 4) return undefined;
  const marker = /^[ \t]*>[ \t]?/.exec(text)?.[0];
  if (!marker) return undefined;
  // The optional space following > consumes one column, not an entire tab stop.
  const extra = marker.endsWith("\t") ? 3 - ((indentWidth(marker) + 1) % 4) : 0;
  return " ".repeat(extra) + text.slice(marker.length);
}

interface ListStart {
  readonly indent: number;
  readonly content: string;
}

function listStart(relative: string, inParagraph: boolean): ListStart | undefined {
  const width = indentWidth(relative);
  const text = trimIndent(relative);
  if (width >= 4 || THEMATIC.test(text)) return undefined;
  const match = /^([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/.exec(text);
  if (!match?.[1]) return undefined;
  const content = match[3] ?? "";
  if (inParagraph && (content.trim() === "" || (/^\d/.test(match[1]) && !/^1[.)]$/.test(match[1]))))
    return undefined;
  const base = width + match[1].length;
  const padding = indentWidth(" ".repeat(base) + (match[2] ?? "")) - base;
  return {
    indent: base + (padding >= 1 && padding <= 4 ? padding : 1),
    content: " ".repeat(Math.max(0, padding > 4 ? padding - 1 : 0)) + content,
  };
}

function lazyContinuation(relative: string): boolean {
  const text = trimIndent(relative);
  return (
    !BLANK.test(relative) &&
    (indentWidth(relative) >= 4 ||
      (!fenceStart(text) &&
        !atx(text) &&
        !THEMATIC.test(text) &&
        !htmlStart(text, true) &&
        stripQuote(relative) === undefined &&
        listStart(relative, true) === undefined))
  );
}

interface LogicalLine {
  readonly line: number;
  readonly text: string;
}

interface SourceLine extends LogicalLine {
  readonly offset: number;
}

interface Block {
  readonly lines: readonly SourceLine[];
  readonly level?: number;
  readonly endLine: number;
}

class Slugs {
  readonly used = new Set<string>();
  readonly suffixes = new Map<string, number>();

  next(text: string): string {
    // GitHub preserves letters, numbers, combining marks, underscores and
    // hyphens. Punctuation and emoji are dropped (including variation/keycap
    // marks); each space becomes a hyphen, even repeated/trailing spaces.
    const base = text
      .toLowerCase()
      .replace(/[\ufe0e\ufe0f\u20e3]/g, "")
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
      .replaceAll(" ", "-");
    let slug = base;
    let suffix = this.suffixes.get(base) ?? 0;
    while (this.used.has(slug)) slug = `${base}-${++suffix}`;
    this.suffixes.set(base, suffix);
    this.used.add(slug);
    return slug;
  }
}

/** GitHub line anchors are one-based inclusive ranges, not heading slugs. */
export function parseLineAnchor(fragment: string): LineSpan | undefined {
  const match = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(fragment);
  if (!match) return undefined;
  const startLine = Number(match[1]);
  const endLine = Number(match[2] ?? match[1]);
  return Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine) && endLine >= startLine
    ? { startLine, endLine }
    : undefined;
}

/** Map logical inline offsets (including newlines) back to original line numbers. */
function logicalLineMapper(lines: readonly LogicalLine[]): {
  lineAt(offset: number): number;
  positionAt(offset: number): number;
} {
  const starts: number[] = [];
  let position = 0;
  for (const line of lines) {
    starts.push(position);
    position += line.text.length + 1;
  }
  const indexAt = (offset: number) => {
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle;
    }
    return low;
  };
  return {
    lineAt: (offset) => lines[indexAt(offset)]?.line ?? 1,
    positionAt: (offset) => {
      const index = indexAt(offset);
      const line = lines[index];
      if (line === undefined || !("offset" in line)) throw new Error("Missing source position.");
      return (line as SourceLine).offset + offset - (starts[index] ?? 0);
    },
  };
}

function sectionHeadings(
  headings: readonly Omit<DocHeading, "lineCount">[],
  lineCount: number,
): DocHeading[] {
  const sections: DocHeading[] = [];
  const stack: number[] = [];
  const close = (endLine: number) => {
    const index = stack.pop();
    const section = index === undefined ? undefined : sections[index];
    if (section && index !== undefined)
      sections[index] = { ...section, endLine, lineCount: endLine - section.startLine + 1 };
  };
  for (const heading of headings) {
    while (stack.length > 0 && (sections[stack.at(-1) ?? -1]?.level ?? 0) >= heading.level)
      close(heading.startLine - 1);
    stack.push(sections.length);
    sections.push({ ...heading, lineCount: heading.endLine - heading.startLine + 1 });
  }
  while (stack.length > 0) close(lineCount);
  return sections;
}

/** Pure documentation scanner; deliberately independent of parseSpecMarkdown. */
export function scanMarkdown(
  text: string,
  onDestination?: (site: MarkdownDestination) => void,
): MarkdownDocument {
  const { lines, offsets } = sourceLines(text);
  const frontmatter = parseFrontmatter(lines);
  const definitions: References = new Map();
  const blocks: Block[] = [];
  const anchors: DocAnchor[] = [];
  const autoIndexSpans: LineSpan[] = [];
  const unclosedFences: LineSpan[] = [];
  const markerStarts: number[] = [];
  let containers: Container[] = [];
  let paragraph: SourceLine[] = [];
  let literal: Literal | undefined;
  let fenceLine = 0;
  let htmlLines: LogicalLine[] | undefined;

  const flushHtml = () => {
    if (htmlLines === undefined) return;
    const { lineAt } = logicalLineMapper(htmlLines);
    for (const anchor of scanHtmlAnchors(htmlLines.map((line) => line.text).join("\n"))) {
      anchors.push({
        name: anchor.name,
        startLine: lineAt(anchor.start),
        endLine: lineAt(anchor.end - 1),
      });
    }
    htmlLines = undefined;
  };

  const sourceLine = (index: number, content: string, offset: number): SourceLine => ({
    line: index + 1,
    text: content,
    offset: (offsets[index] ?? 0) + (index === 0 && text.startsWith("\uFEFF") ? 1 : 0) + offset,
  });

  function reportDestination(
    mapper: ReturnType<typeof logicalLineMapper>,
    site: OffsetSpan & { destination: string; destinationSpan: OffsetSpan },
  ): void {
    onDestination?.({
      destination: site.destination,
      start: mapper.positionAt(site.destinationSpan.start),
      end: mapper.positionAt(site.destinationSpan.end),
      startLine: mapper.lineAt(site.start),
      endLine: mapper.lineAt(site.end - 1),
    });
  }

  const flush = (level?: number, endLine?: number) => {
    if (paragraph.length === 0) return false;
    const mapper = logicalLineMapper(paragraph);
    const consumed = consumeDefinitions(
      paragraph.map((line) => line.text),
      definitions,
      onDestination === undefined ? undefined : (site) => reportDestination(mapper, site),
    );
    const content = paragraph.slice(consumed);
    if (content.length > 0)
      blocks.push({
        lines: content,
        ...(level === undefined ? {} : { level }),
        endLine: endLine ?? content.at(-1)?.line ?? 1,
      });
    paragraph = [];
    return content.length > 0;
  };

  for (let index = frontmatter?.endLine ?? 0; index < lines.length; index++) {
    const line = index + 1;
    let relative = lines[index] ?? "";
    let matched = 0;
    let lazy = false;
    for (const container of containers) {
      if (container.kind === "quote") {
        const stripped = stripQuote(relative);
        if (stripped === undefined) break;
        relative = stripped;
      } else {
        if (!BLANK.test(relative) && indentWidth(relative) < container.indent) break;
        relative = removeIndent(relative, container.indent);
      }
      matched++;
    }
    if (matched < containers.length) {
      const siblingList =
        containers[matched]?.kind === "list" && listStart(relative, false) !== undefined;
      if (!siblingList && paragraph.length > 0 && lazyContinuation(relative)) lazy = true;
      else {
        flush();
        containers = containers.slice(0, matched);
        flushHtml();
        if (literal?.kind === "fence")
          unclosedFences.push({ startLine: fenceLine, endLine: line - 1 });
        literal = undefined;
      }
    }

    if (literal) {
      if (endsLiteral(literal, relative)) {
        flushHtml();
        literal = undefined;
      } else htmlLines?.push({ line, text: relative });
      continue;
    }
    if (BLANK.test(relative)) {
      flush();
      continue;
    }
    // A setext underline belongs to the preceding paragraph in this container,
    // before a thematic break or a one-character list marker can claim it.
    if (
      !lazy &&
      paragraph.length > 0 &&
      indentWidth(relative) < 4 &&
      SETEXT.test(trimIndent(relative))
    ) {
      const level = trimIndent(relative).startsWith("=") ? 1 : 2;
      if (flush(level, line) || level === 2) continue;
      // A definition-only paragraph cannot become a setext heading. An
      // equals-sign underline with no remaining text is itself prose.
    }

    while (indentWidth(relative) < 4) {
      if (lazy) break;
      const quote = stripQuote(relative);
      if (quote !== undefined) {
        flush();
        containers.push({ kind: "quote" });
        relative = quote;
        continue;
      }
      const list = listStart(relative, paragraph.length > 0);
      if (!list) break;
      flush();
      containers.push({ kind: "list", indent: list.indent });
      relative = list.content;
    }

    if (BLANK.test(relative)) {
      flush();
      continue;
    }
    // Indented code cannot interrupt a paragraph.
    if (indentWidth(relative) >= 4) {
      if (paragraph.length > 0) {
        const content = trimIndent(relative);
        paragraph.push(sourceLine(index, content, (lines[index]?.length ?? 0) - content.length));
      }
      continue;
    }
    const content = trimIndent(relative);
    const fence = fenceStart(content);
    if (fence !== undefined) {
      flush();
      literal = fence;
      fenceLine = line;
      continue;
    }
    const html = htmlStart(content, paragraph.length > 0);
    if (html) {
      flush();
      const marker = /^<!-- vasco:auto-index:(start|end) -->[ \t]*$/.exec(content)?.[1];
      if (marker === "start") markerStarts.push(line);
      else if (marker === "end") {
        const startLine = markerStarts.pop();
        if (startLine !== undefined) autoIndexSpans.push({ startLine, endLine: line });
      }
      // In blank-terminated HTML blocks, recognize actual anchor tags
      // separately. Never scan their contents as Markdown.
      if (html.kind === "html" && html.terminator === "blank")
        htmlLines = [{ line, text: relative }];
      if (!endsLiteral(html, relative)) literal = html;
      continue;
    }
    const heading = atx(content);
    if (heading) {
      flush();
      // Container stripping and indentation leave a suffix of the physical
      // line. ATX additionally removes the opener and optional closing hashes.
      const start = (lines[index]?.length ?? 0) - content.length + heading.offset;
      blocks.push({
        level: heading.level,
        lines: [sourceLine(index, heading.text, start)],
        endLine: line,
      });
      continue;
    }
    if (THEMATIC.test(content)) {
      flush();
      continue;
    }
    paragraph.push(
      sourceLine(index, content.trimEnd(), (lines[index]?.length ?? 0) - content.length),
    );
  }
  flush();
  flushHtml();
  if (literal?.kind === "fence")
    unclosedFences.push({ startLine: fenceLine, endLine: lines.length });

  const headings: Omit<DocHeading, "lineCount">[] = [];
  const links: DocLink[] = [];
  const body: DocBody[] = [];
  const slugs = new Slugs();
  for (const block of blocks) {
    const startLine = block.lines[0]?.line ?? 1;
    const endLine = block.endLine;
    const inline = scanInline(block.lines.map((line) => line.text).join("\n"), definitions);
    const mapper = logicalLineMapper(block.lines);
    const { lineAt } = mapper;
    for (const { start, end, destinationSpan, ...link } of inline.links) {
      if (destinationSpan !== undefined)
        reportDestination(mapper, { start, end, destinationSpan, destination: link.destination });
      links.push({
        ...link,
        target: decodeDestination(link.destination),
        startLine: lineAt(start),
        endLine: lineAt(end - 1),
      });
    }
    for (const anchor of inline.anchors)
      anchors.push({
        name: anchor.name,
        startLine: lineAt(anchor.start),
        endLine: lineAt(anchor.end - 1),
      });
    if (block.level !== undefined) {
      const headingText = inline.text.replace(/\n/g, " ").trim();
      headings.push({
        level: block.level,
        text: headingText,
        slug: slugs.next(headingText),
        startLine,
        endLine,
      });
    } else if (inline.text.trim() !== "") body.push({ text: inline.text, startLine, endLine });
  }
  return {
    lineCount: lines.length,
    lineOffsets: offsets,
    ...(frontmatter === undefined ? {} : { frontmatter }),
    headings: sectionHeadings(headings, lines.length),
    anchors: anchors.toSorted((a, b) => a.startLine - b.startLine),
    links,
    body,
    autoIndexSpans: autoIndexSpans.toSorted((a, b) => a.startLine - b.startLine),
    unclosedFences,
  };
}
