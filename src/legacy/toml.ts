// Strict minimal TOML reader & writer for API 2 legacy workspaces
// (`lasso.toml`, `project-defs/registry.toml`, `project-defs/<name>/project.toml`).
// Zero third-party dependencies.

import { createDiagnostic, type Diagnostic, type JsonValue } from "../dsl/index.ts";

export type TomlParseResult =
  | { readonly ok: true; readonly data: Readonly<Record<string, JsonValue>> }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

function parseTomlString(
  raw: string,
  start: number,
): { readonly value: string; readonly end: number } | null {
  const quote = raw[start];
  if (quote !== '"' && quote !== "'") return null;
  if (quote === "'") {
    const end = raw.indexOf("'", start + 1);
    if (end === -1) return null;
    return { value: raw.slice(start + 1, end), end: end + 1 };
  }
  let out = "";
  let i = start + 1;
  while (i < raw.length) {
    const ch = raw[i] ?? "";
    if (ch === '"') return { value: out, end: i + 1 };
    if (ch === "\\") {
      i++;
      if (i >= raw.length) return null;
      const esc = raw[i] ?? "";
      switch (esc) {
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "\\":
          out += "\\";
          break;
        case '"':
          out += '"';
          break;
        default:
          out += esc;
          break;
      }
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return null;
}

function stripInlineComment(raw: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#") return raw.slice(0, i).trim();
  }
  return raw.trim();
}

function parseTomlValue(rawValue: string): JsonValue | undefined {
  const v = stripInlineComment(rawValue);
  if (v.length === 0) return undefined;
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  if (v.startsWith('"') || v.startsWith("'")) {
    const parsed = parseTomlString(v, 0);
    if (parsed === null || v.slice(parsed.end).trim().length > 0) return undefined;
    return parsed.value;
  }
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (inner.length === 0) return [];
    const items: JsonValue[] = [];
    let pos = 0;
    while (pos < inner.length) {
      while (pos < inner.length && /\s/.test(inner[pos] ?? "")) pos++;
      if (pos >= inner.length) break;
      if (inner[pos] === '"' || inner[pos] === "'") {
        const parsed = parseTomlString(inner, pos);
        if (parsed === null) return undefined;
        items.push(parsed.value);
        pos = parsed.end;
      } else {
        const comma = inner.indexOf(",", pos);
        const slice = (comma === -1 ? inner.slice(pos) : inner.slice(pos, comma)).trim();
        const elem = parseTomlValue(slice);
        if (elem === undefined) return undefined;
        items.push(elem);
        pos = comma === -1 ? inner.length : comma;
      }
      while (pos < inner.length && /\s/.test(inner[pos] ?? "")) pos++;
      if (pos < inner.length) {
        if (inner[pos] !== ",") return undefined;
        pos++;
      }
    }
    return items;
  }
  return undefined;
}

/**
 * Parse a flat legacy TOML manifest (`lasso.toml`, `registry.toml`, `project.toml`).
 * Rejects duplicate keys, tables, and malformed values.
 */
export function parseLegacyToml(source: string, file: string): TomlParseResult {
  const data: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  const diagnostics: Diagnostic[] = [];
  const lines = source.replace(/\r\n/g, "\n").split("\n");

  let i = 0;
  while (i < lines.length) {
    const lineNo = i + 1;
    const trimmed = (lines[i] ?? "").trim();
    i++;
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) {
      diagnostics.push(
        createDiagnostic({
          code: "LEGACY_TOML_UNSUPPORTED_TABLE",
          file,
          field: `line ${lineNo}`,
          message: "Nested TOML tables are not allowed in legacy Lattice manifests.",
          fix: "Use flat top-level `key = value` entries.",
        }),
      );
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) {
      diagnostics.push(
        createDiagnostic({
          code: "LEGACY_TOML_SYNTAX",
          file,
          field: `line ${lineNo}`,
          message: "Expected `key = value` assignment in TOML file.",
          fix: "Write a valid `key = value` line.",
        }),
      );
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(key) || key === "__proto__") {
      diagnostics.push(
        createDiagnostic({
          code: "LEGACY_TOML_INVALID_KEY",
          file,
          field: `line ${lineNo}`,
          message: "Invalid TOML key name.",
          fix: "Use a valid identifier key.",
        }),
      );
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      diagnostics.push(
        createDiagnostic({
          code: "LEGACY_TOML_DUPLICATE_KEY",
          file,
          field: key,
          message: "Duplicate key in TOML file.",
          fix: `Remove the duplicate \`${key}\` entry.`,
        }),
      );
      continue;
    }

    let rawVal = stripInlineComment(trimmed.slice(eqIdx + 1));
    // Support simple multiline arrays `[ ... \n ... ]`
    if (rawVal.startsWith("[") && !rawVal.endsWith("]")) {
      const parts = [rawVal];
      while (i < lines.length) {
        const nextLine = stripInlineComment(lines[i] ?? "");
        i++;
        if (nextLine.length > 0) parts.push(nextLine);
        if (nextLine.endsWith("]")) break;
      }
      rawVal = parts.join(" ");
    }

    const val = parseTomlValue(rawVal);
    if (val === undefined) {
      diagnostics.push(
        createDiagnostic({
          code: "LEGACY_TOML_INVALID_VALUE",
          file,
          field: key,
          message: "Could not parse TOML value.",
          fix: "Use a valid TOML string, integer, boolean, or string array.",
        }),
      );
      continue;
    }
    data[key] = val;
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }
  return { ok: true, data };
}

/** Render a legacy `project-defs/<name>/project.toml` file (legacy Go CLI parity). */
export function renderLegacyProjectToml(spec: {
  readonly kind: "external" | "subdir";
  readonly repo?: string;
  readonly defaultBranch?: string;
}): string {
  if (spec.kind === "subdir") {
    return `kind = "subdir"\n`;
  }
  return `kind = "external"\nrepo = ${JSON.stringify(spec.repo ?? "")}\ndefault_branch = ${JSON.stringify(spec.defaultBranch ?? "")}\n`;
}
