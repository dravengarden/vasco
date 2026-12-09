// Inline recognition for DocGraph. This is not an HTML renderer. Offsets are
// relative to one logical Markdown block, before extracting visible text.

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const ESCAPE_OR_ENTITY = /\\([!-/:-@[-`{-~])|&(#(?:[xX][\da-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]*);/g;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

function escapedAt(text: string, at: number): boolean {
  return text[at] === "\\" && ASCII_PUNCTUATION.test(text[at + 1] ?? "");
}

function unescapeMarkdown(text: string): string {
  return text.replace(
    ESCAPE_OR_ENTITY,
    (raw, escaped: string | undefined, entity: string | undefined) => {
      if (escaped !== undefined) return escaped;
      if (entity === undefined) return raw;
      if (entity.startsWith("#")) {
        const hex = /^#x/i.test(entity);
        const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
          ? String.fromCodePoint(point)
          : "\ufffd";
      }
      return Object.hasOwn(ENTITIES, entity) ? (ENTITIES[entity] ?? raw) : raw;
    },
  );
}

/** Invalid percent escapes remain literal; splitting path/fragment precedes decoding. */
export function decodeDestination(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function spaces(text: string, at: number): number {
  while (/[ \t\n]/.test(text[at] ?? "")) at++;
  return at;
}

function horizontalSpace(text: string, at: number): number {
  while (/[ \t]/.test(text[at] ?? "")) at++;
  return at;
}

interface ValueEnd {
  readonly value: string;
  readonly end: number;
}

export interface OffsetSpan {
  readonly start: number;
  readonly end: number;
}

interface DestinationValue extends ValueEnd {
  /** Destination bytes, excluding optional angle brackets. */
  readonly span: OffsetSpan;
}

function readDestination(text: string, start: number): DestinationValue | undefined {
  let i = start;
  if (text[i] === "<") {
    for (i++; i < text.length; i++) {
      if (escapedAt(text, i)) i++;
      else if (text[i] === ">")
        return {
          value: unescapeMarkdown(text.slice(start + 1, i)),
          end: i + 1,
          span: { start: start + 1, end: i },
        };
      else if (text[i] === "<" || text[i] === "\n") return undefined;
    }
    return undefined;
  }
  let depth = 0;
  for (; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (escapedAt(text, i)) i++;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      if (depth === 0) break;
      depth--;
    } else if (ch.charCodeAt(0) <= 0x20 || ch.charCodeAt(0) === 0x7f) break;
    else if (ch === "<") return undefined;
  }
  return depth === 0
    ? { value: unescapeMarkdown(text.slice(start, i)), end: i, span: { start, end: i } }
    : undefined;
}

/** Split the raw destination at the same path/query/fragment boundary as the
 * unescaped destination. Preserve the original spelling of the suffix. */
export function destinationPathEnd(raw: string): number {
  for (const match of raw.matchAll(
    /\\([!-/:-@[-`{-~])|&(?:#(?:[xX][\da-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]*);|[?#]/g,
  )) {
    const value = unescapeMarkdown(match[0]);
    if (value === "#" || value === "?") return match.index;
  }
  return raw.length;
}

function readTitle(text: string, start: number): ValueEnd | undefined {
  const opening = text[start];
  if (opening !== '"' && opening !== "'" && opening !== "(") return undefined;
  const closing = opening === "(" ? ")" : opening;
  for (let i = start + 1; i < text.length; i++) {
    if (escapedAt(text, i)) i++;
    else if (text[i] === closing)
      return { value: unescapeMarkdown(text.slice(start + 1, i)), end: i + 1 };
    else if (opening === "(" && text[i] === "(") return undefined;
  }
  return undefined;
}

interface Destination {
  readonly destination: string;
  readonly title?: string;
}

type ParsedDestination = Destination & {
  readonly end: number;
  readonly destinationSpan?: OffsetSpan;
};

function inlineDestination(text: string, start: number): ParsedDestination | undefined {
  if (text[start] !== "(") return undefined;
  const dest = readDestination(text, spaces(text, start + 1));
  if (!dest) return undefined;
  const after = spaces(text, dest.end);
  if (text[after] === ")")
    return { destination: dest.value, end: after + 1, destinationSpan: dest.span };
  if (after === dest.end) return undefined;
  const title = readTitle(text, after);
  if (!title) return undefined;
  const end = spaces(text, title.end);
  return text[end] === ")"
    ? { destination: dest.value, title: title.value, end: end + 1, destinationSpan: dest.span }
    : undefined;
}

