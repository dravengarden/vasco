// CommonMark block recognition for normative headings and Verified-by lines.
// This is a block scanner, not a renderer: inline Markdown is preserved verbatim.
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { decodeSpecText } from "./digest.ts";
import type { Anchor, AnchorKind, DeltaEntry, RequirementBlock } from "./model.ts";

interface Heading {
  readonly level: number;
  readonly text: string;
}

interface MarkdownLine {
  readonly text: string;
  /** Text available for semantic parsing, absent inside literal blocks. */
  readonly content?: string;
  readonly heading?: Heading;
}

type LiteralBlock =
  | { readonly type: "fence"; readonly marker: string; readonly length: number }
  | { readonly type: "html"; readonly terminator: RegExp | "blank" };

export function markdownLines(text: string): string[] {
  const lines = decodeSpecText(text)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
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

function fenceStart(text: string): LiteralBlock | undefined {
  const match = /^(`{3,}|~{3,})(.*)$/.exec(text);
  const fence = match?.[1];
  if (fence === undefined || (fence.startsWith("`") && match?.[2]?.includes("`"))) return undefined;
  return { type: "fence", marker: fence[0] ?? "", length: fence.length };
}

const HTML_BLOCK_TAG =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|\/?>|$)/i;
// CommonMark type 7: complete generic open/closing tag, no trailing text.
const HTML_TAG =
  /^(?:<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>|<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>`]+|"[^"]*"|'[^']*'))?)*[ \t]*\/?>)[ \t]*$/;

function htmlStart(text: string, inParagraph: boolean): LiteralBlock | undefined {
  // CommonMark HTML block classes 1–7. Types 1–5 terminate on their marker,
  // while 6/7 terminate at a blank line (not on their closing tag).
  if (/^<(?:pre|script|style|textarea)(?:[ \t]|>|$)/i.test(text)) {
    return { type: "html", terminator: /<\/(?:pre|script|style|textarea)>/i };
  }
  if (text.startsWith("<!--")) return { type: "html", terminator: /-->/ };
  if (text.startsWith("<?")) return { type: "html", terminator: /\?>/ };
  if (text.startsWith("<![CDATA[")) return { type: "html", terminator: /\]\]>/ };
  if (/^<![A-Z]/.test(text)) return { type: "html", terminator: />/ };
  if (HTML_BLOCK_TAG.test(text) || (!inParagraph && HTML_TAG.test(text))) {
    return { type: "html", terminator: "blank" };
  }
  return undefined;
}

