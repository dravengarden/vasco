// Zero-execution declarative TypeScript data parser (`vasco/dsl`).
//
// Parses declarative `.ts` contract manifests (`vasco.config.ts`,
// `project-defs/<name>/project.ts`, and
// caller-configured contracts) as inert data without ever evaluating JS.
//
// Enforced invariants:
// 1. Compiler-suppression comments (`@ts-nocheck`, `@ts-ignore`, `@ts-expect-error`)
//    are forbidden in authored contracts and adapters.
// 2. Only `import type { ... } from "...";` plus ONE value import matching an
//    exact caller-supplied `(modulePath, helperName)` allowlist entry are permitted.
// 3. Only ONE export (`export default <helper>(<literal>);` or
//    `export const <name> = <helper>(<literal>);`) is permitted.
// 4. Only pure JSON-compatible literals are permitted (no spreads, computed keys,
//    `__proto__`, duplicate keys, template interpolations, calls, functions, `as`,
//    or runtime expressions).
// 5. Returned values are recursively frozen (`deepFreeze`).

import { createDiagnostic, type Diagnostic } from "./diagnostics.ts";
import { deepFreeze, type JsonValue } from "./schema.ts";

/** One permitted helper import binding for {@link parseInertTsContract}. */
export interface AllowedHelperImport {
  /** Exact canonical import specifier (POSIX relative path), e.g. `"../../schema/vasco-dsl/contracts.ts"`. */
  readonly modulePath: string;
  /** Exact exported helper function name, e.g. `"defineProject"`. */
  readonly helperName: string;
}

/** Options controlling {@link parseInertTsContract}. */
export interface ParseInertContractOptions {
  /** Repo-relative POSIX path used in diagnostics. */
  readonly file: string;
  /** Allowed `(modulePath, helperName)` pairs for this manifest kind. */
  readonly allowedHelpers: readonly AllowedHelperImport[];
  /** Optional required named export identifier (e.g. `"project"` or `"item"`). Omit to allow default or any const name. */
  readonly expectedExportName?: string;
}

/** Result of {@link parseInertTsContract}. */
export type ParseInertContractResult =
  | {
      readonly ok: true;
      readonly value: JsonValue;
      readonly exportName: string;
      readonly helperName: string;
      readonly modulePath: string;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly Diagnostic[];
    };

type TokenKind = "ident" | "string" | "number" | "punct" | "eof";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
}

const SUPPRESSION_DIRECTIVE = /@ts-(?:nocheck|ignore|expect-error)\b/;

interface LexResult {
  readonly tokens: readonly Token[];
  readonly diagnostics: readonly Diagnostic[];
}

