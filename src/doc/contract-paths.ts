// Edit the one path-bearing inert contract field that doc mv owns. The shared
// parser is the authority on both source validity and the meaning of a token.
import { hasDiagnosticErrors } from "../dsl/diagnostics.ts";
import type { SpecConfig } from "../dsl/spec-contracts.ts";
import { parseSpecConfig } from "../spec/pure.ts";
import type { OffsetSpan } from "./inline.ts";

export interface Replacement extends OffsetSpan {
  readonly text: string;
}

/** Apply disjoint source slices in reverse order, keeping every other byte. */
export function replaceSlices(source: string, edits: readonly Replacement[]): string {
  let limit = source.length;
  for (const { start, end, text } of [...edits].toSorted((a, b) => b.start - a.start)) {
    if (start < 0 || end < start || end > limit)
      throw new Error("Overlapping or invalid source replacements.");
    source = source.slice(0, start) + text + source.slice(end);
    limit = start;
  }
  return source;
}

function withTemplates(config: SpecConfig, kinds: readonly string[], path: string): SpecConfig {
  return {
    ...config,
    kinds: Object.fromEntries(
      Object.entries(config.kinds ?? {}).map(([name, kind]) => [
        name,
        kinds.includes(name) ? { ...kind, template: path } : kind,
      ]),
    ),
  };
}

function literal(value: string, quote: string): string {
  if (quote === '"' || (quote === "`" && value.includes("${"))) return JSON.stringify(value);
  // Move paths are single-line and contain no control characters/backslashes.
  return quote + value.replaceAll(quote, "\\" + quote) + quote;
}

function parsedKey(source: string): string | undefined {
  const parsed = parseSpecConfig(source);
  return hasDiagnosticErrors(parsed.diagnostics) ? undefined : JSON.stringify(parsed.config);
}

/** The input has already passed parseSpecConfig. Locate string value tokens
 * without interpreting comments, import specifiers, escaped keys, etc.
 * A candidate is accepted ONLY if the inert parser proves that replacing it
 * changes exactly one expected kinds.*.template field and nothing else.
 * This avoids maintaining a second contract parser / escape grammar. */
export function rewriteTemplatePaths(
  source: string,
  config: SpecConfig,
  from: string,
  to: string,
): string {
  const kinds = Object.entries(config.kinds ?? {})
    .filter(([, kind]) => kind.template === from)
    .map(([name]) => name);
  if (kinds.length === 0) return source;

  const pending = new Set(kinds.map((kind) => JSON.stringify(withTemplates(config, [kind], to))));
  const edits: Replacement[] = [];
  let prior = "";
  const tokens =
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[^\s]/g;
  for (const token of source.matchAll(tokens)) {
    const raw = token[0];
    if (raw.startsWith("//") || raw.startsWith("/*")) continue;
    const quote = raw[0] ?? "";
    if (prior === ":" && ['"', "'", "`"].includes(quote)) {
      const edit = { start: token.index, end: token.index + raw.length, text: literal(to, quote) };
      const key = parsedKey(replaceSlices(source, [edit]));
      if (key !== undefined && pending.delete(key)) edits.push(edit);
      if (pending.size === 0) break;
    }
    prior = raw;
  }

  const after = replaceSlices(source, edits);
  if (pending.size !== 0 || parsedKey(after) !== JSON.stringify(withTemplates(config, kinds, to)))
    throw new Error("Cannot verify surgical kinds.*.template replacements.");
  return after;
}