function labelKey(text: string): string {
  return unescapeMarkdown(text).trim().replace(/\s+/g, " ").toUpperCase().toLowerCase();
}

export type References = Map<string, Destination>;

export interface ReferenceDefinition extends Destination, OffsetSpan {
  readonly destinationSpan: OffsetSpan;
}

/** Link reference definitions occur at the start of paragraphs, first wins.
 * Return the number of consumed logical lines; forward uses bind afterwards.
 */
export function consumeDefinitions(
  lines: readonly string[],
  definitions: References,
  onDefinition?: (definition: ReferenceDefinition) => void,
): number {
  const text = lines.join("\n");
  let start = 0;
  let consumed = 0;
  while (start < text.length) {
    const label = /^\[((?:\\[^\n]|[^[\]\\]){1,999})\]:/.exec(text.slice(start));
    if (label?.[1] === undefined || labelKey(label[1]) === "") break;
    const destStart = spaces(text, start + label[0].length);
    const dest = readDestination(text, destStart);
    if (!dest || dest.end === destStart) break;
    let end = horizontalSpace(text, dest.end);
    let title: string | undefined;
    // A title may appear on the destination's line or the next line. If a
    // proposed next-line title is malformed, keep only the definition above it.
    const nextLine = text[end] === "\n" || end === text.length;
    const titleStart = spaces(text, end);
    const parsedTitle = titleStart > dest.end ? readTitle(text, titleStart) : undefined;
    if (parsedTitle) {
      const titleEnd = horizontalSpace(text, parsedTitle.end);
      if (text[titleEnd] === "\n" || titleEnd === text.length) {
        end = titleEnd;
        title = parsedTitle.value;
      } else if (!nextLine) break;
    } else if (!nextLine) break;
    const key = labelKey(label[1]);
    const definition = {
      destination: dest.value,
      ...(title === undefined ? {} : { title }),
    };
    if (!definitions.has(key)) definitions.set(key, definition);
    onDefinition?.({ ...definition, start, end, destinationSpan: dest.span });
    consumed += text.slice(start, end).split("\n").length;
    start = end + 1;
  }
  return consumed;
}