function blockEnds(block: LiteralBlock, relative: string): boolean {
  if (block.type === "html") {
    return block.terminator === "blank"
      ? /^[ \t]*$/.test(relative)
      : block.terminator.test(relative);
  }
  if (indentWidth(relative) >= 4) return false;
  const match = /^(`+|~+)[ \t]*$/.exec(relative.replace(/^[ \t]*/, ""));
  const closing = match?.[1];
  return (
    closing !== undefined && closing.startsWith(block.marker) && closing.length >= block.length
  );
}

function atxHeading(text: string): Heading | undefined {
  const match = /^(#{1,6})(?:[ \t]+(.*)|$)/.exec(text);
  if (match?.[1] === undefined) return undefined;
  const content = (match[2] ?? "").replace(/[ \t]+$/, "");
  return {
    level: match[1].length,
    text: (/^#+$/.test(content) ? "" : content.replace(/[ \t]+#+$/, "")).trim(),
  };
}

/**
 * Recognize document-level headings and non-literal text. Fences close only
 * with the same character and at least the opening length. Indented blocks,
 * HTML blocks, block quotes and list-contained headings cannot introduce
 * normative headings. Ordinary list items may still contain Verified-by lines.
 */
export function scanMarkdown(text: string): readonly MarkdownLine[] {
  const output: MarkdownLine[] = [];
  let literal: LiteralBlock | undefined;
  const listIndents: number[] = [];
  let paragraphStart: number | undefined;

  for (const raw of markdownLines(text)) {
    const blank = /^[ \t]*$/.test(raw);
    let listIndent = listIndents.at(-1) ?? 0;
    // An outdent closes a list container (including any fence/HTML inside it).
    while (listIndent > 0 && indentWidth(raw) < listIndent) {
      if (blank) break;
      listIndents.pop();
      listIndent = listIndents.at(-1) ?? 0;
      literal = undefined;
      paragraphStart = undefined;
    }
    let relative = removeIndent(raw, listIndent);
    if (literal !== undefined) {
      if (blockEnds(literal, relative)) literal = undefined;
      output.push({ text: raw });
      continue;
    }
    if (blank || indentWidth(relative) >= 4 || relative.replace(/^[ \t]*/, "").startsWith(">")) {
      if (blank || relative.replace(/^[ \t]*/, "").startsWith(">")) paragraphStart = undefined;
      output.push({ text: raw });
      continue;
    }
    let content = relative.replace(/^[ \t]*/, "");
    const list = /^(?:[-+*]|\d{1,9}[.)])([ \t]+)(.+)$/.exec(content);
    if (list !== null) {
      const markerEnd = content.length - (list[1]?.length ?? 0) - (list[2]?.length ?? 0);
      const markerWidth = indentWidth(relative) + markerEnd;
      const padding = indentWidth(" ".repeat(markerWidth) + (list[1] ?? "")) - markerWidth;
      listIndent += markerWidth + (padding > 4 ? 1 : padding);
      listIndents.push(listIndent);
      relative = " ".repeat(padding > 4 ? padding - 1 : 0) + (list[2] ?? "");
      if (indentWidth(relative) >= 4 || relative.replace(/^[ \t]*/, "").startsWith(">")) {
        output.push({ text: raw });
        paragraphStart = undefined;
        continue;
      }
      content = relative.replace(/^[ \t]*/, "");
      paragraphStart = undefined;
    }

    const fence = fenceStart(content);
    if (fence !== undefined) {
      literal = fence;
      paragraphStart = undefined;
      output.push({ text: raw });
      continue;
    }
    const html = htmlStart(content, paragraphStart !== undefined);
    if (html !== undefined) {
      literal = blockEnds(html, relative) ? undefined : html;
      paragraphStart = undefined;
      output.push({ text: raw });
      continue;
    }

    const heading = listIndent === 0 ? atxHeading(content) : undefined;
    if (heading !== undefined) {
      output.push({ text: raw, content, heading });
      paragraphStart = undefined;
      continue;
    }
    if (listIndent === 0 && paragraphStart !== undefined && /^(?:=+|-+)[ \t]*$/.test(content)) {
      const first = output[paragraphStart];
      if (first !== undefined) {
        const title = output
          .slice(paragraphStart)
          .map((line) => line.content ?? "")
          .join(" ")
          .trim();
        output[paragraphStart] = {
          ...first,
          heading: { level: content.startsWith("=") ? 1 : 2, text: title },
        };
      }
      output.push({ text: raw });
      paragraphStart = undefined;
      continue;
    }
    if (/^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(content)) {
      paragraphStart = undefined;
      output.push({ text: raw });
      continue;
    }
    if (paragraphStart === undefined) paragraphStart = output.length;
    output.push({ text: raw, content });
  }
  return output;
}

interface ParsedMarkdown {
  readonly title: string | undefined;
  readonly lineCount: number;
  readonly requirements: readonly RequirementBlock[];
  readonly deltas: readonly DeltaEntry[];
  readonly anchors: readonly Anchor[];
  readonly diagnostics: readonly Diagnostic[];
}

const ID = "req-[0-9a-hjkmnp-tv-z]{6}";
const ALIAS = "(?:[ \\t]+\\(([A-Za-z][A-Za-z0-9-]*-[0-9]+)\\))?";
const REQUIREMENT_HEADING = new RegExp(`^(${ID})${ALIAS}:[ \\t]+(.+)$`);
const ADDED_HEADING = new RegExp(`^ADDED[ \\t]+(${ID})${ALIAS}:[ \\t]+(.+)$`);
const BASELINE_HEADING = new RegExp(
  `^(MODIFIED|REMOVED)[ \\t]+(${ID})${ALIAS}[ \\t]+@[ \\t]+sha256:([0-9a-f]{12}):[ \\t]+(.+)$`,
);

const ID_GUIDANCE =
  "Use req-a1b2c3 as a model with six lowercase Crockford Base32 symbols (0-9, a-z except i, l, o, u).";

function headingProblem(text: string): string {
  const suffix = /^(?:(?:ADDED|MODIFIED|REMOVED)\s+)?req-([a-zA-Z0-9]*)/.exec(text)?.[1] ?? "";
  if (suffix.length !== 6) return "Invalid requirement ID length (expected six symbols)";
  if (/[^0-9a-hjkmnp-tv-z]/.test(suffix)) return "Invalid Crockford Base32 requirement ID alphabet";
  if (/^(MODIFIED|REMOVED)\s/.test(text)) {
    const hash = /\s@\s+sha256:([^:\s]*)/.exec(text)?.[1];
    if (hash === undefined) return "Missing @ sha256: baseline";
    if (hash.length !== 12) return "Invalid baseline hash length (expected 12 digits)";
    if (!/^[a-f0-9]+$/.test(hash)) return "Baseline hash requires lowercase hexadecimal digits";
  }
  return "Invalid heading operation, alias or punctuation (expected colon, space and title)";
}

function parseAnchor(content: string, path: string, line: number): Anchor | Diagnostic | undefined {
  if (!content.startsWith("Verified-by:")) return undefined;
  const raw = content.slice("Verified-by:".length).trim();
  const match = /^(`+)([\s\S]*?)\1$/.exec(raw);
  const payload = match?.[2] ?? raw;
  const anchor = /^(test|story|check|manual):(.*)$/.exec(payload);
  if (anchor?.[1] === undefined || anchor[2] === undefined || anchor[2].trim() === "") {
    return createDiagnostic({
      code: "INVALID_ANCHOR",
      file: path,
      field: `line ${line}`,
      message: "Verified-by must name a supported, non-empty anchor.",
      fix: "Use test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>.",
    });
  }
  return { kind: anchor[1] as AnchorKind, value: anchor[2].trim(), path, line };
}