function lex(source: string, file: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let pos = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  const advance = (): string => {
    const ch = source[pos] ?? "";
    pos++;
    if (ch === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
    return ch;
  };

  const peek = (offset: number = 0): string => source[pos + offset] ?? "";
  const hasMore = (): boolean => pos < len;

  while (hasMore()) {
    const ch = peek();

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance();
      continue;
    }

    // Line comment
    if (ch === "/" && peek(1) === "/") {
      const startLine = line;
      const startCol = col;
      let comment = "";
      while (hasMore() && peek() !== "\n") {
        comment += advance();
      }
      if (SUPPRESSION_DIRECTIVE.test(comment)) {
        diagnostics.push(
          createDiagnostic({
            code: "TS_SUPPRESSION_FORBIDDEN",
            file,
            field: `line ${startLine}:${startCol}`,
            message:
              "TypeScript compiler suppression directives are forbidden in authored contracts.",
            fix: "Remove `@ts-nocheck`, `@ts-ignore`, and `@ts-expect-error` so `tsgo` enforces all types.",
          }),
        );
      }
      continue;
    }

    // Block comment
    if (ch === "/" && peek(1) === "*") {
      const startLine = line;
      const startCol = col;
      let comment = advance() + advance();
      let closed = false;
      while (hasMore()) {
        if (peek() === "*" && peek(1) === "/") {
          comment += advance() + advance();
          closed = true;
          break;
        }
        comment += advance();
      }
      if (!closed) {
        diagnostics.push(
          createDiagnostic({
            code: "PARSE_UNTERMINATED_COMMENT",
            file,
            field: `line ${startLine}:${startCol}`,
            message: "Unterminated block comment in contract file.",
            fix: "Close the block comment with `*/`.",
          }),
        );
        break;
      }
      if (SUPPRESSION_DIRECTIVE.test(comment)) {
        diagnostics.push(
          createDiagnostic({
            code: "TS_SUPPRESSION_FORBIDDEN",
            file,
            field: `line ${startLine}:${startCol}`,
            message:
              "TypeScript compiler suppression directives are forbidden in authored contracts.",
            fix: "Remove `@ts-nocheck`, `@ts-ignore`, and `@ts-expect-error` so `tsgo` enforces all types.",
          }),
        );
      }
      continue;
    }

    // String literal ('...' or "...")
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      const startCol = col;
      advance();
      let value = "";
      let closed = false;
      while (hasMore()) {
        const c = advance();
        if (c === quote) {
          closed = true;
          break;
        }
        if (c === "\n") {
          diagnostics.push(
            createDiagnostic({
              code: "PARSE_UNTERMINATED_STRING",
              file,
              field: `line ${startLine}:${startCol}`,
              message: "Unterminated string literal.",
              fix: "Close the string literal on the same line or use `\\n` escapes.",
            }),
          );
          break;
        }
        if (c === "\\") {
          if (pos >= len) break;
          const esc = advance();
          switch (esc) {
            case "n":
              value += "\n";
              break;
            case "r":
              value += "\r";
              break;
            case "t":
              value += "\t";
              break;
            case "b":
              value += "\b";
              break;
            case "f":
              value += "\f";
              break;
            case "v":
              value += "\v";
              break;
            case "\\":
              value += "\\";
              break;
            case '"':
              value += '"';
              break;
            case "'":
              value += "'";
              break;
            case "0": {
              const nextCh = peek();
              if (nextCh >= "0" && nextCh <= "9") {
                diagnostics.push(
                  createDiagnostic({
                    code: "PARSE_INVALID_ESCAPE",
                    file,
                    field: `line ${startLine}:${startCol}`,
                    message: "Octal escape sequences are forbidden in declarative contracts.",
                    fix: "Use `\\u0000` or `\\x00` instead of octal escapes.",
                  }),
                );
              } else {
                value += "\0";
              }
              break;
            }
            case "x": {
              const hex = source.slice(pos, pos + 2);
              for (let k = 0; k < 2 && hasMore(); k++) advance();
              if (/^[0-9a-fA-F]{2}$/.test(hex)) {
                value += String.fromCharCode(Number.parseInt(hex, 16));
              } else {
                diagnostics.push(
                  createDiagnostic({
                    code: "PARSE_INVALID_ESCAPE",
                    file,
                    field: `line ${startLine}:${startCol}`,
                    message: "Invalid `\\xXX` hex escape in string literal.",
                    fix: "Use two hexadecimal digits after `\\x`.",
                  }),
                );
              }
              break;
            }
            case "u": {
              if (peek() === "{") {
                advance();
                let hex = "";
                while (hasMore() && peek() !== "}" && peek() !== "\n") {
                  hex += advance();
                }
                const hasClose = peek() === "}";
                if (hasClose) advance();
                const cp = /^[0-9a-fA-F]+$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
                if (hasClose && !Number.isNaN(cp) && cp >= 0 && cp <= 0x10ffff) {
                  value += String.fromCodePoint(cp);
                } else {
                  diagnostics.push(
                    createDiagnostic({
                      code: "PARSE_INVALID_ESCAPE",
                      file,
                      field: `line ${startLine}:${startCol}`,
                      message: "Invalid Unicode escape in string literal.",
                      fix: "Use a valid `\\uXXXX` or `\\u{...}` escape sequence.",
                    }),
                  );
                }
              } else {
                const hex = source.slice(pos, pos + 4);
                for (let k = 0; k < 4 && hasMore(); k++) advance();
                if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                  value += String.fromCharCode(Number.parseInt(hex, 16));
                } else {
                  diagnostics.push(
                    createDiagnostic({
                      code: "PARSE_INVALID_ESCAPE",
                      file,
                      field: `line ${startLine}:${startCol}`,
                      message: "Invalid `\\uXXXX` escape in string literal.",
                      fix: "Use four hexadecimal digits after `\\u`.",
                    }),
                  );
                }
              }
              break;
            }
            default:
              diagnostics.push(
                createDiagnostic({
                  code: "PARSE_INVALID_ESCAPE",
                  file,
                  field: `line ${startLine}:${startCol}`,
                  message: `Unknown escape sequence \`\\${esc}\` in string literal.`,
                  fix: "Use a standard JavaScript escape sequence or escape the backslash as `\\\\`.",
                }),
              );
              break;
          }
        } else {
          value += c;
        }
      }
      if (!closed) {
        diagnostics.push(
          createDiagnostic({
            code: "PARSE_UNTERMINATED_STRING",
            file,
            field: `line ${startLine}:${startCol}`,
            message: "Unterminated string literal.",
            fix: "Close the string literal before end of file.",
          }),
        );
      }
      tokens.push({ kind: "string", value, line: startLine, col: startCol });
      continue;
    }

    // Backtick template literal (disallowed if it has ${...} interpolation)
    if (ch === "`") {
      const startLine = line;
      const startCol = col;
      advance();
      let value = "";
      let closed = false;
      let hasInterp = false;
      while (hasMore()) {
        const c = advance();
        if (c === "`") {
          closed = true;
          break;
        }
        if (c === "$" && peek() === "{") {
          hasInterp = true;
        }
        if (c === "\\") {
          if (pos >= len) break;
          const esc = advance();
          switch (esc) {
            case "n":
              value += "\n";
              break;
            case "r":
              value += "\r";
              break;
            case "t":
              value += "\t";
              break;
            case "b":
              value += "\b";
              break;
            case "f":
              value += "\f";
              break;
            case "v":
              value += "\v";
              break;
            case "\\":
              value += "\\";
              break;
            case "`":
              value += "`";
              break;
            case "$":
              value += "$";
              break;
            case '"':
              value += '"';
              break;
            case "'":
              value += "'";
              break;
            case "0": {
              const nextCh = peek();
              if (nextCh >= "0" && nextCh <= "9") {
                diagnostics.push(
                  createDiagnostic({
                    code: "PARSE_INVALID_ESCAPE",
                    file,
                    field: `line ${startLine}:${startCol}`,
                    message: "Octal escape sequences are forbidden in template literals.",
                    fix: "Use `\\u0000` or `\\x00` instead of octal escapes.",
                  }),
                );
              } else {
                value += "\0";
              }
              break;
            }
            case "x": {
              const hex = source.slice(pos, pos + 2);
              for (let k = 0; k < 2 && hasMore(); k++) advance();
              if (/^[0-9a-fA-F]{2}$/.test(hex)) {
                value += String.fromCharCode(Number.parseInt(hex, 16));
              } else {
                diagnostics.push(
                  createDiagnostic({
                    code: "PARSE_INVALID_ESCAPE",
                    file,
                    field: `line ${startLine}:${startCol}`,
                    message: "Invalid `\\xXX` hex escape in template literal.",
                    fix: "Use two hexadecimal digits after `\\x`.",
                  }),
                );
              }
              break;
            }
            case "u": {
              if (peek() === "{") {
                advance();
                let hex = "";
                while (hasMore() && peek() !== "}" && peek() !== "\n") {
                  hex += advance();
                }
                const hasClose = peek() === "}";
                if (hasClose) advance();
                const cp = /^[0-9a-fA-F]+$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
                if (hasClose && !Number.isNaN(cp) && cp >= 0 && cp <= 0x10ffff) {
                  value += String.fromCodePoint(cp);
                } else {
                  diagnostics.push(
                    createDiagnostic({
                      code: "PARSE_INVALID_ESCAPE",
                      file,
                      field: `line ${startLine}:${startCol}`,
                      message: "Invalid Unicode escape in template literal.",
                      fix: "Use a valid `\\uXXXX` or `\\u{...}` escape sequence.",
                    }),
                  );
                }
              } else {
                const hex = source.slice(pos, pos + 4);
                for (let k = 0; k < 4 && hasMore(); k++) advance();
                if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                  value += String.fromCharCode(Number.parseInt(hex, 16));
                } else {
                  diagnostics.push(
                    createDiagnostic({
                      code: "PARSE_INVALID_ESCAPE",
                      file,
                      field: `line ${startLine}:${startCol}`,
                      message: "Invalid `\\uXXXX` escape in template literal.",
                      fix: "Use four hexadecimal digits after `\\u`.",
                    }),
                  );
                }
              }
              break;
            }
            default:
              diagnostics.push(
                createDiagnostic({
                  code: "PARSE_INVALID_ESCAPE",
                  file,
                  field: `line ${startLine}:${startCol}`,
                  message: `Unknown escape sequence \`\\${esc}\` in template literal.`,
                  fix: "Use a standard JavaScript escape sequence or escape the backslash as `\\\\`.",
                }),
              );
              break;
          }
        } else {
          value += c;
        }
      }
      if (!closed || hasInterp) {
        diagnostics.push(
          createDiagnostic({
            code: "INERT_EXPRESSION_FORBIDDEN",
            file,
            field: `line ${startLine}:${startCol}`,
            message: hasInterp
              ? "Template literal interpolation (`${...}`) is forbidden in declarative contracts."
              : "Unterminated template literal.",
            fix: "Use a plain static string literal without `${...}` interpolation.",
          }),
        );
      } else {
        tokens.push({ kind: "string", value, line: startLine, col: startCol });
      }
      continue;
    }

    // Numbers (optional leading minus handled in parser; integer or decimal)
    if (ch >= "0" && ch <= "9") {
      const startLine = line;
      const startCol = col;
      let raw = "";
      while (hasMore() && /[0-9._eE+-]/.test(peek())) {
        const next = peek();
        if ((next === "+" || next === "-") && !raw.endsWith("e") && !raw.endsWith("E")) {
          break;
        }
        raw += advance();
      }
      tokens.push({ kind: "number", value: raw, line: startLine, col: startCol });
      continue;
    }

    // Identifiers
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$") {
      const startLine = line;
      const startCol = col;
      let raw = "";
      while (hasMore() && /[A-Za-z0-9_$]/.test(peek())) {
        raw += advance();
      }
      tokens.push({ kind: "ident", value: raw, line: startLine, col: startCol });
      continue;
    }

    // Punctuation
    if ("{}[](),:;=-".includes(ch)) {
      const startLine = line;
      const startCol = col;
      advance();
      tokens.push({ kind: "punct", value: ch, line: startLine, col: startCol });
      continue;
    }

    const badLine = line;
    const badCol = col;
    advance();
    diagnostics.push(
      createDiagnostic({
        code: "INERT_SYNTAX_ERROR",
        file,
        field: `line ${badLine}:${badCol}`,
        message: "Unexpected character in declarative TypeScript contract.",
        fix: "Declarative contracts allow only imports, one `export` calling the canonical `define*` helper, and pure JSON-compatible literals.",
      }),
    );
    break;
  }

  tokens.push({ kind: "eof", value: "", line, col });
  return { tokens, diagnostics };
}