const HTML_TAG =
  /<\/[A-Za-z][A-Za-z0-9-]*[ \t\n]*>|<[A-Za-z][A-Za-z0-9-]*(?:[ \t\n]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t\n]*=[ \t\n]*(?:[^ \t\n"'=<>`]+|"[^"]*"|'[^']*'))?)*[ \t\n]*\/?>/y;

export function readHtmlTag(text: string, start = 0): string | undefined {
  HTML_TAG.lastIndex = start;
  return HTML_TAG.exec(text)?.[0];
}

/** Extract explicit HTML anchor attributes, not arbitrary text or other tags. */
export function htmlAnchorNames(tag: string): readonly string[] {
  if (!/^<a(?:[ \t\n]|>)/i.test(tag)) return [];
  const attrs =
    /[ \t\n]+([A-Za-z_:][A-Za-z0-9_.:-]*)(?:[ \t\n]*=[ \t\n]*(?:"([^"]*)"|'([^']*)'|([^ \t\n"'=<>`]+)))?/g;
  return [
    ...new Set(
      [...tag.matchAll(attrs)].flatMap((attr) => {
        const key = attr[1]?.toLowerCase();
        const name = attr[2] ?? attr[3] ?? attr[4];
        return (key === "id" || key === "name") && name ? [unescapeMarkdown(name)] : [];
      }),
    ),
  ];
}

function htmlTerminator(tail: string): string | undefined {
  return tail.startsWith("<!--")
    ? "-->"
    : tail.startsWith("<?")
      ? "?>"
      : tail.startsWith("<![CDATA[")
        ? "]]>"
        : /^<![A-Za-z]/.test(tail)
          ? ">"
          : undefined;
}

function inlineHtml(text: string, start: number): string | undefined {
  if (text[start] !== "<") return undefined;
  const terminator = htmlTerminator(text.slice(start));
  if (terminator !== undefined) {
    const end = text.indexOf(terminator, start + 2);
    return end < 0 ? undefined : text.slice(start, end + terminator.length);
  }
  return readHtmlTag(text, start);
}

interface CodeSpan {
  readonly openEnd: number;
  readonly closeStart: number;
  readonly end: number;
}

/** Index the next equal-length tick run. Unbalanced runs are ordinary text;
 * a backslash can escape the first tick of a run, but never a closing tick.
 */
function codeSpans(text: string): ReadonlyMap<number, CodeSpan> {
  const spans = new Map<number, CodeSpan>();
  const next = new Map<number, number>();
  for (const match of [...text.matchAll(/`+/g)].toReversed()) {
    const start = match.index;
    const length = match[0].length;
    for (const offset of [0, 1]) {
      const width = length - offset;
      if (width <= 0) continue;
      const close = next.get(width);
      if (close !== undefined)
        spans.set(start + offset, {
          openEnd: start + length,
          closeStart: close,
          end: close + width,
        });
    }
    next.set(length, start);
  }
  return spans;
}

function runEnd(text: string, start: number): number {
  let end = start + 1;
  while (text[end] === text[start]) end++;
  return end;
}

interface Delimiter {
  readonly marker: string;
  count: number;
  readonly canOpen: boolean;
  readonly canClose: boolean;
}

function punct(ch: string): boolean {
  return /[\p{P}\p{S}]/u.test(ch);
}

function delimiter(text: string, start: number, end: number): Delimiter {
  const marker = text[start] ?? "";
  // Punctuation flanking is defined on code points, including astral emoji.
  const prior = text.codePointAt(start - 2);
  const before =
    prior !== undefined && prior > 0xffff ? String.fromCodePoint(prior) : (text[start - 1] ?? " ");
  const after = String.fromCodePoint(text.codePointAt(end) ?? 32);
  const left = !/\s/.test(after) && (!punct(after) || /\s/.test(before) || punct(before));
  const right = !/\s/.test(before) && (!punct(before) || /\s/.test(after) || punct(after));
  return {
    marker,
    count: end - start,
    canOpen: left && (marker !== "_" || !right || punct(before)),
    canClose: right && (marker !== "_" || !left || punct(after)),
  };
}

/** Keep intraword underscores and unpaired delimiters (especially for slugs). */
function visibleText(parts: readonly (string | Delimiter)[]): string {
  const open = new Map<string, Delimiter[]>();
  for (const part of parts) {
    if (typeof part === "string") continue;
    const stack = open.get(part.marker) ?? [];
    const minimum = part.marker === "~" ? 2 : 1;
    if (part.canClose) {
      while (part.count >= minimum && stack.length > 0) {
        const prior = stack.at(-1);
        if (!prior) break;
        const used = Math.min(prior.count, part.count);
        prior.count -= used;
        part.count -= used;
        if (prior.count < minimum) stack.pop();
      }
    }
    if (part.canOpen && part.count >= minimum) stack.push(part);
    open.set(part.marker, stack);
  }
  return parts
    .map((part) => (typeof part === "string" ? part : part.marker.repeat(part.count)))
    .join("");
}

export interface InlineLink extends Destination {
  readonly label: string;
  readonly kind: "inline" | "reference" | "autolink";
  readonly image?: true;
  readonly start: number;
  readonly end: number;
  readonly destinationSpan?: OffsetSpan;
}

export interface InlineAnchor {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/** Type-6/7 HTML blocks can contain real anchors, but never Markdown
 * links. Skip comments, declarations and raw-text elements within them.
 */
export function scanHtmlAnchors(text: string): readonly InlineAnchor[] {
  const anchors: InlineAnchor[] = [];
  let at = 0;
  while (at < text.length) {
    const start = text.indexOf("<", at);
    if (start < 0) break;
    const tag = inlineHtml(text, start);
    if (tag === undefined) {
      if (htmlTerminator(text.slice(start)) !== undefined) break;
      at = start + 1;
      continue;
    }
    at = start + tag.length;
    for (const name of htmlAnchorNames(tag)) anchors.push({ name, start, end: at });
    const raw = /^<(pre|script|style|textarea)(?:[ \t\n]|>)/i.exec(tag)?.[1];
    if (raw !== undefined) {
      const close = new RegExp(`</${raw}[ \\t\\n]*>`, "gi");
      close.lastIndex = at;
      const end = close.exec(text);
      if (end === null) break;
      at = end.index + end[0].length;
    }
  }
  return anchors;
}

interface InlineResult {
  readonly text: string;
  readonly links: readonly InlineLink[];
  readonly anchors: readonly InlineAnchor[];
}

interface OpeningBracket {
  readonly start: number;
  readonly open: number;
  readonly part: number;
  readonly image: boolean;
}

function referenceDestination(
  text: string,
  open: number,
  close: number,
  references: References,
): ParsedDestination | undefined {
  const label = text.slice(open + 1, close);
  let ref = label;
  let end = close + 1;
  if (text[end] === "[") {
    // Full/collapsed reference labels cannot contain unescaped brackets.
    const explicit = /^\[((?:\\[^\n]|[^[\]\\]){0,999})\]/.exec(text.slice(end));
    if (explicit?.[1] === undefined) return undefined;
    ref = explicit[1] || label;
    end += explicit[0].length;
  }
  const definition = references.get(labelKey(ref));
  return definition ? { ...definition, end } : undefined;
}

/** Scan one block, binding both backward and forward references. Literal code
 * spans contribute visible text but never links or anchors. Resolve bracket
 * pairs on their closing delimiter, so a nested link takes precedence over a
 * surrounding would-be link, while images may occur inside links.
 */
export function scanInline(text: string, refs: References): InlineResult {
  const code = codeSpans(text);
  const brackets: OpeningBracket[] = [];
  const parts: (string | Delimiter)[] = [];
  const links: InlineLink[] = [];
  const anchors: InlineAnchor[] = [];
  let lastLinkStart = -1;
  for (let i = 0; i < text.length;) {
    const ch = text[i] ?? "";
    if (escapedAt(text, i)) {
      parts.push(text[i + 1] ?? "");
      i += 2;
    } else if (ch === "`") {
      const span = code.get(i);
      if (span) {
        const raw = text.slice(span.openEnd, span.closeStart).replace(/\n/g, " ");
        parts.push(
          raw.startsWith(" ") && raw.endsWith(" ") && raw.trim() !== "" ? raw.slice(1, -1) : raw,
        );
        i = span.end;
      } else {
        const end = runEnd(text, i);
        parts.push(text.slice(i, end));
        i = end;
      }
    } else if (ch === "<") {
      const tag = inlineHtml(text, i);
      if (tag) {
        for (const name of htmlAnchorNames(tag))
          anchors.push({ name, start: i, end: i + tag.length });
        i += tag.length;
      } else {
        const auto = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]+|[^<>\s@]+@[A-Za-z0-9.-]+)>/.exec(
          text.slice(i),
        );
        if (auto?.[1] !== undefined) {
          const label = auto[1];
          const destination = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(label) ? label : "mailto:" + label;
          links.push({ label, destination, kind: "autolink", start: i, end: i + auto[0].length });
          lastLinkStart = i;
          parts.push(label);
          i += auto[0].length;
        } else {
          parts.push(ch);
          i++;
        }
      }
    } else if (ch === "[" || (ch === "!" && text[i + 1] === "[")) {
      const image = ch === "!";
      const open = image ? i + 1 : i;
      brackets.push({ start: i, open, part: parts.length, image });
      parts.push(text.slice(i, open + 1));
      i = open + 1;
    } else if (ch === "]") {
      const opening = brackets.pop();
      if (opening && (opening.image || opening.start > lastLinkStart)) {
        const direct = inlineDestination(text, i + 1);
        const link = direct ?? referenceDestination(text, opening.open, i, refs);
        if (link) {
          const label = visibleText(parts.slice(opening.part + 1));
          parts.length = opening.part;
          parts.push(label);
          const { end, ...destination } = link;
          if (opening.image) {
            // Links inside image alt text aren't navigable.
            while ((links.at(-1)?.start ?? -1) > opening.start) links.pop();
          } else lastLinkStart = opening.start;
          links.push({
            ...destination,
            start: opening.start,
            end,
            label,
            kind: direct ? "inline" : "reference",
            ...(opening.image ? { image: true } : {}),
          });
          i = end;
          continue;
        }
      }
      parts.push(ch);
      i++;
    } else if (ch === "*" || ch === "_" || ch === "~") {
      const end = runEnd(text, i);
      parts.push(delimiter(text, i, end));
      i = end;
    } else if (ch === "&") {
      const entity = /^&(?:#(?:[xX][\da-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]*);/.exec(
        text.slice(i),
      )?.[0];
      parts.push(entity === undefined ? ch : unescapeMarkdown(entity));
      i += entity?.length ?? 1;
    } else {
      parts.push(ch);
      i++;
    }
  }
  return { text: visibleText(parts), links: links.toSorted((a, b) => a.start - b.start), anchors };
}
