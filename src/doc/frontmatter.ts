// A deliberately inert YAML frontmatter reader: top-level scalar strings and
// flat string lists, not a general YAML loader (no tags, aliases or evaluation).

export interface LineSpan {
  readonly startLine: number;
  readonly endLine: number;
}

export type FrontmatterValue = string | readonly string[];

export interface Frontmatter extends LineSpan {
  readonly fields: Readonly<Record<string, FrontmatterValue>>;
}

/** Visit punctuation outside quoted scalars, respecting YAML quote escapes. */
function unquoted(text: string, visit: (ch: string, at: number) => boolean): number {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (quote === "'") {
      if (ch === quote && text[i + 1] === quote) i++;
      else if (ch === quote) quote = "";
    } else if (visit(ch, i)) return i;
    // Quotes start at scalar boundaries, not apostrophes in plain strings.
    else if ((ch === "'" || ch === '"') && (i === 0 || /[\s,[]/.test(text[i - 1] ?? "")))
      quote = ch;
  }
  return -1;
}

function withoutComment(text: string): string {
  const comment = unquoted(
    text,
    (ch, at) => ch === "#" && (at === 0 || /\s/.test(text[at - 1] ?? "")),
  );
  return (comment < 0 ? text : text.slice(0, comment)).trim();
}

function scalar(raw: string): string {
  const text = withoutComment(raw);
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
    return text.slice(1, -1).replace(/''/g, "'");
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      // JSON double-quoted string escapes are a useful subset of YAML.
      const value: unknown = JSON.parse(text);
      if (typeof value === "string") return value;
    } catch {
      // Keep unsupported/malformed scalar syntax as literal data.
    }
  }
  return text;
}

function flowList(text: string): readonly string[] {
  const values: string[] = [];
  const items = text.slice(1, -1).trim();
  let start = 0;
  const add = (end: number) => {
    const part = items.slice(start, end);
    if (part.trim() !== "") values.push(scalar(part));
    start = end + 1;
  };
  unquoted(items, (ch, at) => {
    if (ch === ",") add(at);
    return false;
  });
  add(items.length);
  return values;
}

/** Only line 1 can open frontmatter. An unterminated delimiter is Markdown. */
export function parseFrontmatter(lines: readonly string[]): Frontmatter | undefined {
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) return undefined;
  let end = 1;
  while (end < lines.length && !/^(?:---|\.\.\.)[ \t]*$/.test(lines[end] ?? "")) end++;
  if (end === lines.length) return undefined;

  const fields: Record<string, FrontmatterValue> = Object.create(null) as Record<
    string,
    FrontmatterValue
  >;
  for (let i = 1; i < end; i++) {
    const field = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*)|$)/.exec(lines[i] ?? "");
    const key = field?.[1];
    if (key === undefined) continue;
    let value = withoutComment(field?.[2] ?? "");
    if (value === "") {
      const items: string[] = [];
      while (i + 1 < end) {
        const next = lines[i + 1] ?? "";
        const item = /^[ \t]*-[ \t]+(.+)$/.exec(next)?.[1];
        if (item !== undefined) items.push(scalar(item));
        else if (next.trim() !== "" && !next.trimStart().startsWith("#")) break;
        i++;
      }
      fields[key] = items.length > 0 ? items : "";
    } else if (/^[|>][+-]?$/.test(value)) {
      // Common folded/literal description scalars. Preserve relative indentation
      // and blank lines; never interpret nested YAML structures as fields.
      const content: string[] = [];
      while (i + 1 < end && /^(?:[ \t]+|$)/.test(lines[i + 1] ?? ""))
        content.push(lines[++i] ?? "");
      const indent = content.reduce(
        (min, line) =>
          line.trim() === "" ? min : Math.min(min, line.length - line.trimStart().length),
        Infinity,
      );
      const body = content.map((line) => line.slice(indent));
      fields[key] = value.startsWith(">")
        ? body
            .join("\n")
            .replace(/([^\n])\n(?=[^\n])/g, "$1 ")
            .trimEnd()
        : body.join("\n").trimEnd();
    } else {
      if (value.startsWith("[")) {
        while (!value.endsWith("]") && i + 1 < end && /^[ \t]+/.test(lines[i + 1] ?? ""))
          value += " " + withoutComment(lines[++i] ?? "");
      }
      fields[key] = value.startsWith("[") && value.endsWith("]") ? flowList(value) : scalar(value);
    }
  }
  return { startLine: 1, endLine: end + 1, fields };
}