/**
 * Parse a declarative TypeScript contract file as inert data (zero JS execution).
 */
export function parseInertTsContract(
  source: string,
  options: ParseInertContractOptions,
): ParseInertContractResult {
  const { file, allowedHelpers, expectedExportName } = options;
  const lexed = lex(source, file);
  if (lexed.diagnostics.length > 0) {
    return { ok: false, diagnostics: lexed.diagnostics };
  }

  const tokens = lexed.tokens;
  let idx = 0;
  const diagnostics: Diagnostic[] = [];

  const cur = (): Token => tokens[idx] ?? { kind: "eof", value: "", line: 1, col: 1 };
  const next = (): Token => {
    const t = cur();
    if (idx < tokens.length - 1) idx++;
    return t;
  };
  const at = (kind: TokenKind, value?: string): boolean => {
    const t = cur();
    return t.kind === kind && (value === undefined || t.value === value);
  };
  const failAt = (tok: Token, code: string, message: string, fix: string): null => {
    diagnostics.push(
      createDiagnostic({
        code,
        file,
        field: `line ${tok.line}:${tok.col}`,
        message,
        fix,
      }),
    );
    return null;
  };

  const allowedByKey = new Map<string, AllowedHelperImport>();
  for (const h of allowedHelpers) {
    allowedByKey.set(`${h.modulePath}::${h.helperName}`, h);
  }
  const allowedText = allowedHelpers
    .map((h) => `import { ${h.helperName} } from ${JSON.stringify(h.modulePath)};`)
    .join(" | ");

  let importedHelper: AllowedHelperImport | undefined;

  // 1. Parse leading imports (`import type ...` and exactly one allowed value helper import)
  while (at("ident", "import")) {
    const importTok = next();
    let isTypeOnlyImport = false;
    if (at("ident", "type")) {
      isTypeOnlyImport = true;
      next();
    }
    if (!at("punct", "{")) {
      failAt(
        cur(),
        "INVALID_CONTRACT_IMPORT",
        "Only named `{ ... }` imports are allowed in declarative contracts.",
        `Use one of: ${allowedText}`,
      );
      return { ok: false, diagnostics };
    }
    next(); // '{'

    const valueNames: string[] = [];
    while (!at("punct", "}") && !at("eof")) {
      let specTypeOnly = isTypeOnlyImport;
      if (at("ident", "type")) {
        specTypeOnly = true;
        next();
      }
      if (!at("ident")) {
        failAt(
          cur(),
          "INVALID_CONTRACT_IMPORT",
          "Expected imported identifier inside `{ ... }`.",
          `Use one of: ${allowedText}`,
        );
        return { ok: false, diagnostics };
      }
      const nameTok = next();
      // Reject aliased value imports so helper names stay canonical.
      if (at("ident", "as")) {
        next();
        if (!at("ident")) {
          failAt(
            cur(),
            "INVALID_CONTRACT_IMPORT",
            "Expected alias identifier after `as`.",
            `Import the canonical helper name directly: ${allowedText}`,
          );
          return { ok: false, diagnostics };
        }
        const aliasTok = next();
        if (!specTypeOnly) {
          failAt(
            aliasTok,
            "ALIASED_HELPER_FORBIDDEN",
            "Aliasing the contract helper import is forbidden.",
            `Import the canonical helper directly without \`as\`: ${allowedText}`,
          );
          return { ok: false, diagnostics };
        }
      } else if (!specTypeOnly) {
        valueNames.push(nameTok.value);
      }
      if (at("punct", ",")) {
        next();
      } else {
        break;
      }
    }
    if (!at("punct", "}")) {
      failAt(
        cur(),
        "INVALID_CONTRACT_IMPORT",
        "Expected `}` closing import specifier list.",
        `Use one of: ${allowedText}`,
      );
      return { ok: false, diagnostics };
    }
    next(); // '}'

    if (!at("ident", "from")) {
      failAt(
        cur(),
        "INVALID_CONTRACT_IMPORT",
        "Expected `from` keyword in import declaration.",
        `Use one of: ${allowedText}`,
      );
      return { ok: false, diagnostics };
    }
    next(); // 'from'

    if (!at("string")) {
      failAt(
        cur(),
        "INVALID_CONTRACT_IMPORT",
        "Expected module path string literal after `from`.",
        `Use one of: ${allowedText}`,
      );
      return { ok: false, diagnostics };
    }
    const modTok = next();
    if (at("punct", ";")) next();

    if (valueNames.length === 0) {
      continue; // pure type-only import
    }
    if (valueNames.length > 1 || importedHelper !== undefined) {
      failAt(
        importTok,
        "MULTIPLE_VALUE_IMPORTS_FORBIDDEN",
        "Declarative contracts may import only one canonical helper value.",
        `Keep only one value import from: ${allowedText}`,
      );
      return { ok: false, diagnostics };
    }

    const helperName = valueNames[0] ?? "";
    const matched = allowedByKey.get(`${modTok.value}::${helperName}`);
    if (matched === undefined) {
      diagnostics.push(
        createDiagnostic({
          code: "UNTRUSTED_HELPER_IMPORT",
          file,
          field: `line ${importTok.line}:${importTok.col}`,
          message:
            "Value import does not match the canonical helper module and identifier for this contract.",
          got: `${helperName} from ${JSON.stringify(modTok.value)}`,
          expected: allowedText,
          fix: `Replace this import with: ${allowedText}`,
        }),
      );
      return { ok: false, diagnostics };
    }
    importedHelper = matched;
  }

  if (importedHelper === undefined) {
    const primary = allowedHelpers[0];
    const canonicalImport =
      primary === undefined
        ? undefined
        : `import { ${primary.helperName} } from ${JSON.stringify(primary.modulePath)};`;
    diagnostics.push(
      createDiagnostic({
        code: "MISSING_HELPER_IMPORT",
        file,
        message: "Declarative contract must import its canonical `define*` helper.",
        expected:
          canonicalImport === undefined
            ? "A canonical helper import"
            : canonicalImport +
              (allowedHelpers.length > 1 ? " (or another allowed repo-local DSL import)" : ""),
        fix:
          canonicalImport === undefined
            ? "Add the canonical helper import."
            : `Add: ${canonicalImport}`,
      }),
    );
    return { ok: false, diagnostics };
  }

  // 2. Parse single export (`export default helper({...});` or `export const name = helper({...});`)
  if (!at("ident", "export")) {
    failAt(
      cur(),
      "MISSING_CONTRACT_EXPORT",
      "Declarative contract must export its definition via `export const` or `export default`.",
      `Export the contract using \`export const ${expectedExportName ?? "config"} = ${importedHelper.helperName}({ ... });\`.`,
    );
    return { ok: false, diagnostics };
  }
  next(); // 'export'

  let exportName: string;
  if (at("ident", "default")) {
    next();
    exportName = "default";
  } else if (at("ident", "const")) {
    next();
    if (!at("ident")) {
      failAt(
        cur(),
        "INVALID_CONTRACT_EXPORT",
        "Expected exported constant name after `export const`.",
        `Use \`export const ${expectedExportName ?? "config"} = ${importedHelper.helperName}({ ... });\`.`,
      );
      return { ok: false, diagnostics };
    }
    exportName = next().value;
    if (!at("punct", "=")) {
      failAt(
        cur(),
        "INVALID_CONTRACT_EXPORT",
        "Expected `=` after exported constant name (type annotations on the export are redundant with `define*`).",
        `Use \`export const ${exportName} = ${importedHelper.helperName}({ ... });\`.`,
      );
      return { ok: false, diagnostics };
    }
    next(); // '='
  } else {
    failAt(
      cur(),
      "INVALID_CONTRACT_EXPORT",
      "Only `export const <name> = ...` or `export default ...` is permitted.",
      `Use \`export const ${expectedExportName ?? "config"} = ${importedHelper.helperName}({ ... });\`.`,
    );
    return { ok: false, diagnostics };
  }

  if (expectedExportName !== undefined && exportName !== expectedExportName) {
    diagnostics.push(
      createDiagnostic({
        code: "UNEXPECTED_EXPORT_NAME",
        file,
        field: exportName,
        message: "Contract export name does not match the canonical export identifier.",
        got: exportName,
        expected: expectedExportName,
        fix: `Rename the export to \`export const ${expectedExportName} = ${importedHelper.helperName}({ ... });\`.`,
      }),
    );
    return { ok: false, diagnostics };
  }

  // Helper call: `helperName(<literal>)`
  const callTok = cur();
  if (!at("ident", importedHelper.helperName)) {
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_HELPER_CALL",
        file,
        field: `line ${callTok.line}:${callTok.col}`,
        message: "Contract export must call the imported canonical helper directly.",
        got: callTok.value || "<eof>",
        expected: `${importedHelper.helperName}({ ... })`,
        fix: `Wrap the object literal in \`${importedHelper.helperName}({ ... })\`.`,
      }),
    );
    return { ok: false, diagnostics };
  }
  next();

  if (!at("punct", "(")) {
    failAt(
      cur(),
      "INVALID_HELPER_CALL",
      "Expected `(` after helper identifier.",
      `Call \`${importedHelper.helperName}({ ... })\`.`,
    );
    return { ok: false, diagnostics };
  }
  next(); // '('

  const parseLiteral = (): JsonValue | undefined => {
    const tok = cur();
    if (tok.kind === "string") {
      next();
      return tok.value;
    }
    if (tok.kind === "number") {
      next();
      const cleaned = tok.value.replace(/_/g, "");
      const num = Number(cleaned);
      if (!Number.isFinite(num)) {
        failAt(
          tok,
          "INVALID_NUMBER_LITERAL",
          "Numeric literal must be a finite number.",
          "Replace with a finite decimal literal.",
        );
        return undefined;
      }
      return num;
    }
    if (tok.kind === "punct" && tok.value === "-") {
      next();
      const numTok = cur();
      if (numTok.kind !== "number") {
        failAt(
          numTok,
          "INERT_EXPRESSION_FORBIDDEN",
          "Unary `-` is only allowed before a numeric literal.",
          "Use a plain numeric literal.",
        );
        return undefined;
      }
      next();
      const num = -Number(numTok.value.replace(/_/g, ""));
      if (!Number.isFinite(num)) {
        failAt(
          numTok,
          "INVALID_NUMBER_LITERAL",
          "Numeric literal must be a finite number.",
          "Replace with a finite decimal literal.",
        );
        return undefined;
      }
      return num;
    }
    if (tok.kind === "ident" && tok.value === "true") {
      next();
      return true;
    }
    if (tok.kind === "ident" && tok.value === "false") {
      next();
      return false;
    }
    if (tok.kind === "ident" && tok.value === "null") {
      next();
      return null;
    }
    if (tok.kind === "punct" && tok.value === "[") {
      next();
      const items: JsonValue[] = [];
      while (!at("punct", "]") && !at("eof")) {
        const elem = parseLiteral();
        if (elem === undefined) return undefined;
        items.push(elem);
        if (at("punct", ",")) {
          next();
        } else {
          break;
        }
      }
      if (!at("punct", "]")) {
        failAt(
          cur(),
          "PARSE_EXPECTED_BRACKET",
          "Expected `]` closing array literal.",
          "Close the array literal with `]`.",
        );
        return undefined;
      }
      next();
      return items;
    }
    if (tok.kind === "punct" && tok.value === "{") {
      next();
      const obj: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
      const seenKeys = new Set<string>();
      while (!at("punct", "}") && !at("eof")) {
        const keyTok = cur();
        if (keyTok.kind !== "ident" && keyTok.kind !== "string") {
          failAt(
            keyTok,
            "INERT_OBJECT_KEY_FORBIDDEN",
            "Object keys must be static identifiers or string literals (spreads and computed keys are forbidden).",
            "Replace spreads or computed keys with explicit literal properties.",
          );
          return undefined;
        }
        next();
        const key = keyTok.value;
        if (key === "__proto__" || key === "toJSON") {
          failAt(
            keyTok,
            key === "__proto__" ? "FORBIDDEN_PROTO_KEY" : "FORBIDDEN_TOJSON",
            `Property key \`${key}\` is forbidden in declarative contracts.`,
            `Remove the \`${key}\` property.`,
          );
          return undefined;
        }
        if (seenKeys.has(key)) {
          failAt(
            keyTok,
            "DUPLICATE_OBJECT_KEY",
            "Duplicate property key in object literal.",
            "Remove the duplicate key so each property is declared once.",
          );
          return undefined;
        }
        seenKeys.add(key);

        if (!at("punct", ":")) {
          failAt(
            cur(),
            "INERT_SHORTHAND_FORBIDDEN",
            "Expected `:` after object property key (shorthand properties and methods are forbidden).",
            "Write an explicit `key: <literal>` property.",
          );
          return undefined;
        }
        next(); // ':'

        const val = parseLiteral();
        if (val === undefined) return undefined;
        obj[key] = val;

        if (at("punct", ",")) {
          next();
        } else {
          break;
        }
      }
      if (!at("punct", "}")) {
        failAt(
          cur(),
          "PARSE_EXPECTED_BRACE",
          "Expected `}` closing object literal.",
          "Close the object literal with `}`.",
        );
        return undefined;
      }
      next();
      return obj;
    }

    failAt(
      tok,
      "INERT_EXPRESSION_FORBIDDEN",
      "Runtime expressions and non-literal identifiers are forbidden in declarative contracts.",
      "Replace this expression with a pure JSON-compatible literal (`string`, `number`, `boolean`, `null`, array, or plain object).",
    );
    return undefined;
  };

  const parsedValue = parseLiteral();
  if (parsedValue === undefined) {
    return { ok: false, diagnostics };
  }

  if (at("punct", ",")) {
    next(); // allow optional trailing comma in helper call
  }

  if (!at("punct", ")")) {
    failAt(
      cur(),
      "INVALID_HELPER_CALL",
      "Expected `)` closing the `define*` helper call (only a single literal argument is allowed).",
      `Pass a single object literal to \`${importedHelper.helperName}({ ... })\`.`,
    );
    return { ok: false, diagnostics };
  }
  next(); // ')'

  if (at("punct", ";")) {
    next();
  }

  if (!at("eof")) {
    failAt(
      cur(),
      "EXTRA_STATEMENTS_FORBIDDEN",
      "Declarative contracts must contain only imports and a single `define*` export.",
      "Remove extra statements, helpers, or side-effect code from this manifest.",
    );
    return { ok: false, diagnostics };
  }

  return {
    ok: true,
    value: deepFreeze(parsedValue),
    exportName,
    helperName: importedHelper.helperName,
    modulePath: importedHelper.modulePath,
  };
}