function requirementBlock(
  lines: readonly MarkdownLine[],
  start: number,
  end: number,
  path: string,
  id: string,
  title: string,
  legacyAlias: string | undefined,
  anchors: readonly Anchor[],
): RequirementBlock {
  while (end > start + 1 && /^[ \t]*$/.test(lines[end - 1]?.text ?? "")) end--;
  const raw = lines.slice(start, end).map((line) => line.text);
  return {
    id,
    title,
    ...(legacyAlias !== undefined ? { legacyAlias } : {}),
    path,
    line: start + 1,
    endLine: end,
    markdown: raw.join("\n") + "\n",
    body: raw.slice(1).join("\n") + (raw.length > 1 ? "\n" : ""),
    anchors: anchors.filter((anchor) => anchor.line >= start + 1 && anchor.line <= end),
  };
}

/** Extract normative requirements or deltas only, preserving their full block Markdown. */
export function parseSpecMarkdown(
  path: string,
  text: string,
  mode: "living" | "change",
): ParsedMarkdown {
  const lines = scanMarkdown(text);
  const diagnostics: Diagnostic[] = [];
  const anchors: Anchor[] = [];
  for (const [i, line] of lines.entries()) {
    if (line.content === undefined) continue;
    const parsed = parseAnchor(line.content, path, i + 1);
    if (parsed !== undefined) {
      if ("kind" in parsed) anchors.push(parsed);
      else diagnostics.push(parsed);
    }
  }
  const headings = lines.flatMap((line, index) =>
    line.heading !== undefined && line.heading.level <= 3 ? [{ ...line.heading, index }] : [],
  );
  const requirements: RequirementBlock[] = [];
  const deltas: DeltaEntry[] = [];
  for (const [i, heading] of headings.entries()) {
    if (heading.level !== 3) continue;
    const end = headings[i + 1]?.index ?? lines.length;
    const req = mode === "living" ? REQUIREMENT_HEADING.exec(heading.text) : null;
    const added = mode === "change" ? ADDED_HEADING.exec(heading.text) : null;
    const baseline = mode === "change" ? BASELINE_HEADING.exec(heading.text) : null;
    if (req?.[1] !== undefined && req[3] !== undefined) {
      requirements.push(
        requirementBlock(lines, heading.index, end, path, req[1], req[3], req[2], anchors),
      );
    } else if (added?.[1] !== undefined && added[3] !== undefined) {
      deltas.push({
        ...requirementBlock(lines, heading.index, end, path, added[1], added[3], added[2], anchors),
        operation: "ADDED",
      });
    } else if (
      baseline?.[2] !== undefined &&
      baseline[4] !== undefined &&
      baseline[5] !== undefined
    ) {
      deltas.push({
        ...requirementBlock(
          lines,
          heading.index,
          end,
          path,
          baseline[2],
          baseline[5],
          baseline[3],
          anchors,
        ),
        operation: baseline[1] === "MODIFIED" ? "MODIFIED" : "REMOVED",
        baseline: baseline[4],
      });
    } else if (/^(?:req-|(?:ADDED|MODIFIED|REMOVED)[ \t]+req-)/.test(heading.text)) {
      diagnostics.push(
        createDiagnostic({
          code: mode === "living" ? "INVALID_REQUIREMENT_HEADING" : "INVALID_DELTA_HEADING",
          file: path,
          field: `line ${heading.index + 1}`,
          message: `${headingProblem(heading.text)}: ${lines[heading.index]?.text}`,
          fix:
            mode === "living"
              ? `${ID_GUIDANCE} Example: ### req-a1b2c3 (RFC-001): Title`
              : `${ID_GUIDANCE} Example: ### ADDED req-a1b2c3: Title. For MODIFIED/REMOVED use vasco spec delta-init to stamp @ sha256:0123456789ab before the title colon.`,
        }),
      );
    }
  }
  return {
    title: headings.find((heading) => heading.level === 1)?.text,
    lineCount: lines.length,
    requirements,
    deltas,
    anchors,
    diagnostics,
  };
}
