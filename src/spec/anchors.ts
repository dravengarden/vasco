// Deterministic, non-executing resolution of verification anchors.
// Source declarations are inspected lexically, never by loading test modules.
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import type { Anchor, AnchorFix } from "./model.ts";

const SOURCE_EXTENSION = /\.(?:rs|go|py|swift|[cm]?[jt]sx?)$/;

/** A runner identity may itself contain ::. Only its first separator, after
 * a recognized source extension, introduces a file hint. */
export function anchorFileHint(value: string): { path: string; name: string } | undefined {
  const separator = value.indexOf("::");
  if (separator < 0) return undefined;
  const path = value.slice(0, separator);
  return SOURCE_EXTENSION.test(path) ? { path, name: value.slice(separator + 2) } : undefined;
}

export function isAnchorSource(path: string): boolean {
  return (
    SOURCE_EXTENSION.test(path) ||
    /(?:^|\/)(?:Cargo\.toml|package\.json|[Jj]ustfile|\.justfile)$/.test(path)
  );
}

interface Token {
  readonly kind: "word" | "symbol" | "string";
  readonly text: string;
}

type Language = "rust" | "js" | "go" | "python" | "swift";

function blockCommentEnd(source: string, start: number, nested: boolean): number {
  let depth = 1;
  let i = start + 2;
  while (i < source.length && depth > 0) {
    if (nested && source.startsWith("/*", i)) {
      depth++;
      i += 2;
    } else if (source.startsWith("*/", i)) {
      depth--;
      i += 2;
    } else i++;
  }
  return i;
}

function lineCommentEnd(source: string, start: number): number {
  const end = source.indexOf("\n", start);
  return end < 0 ? source.length : end;
}

/** Swift extended delimiters and multiline strings are opaque, including
 * interpolation expressions (which may themselves contain strings). */
function swiftStringEnd(source: string, start: number, nesting = 0): number | undefined {
  const opening = /^(#*)("""|")/.exec(source.slice(start));
  if (opening === null) return undefined;
  if (nesting > 64) return source.length;
  const hashes = opening[1] ?? "";
  const close = (opening[2] ?? '"') + hashes;
  const escape = "\\" + hashes;
  let i = start + opening[0].length;
  while (i < source.length) {
    if (source.startsWith(close, i)) return i + close.length;
    if (!source.startsWith(escape, i)) {
      i++;
      continue;
    }
    i += escape.length;
    if (source[i] !== "(") {
      i++;
      continue;
    }
    let depth = 1;
    i++;
    while (i < source.length && depth > 0) {
      const quoted = swiftStringEnd(source, i, nesting + 1);
      if (quoted !== undefined) i = quoted;
      else if (source.startsWith("/*", i)) i = blockCommentEnd(source, i, true);
      else if (source.startsWith("//", i)) i = lineCommentEnd(source, i);
      else {
        if (source[i] === "(") depth++;
        else if (source[i] === ")") depth--;
        i++;
      }
    }
  }
  return source.length;
}

function lexSource(source: string, language: Language): readonly Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? "";
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (source.startsWith("//", i)) {
      i = lineCommentEnd(source, i);
      continue;
    }
    if (source.startsWith("/*", i)) {
      i = blockCommentEnd(source, i, language === "rust" || language === "swift");
      continue;
    }
    if (language === "swift" && (ch === '"' || ch === "#")) {
      const end = swiftStringEnd(source, i);
      if (end !== undefined) {
        i = end;
        tokens.push({ kind: "string", text: "" });
        continue;
      }
    }
    if (language === "rust" && (ch === "r" || ch === "b" || ch === "c")) {
      const raw = /^(?:br|cr|r)(#*)"/.exec(source.slice(i));
      if (raw !== null) {
        const endMarker = '"' + (raw[1] ?? "");
        const end = source.indexOf(endMarker, i + raw[0].length);
        i = end < 0 ? source.length : end + endMarker.length;
        tokens.push({ kind: "string", text: "" });
        continue;
      }
    }
    // Rust lifetime tokens are not quote-delimited character strings.
    const lifetime =
      language === "rust" && ch === "'" ? /^'[A-Za-z_]\w*(?![\w'])/.exec(source.slice(i)) : null;
    if (lifetime !== null) {
      tokens.push({ kind: "word", text: lifetime[0] });
      i += lifetime[0].length;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let value = "";
      let staticString = true;
      i++;
      while (i < source.length) {
        const next = source[i++] ?? "";
        if (next === quote) break;
        if (next === "\\" && !(quote === "`" && language === "go")) {
          const escaped = source[i++] ?? "";
          value +=
            escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped === "r" ? "\r" : escaped;
        } else {
          if (quote === "`" && language === "js" && next === "$" && source[i] === "{") {
            staticString = false;
          }
          value += next;
        }
      }
      tokens.push({ kind: "string", text: staticString ? value : "" });
      continue;
    }
    // JS regex literals in expression-prefix positions aren't test calls.
    const prev = tokens.at(-1)?.text;
    if (
      language === "js" &&
      ch === "/" &&
      (prev === undefined || /^(?:[=(:,;!&|?{[]|return|case|throw|=>)$/.test(prev))
    ) {
      let inClass = false;
      i++;
      while (i < source.length) {
        const next = source[i++] ?? "";
        if (next === "\\") i++;
        else if (next === "[") inClass = true;
        else if (next === "]") inClass = false;
        else if (next === "/" && !inClass) break;
        else if (next === "\n") break;
      }
      while (/[a-z]/i.test(source[i] ?? "")) i++;
      tokens.push({ kind: "string", text: "" });
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let end = i + 1;
      while (/[A-Za-z0-9_$]/.test(source[end] ?? "")) end++;
      tokens.push({ kind: "word", text: source.slice(i, end) });
      i = end;
    } else {
      const symbol =
        source.startsWith("::", i) || source.startsWith("=>", i) ? source.slice(i, i + 2) : ch;
      tokens.push({ kind: "symbol", text: symbol });
      i += symbol.length;
    }
  }
  return tokens;
}

function isToken(tokens: readonly Token[], index: number, text: string): boolean {
  const token = tokens[index];
  return token?.kind !== "string" && token?.text === text;
}

function balancedEnd(tokens: readonly Token[], start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    if (isToken(tokens, i, open)) depth++;
    if (isToken(tokens, i, close) && --depth === 0) return i + 1;
  }
  return tokens.length;
}

interface TestDeclaration {
  readonly name: string;
  readonly modules: readonly string[];
}

function rustAttributeInfo(
  tokens: readonly Token[],
  start: number,
): {
  readonly next: number;
  readonly test: boolean;
  readonly ignored: boolean;
} {
  let next = start;
  let test = false;
  let ignored = false;
  while (isToken(tokens, next, "#") && isToken(tokens, next + 1, "[")) {
    const end = balancedEnd(tokens, next + 1, "[", "]");
    const attr = tokens.slice(next + 2, end - 1);
    const first = attr[0]?.text;
    test ||=
      (first === "test" && attr.length === 1) ||
      ((first === "tokio" || first === "sqlx") &&
        isToken(attr, 1, "::") &&
        isToken(attr, 2, "test"));
    ignored ||=
      first === "ignore" ||
      (first === "cfg_attr" &&
        attr.some((token) => token.kind === "word" && token.text === "ignore"));
    next = end;
  }
  return { next, test, ignored };
}

function rustTests(tokens: readonly Token[]): readonly TestDeclaration[] {
  const tests: TestDeclaration[] = [];
  const scopes: (string | undefined)[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (
      isToken(tokens, i, "mod") &&
      tokens[i + 1]?.kind === "word" &&
      isToken(tokens, i + 2, "{")
    ) {
      scopes.push(tokens[i + 1]?.text);
      i += 2;
      continue;
    }
    if (isToken(tokens, i, "{")) scopes.push(undefined);
    if (isToken(tokens, i, "}")) scopes.pop();
    if (!isToken(tokens, i, "#") || !isToken(tokens, i + 1, "[")) continue;

    const attributes = rustAttributeInfo(tokens, i);
    let next = attributes.next;
    i = next - 1;
    if (!attributes.test || attributes.ignored) continue;
    // Other attributes and ordinary fn modifiers may precede the declaration.
    if (isToken(tokens, next, "pub")) {
      next++;
      if (isToken(tokens, next, "(")) next = balancedEnd(tokens, next, "(", ")");
    }
    while (["async", "unsafe", "const"].some((modifier) => isToken(tokens, next, modifier))) next++;
    if (
      isToken(tokens, next, "fn") &&
      tokens[next + 1]?.kind === "word" &&
      isToken(tokens, next + 2, "(")
    ) {
      tests.push({
        name: tokens[next + 1]?.text ?? "",
        modules: scopes.filter((name): name is string => name !== undefined),
      });
    }
  }
  return tests;
}

function jsTests(tokens: readonly Token[]): readonly TestDeclaration[] {
  const tests: TestDeclaration[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.kind !== "word" || (token.text !== "test" && token.text !== "it")) continue;
    if ([".", "function", "new"].some((prefix) => isToken(tokens, i - 1, prefix))) continue;
    const call = isToken(tokens, i + 1, ".") && isToken(tokens, i + 2, "only") ? i + 3 : i + 1;
    const label = tokens[call + 1];
    if (
      isToken(tokens, call, "(") &&
      label?.kind === "string" &&
      label.text !== "" &&
      isToken(tokens, call + 2, ",")
    ) {
      tests.push({ name: label.text, modules: [] });
    }
  }
  return tests;
}

function goTests(tokens: readonly Token[]): readonly TestDeclaration[] {
  return tokens.flatMap((token, i) => {
    const name = tokens[i + 1];
    return token.kind === "word" &&
      token.text === "func" &&
      name?.kind === "word" &&
      /^Test(?:[^a-z]|$)/.test(name.text) &&
      isToken(tokens, i + 2, "(")
      ? [{ name: name.text, modules: [] }]
      : [];
  });
}

// Python logical statements preserve indentation while treating strings and
// comments (including raw/formatted triple-quoted strings) as opaque tokens.
function pythonStringEnd(source: string, start: number, nesting = 0): number | undefined {
  const opening = /^(br|rb|fr|rf|[rubf])?("""|'''|"|')/i.exec(source.slice(start));
  if (opening === null) return undefined;
  if (nesting > 64) return source.length;
  const quote = opening[2] ?? '"';
  const formatted = /f/i.test(opening[1] ?? "");
  let i = start + opening[0].length;
  while (i < source.length) {
    if (source.startsWith(quote, i)) return i + quote.length;
    if (source[i] === "\\")
      i += 2; // Raw Python strings also escape their delimiter.
    else if (formatted && source.startsWith("{{", i)) i += 2;
    else if (formatted && source[i] === "{") {
      // Skip replacement fields, including quoted strings inside expressions.
      let depth = 1;
      i++;
      while (i < source.length && depth > 0) {
        const quoted = pythonStringEnd(source, i, nesting + 1);
        if (quoted !== undefined) i = quoted;
        else if (source[i] === "#") i = lineCommentEnd(source, i);
        else {
          if (source[i] === "{") depth++;
          else if (source[i] === "}") depth--;
          i++;
        }
      }
    } else i++;
  }
  return source.length;
}

interface PythonStatement {
  readonly indent: number;
  readonly tokens: readonly Token[];
}

function pythonStatements(text: string): readonly PythonStatement[] {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const statements: PythonStatement[] = [];
  let tokens: Token[] = [];
  let depth = 0;
  let lineStart = 0;
  let indent = 0;
  for (let i = 0; i < source.length;) {
    const ch = source[i] ?? "";
    if (ch === "\n") {
      if (depth === 0 && tokens.length > 0) {
        statements.push({ indent, tokens });
        tokens = [];
      }
      lineStart = ++i;
    } else if (source.startsWith("\\\n", i)) {
      i += 2;
      lineStart = i;
    } else if (/\s/.test(ch)) i++;
    else if (ch === "#") i = lineCommentEnd(source, i);
    else {
      if (tokens.length === 0) {
        indent = 0;
        for (const space of source.slice(lineStart, i))
          indent += space === "\t" ? 8 - (indent % 8) : 1;
      }
      const quoted = pythonStringEnd(source, i);
      if (quoted !== undefined) {
        tokens.push({ kind: "string", text: "" });
        i = quoted;
      } else if (/[\p{L}\p{N}_]/u.test(ch)) {
        let end = i + 1;
        while (/[\p{L}\p{N}_]/u.test(source[end] ?? "")) end++;
        tokens.push({ kind: "word", text: source.slice(i, end) });
        i = end;
      } else {
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
        tokens.push({ kind: "symbol", text: ch });
        i++;
      }
    }
  }
  if (tokens.length > 0) statements.push({ indent, tokens });
  return statements;
}

function skippedPythonDecorator(tokens: readonly Token[]): boolean {
  const matches = (prefix: readonly string[]) =>
    prefix.every((word, i) => isToken(tokens, i, word));
  return (
    (matches(["@", "pytest", ".", "mark", "."]) &&
      ["skip", "skipif"].some((name) => isToken(tokens, 5, name))) ||
    (matches(["@", "unittest", "."]) && isToken(tokens, 3, "skip"))
  );
}

function pythonTests(source: string): readonly TestDeclaration[] {
  const tests: TestDeclaration[] = [];
  const scopes: { indent: number; name: string; kind: "class" | "def"; skipped: boolean }[] = [];
  let decoratorIndent = -1;
  let skipped = false;
  for (const { indent, tokens } of pythonStatements(source)) {
    while (scopes.length > 0 && (scopes.at(-1)?.indent ?? -1) >= indent) scopes.pop();
    if (decoratorIndent !== indent) skipped = false;
    if (isToken(tokens, 0, "@")) {
      decoratorIndent = indent;
      skipped ||= skippedPythonDecorator(tokens);
      continue;
    }
    const ignored = skipped || scopes.some((scope) => scope.skipped);
    decoratorIndent = -1;
    skipped = false;
    const at = isToken(tokens, 0, "async") ? 1 : 0;
    const name = tokens[at + 1];
    if (name?.kind !== "word") continue;
    if (isToken(tokens, at, "class")) {
      scopes.push({ indent, name: name.text, kind: "class", skipped: ignored });
    } else if (isToken(tokens, at, "def") && isToken(tokens, at + 2, "(")) {
      if (
        !ignored &&
        name.text.startsWith("test_") &&
        !scopes.some((scope) => scope.kind === "def")
      )
        tests.push({ name: name.text, modules: scopes.map((scope) => scope.name) });
      scopes.push({ indent, name: name.text, kind: "def", skipped: ignored });
    }
  }
  return tests;
}

function swiftTests(tokens: readonly Token[]): readonly TestDeclaration[] {
  const tests: TestDeclaration[] = [];
  let annotated = false;
  let disabled = false;
  const modifiers = new Set([
    "public",
    "private",
    "fileprivate",
    "internal",
    "package",
    "open",
    "static",
    "class",
    "final",
    "override",
    "mutating",
    "nonmutating",
    "nonisolated",
    "distributed",
    "isolated",
    "dynamic",
  ]);
  for (let i = 0; i < tokens.length; i++) {
    if (isToken(tokens, i, "@") && tokens[i + 1]?.kind === "word") {
      const isTest = isToken(tokens, i + 1, "Test");
      annotated ||= isTest;
      i++;
      if (isToken(tokens, i + 1, "(")) {
        const end = balancedEnd(tokens, i + 1, "(", ")");
        if (isTest)
          for (let j = i + 2; j < end; j++)
            if (isToken(tokens, j, ".") && isToken(tokens, j + 1, "disabled")) disabled = true;
        i = end - 1;
      }
      continue;
    }
    const token = tokens[i];
    if (token?.kind === "word" && modifiers.has(token.text)) {
      if (isToken(tokens, i + 1, "(")) i = balancedEnd(tokens, i + 1, "(", ")") - 1;
      continue;
    }
    const name = tokens[i + 1];
    if (
      !disabled &&
      isToken(tokens, i, "func") &&
      name?.kind === "word" &&
      (annotated || name.text.startsWith("test")) &&
      isToken(tokens, i + 2, "(")
    )
      tests.push({ name: name.text, modules: [] });
    annotated = false;
    disabled = false;
  }
  return tests;
}

function findPackage(
  path: string,
  files: Readonly<Record<string, string>>,
  language: Language,
): {
  readonly name?: string;
  readonly relative: string;
} {
  const parts = path.split("/");
  const filename = parts.pop() ?? "";
  for (let size = parts.length; size >= 0; size--) {
    const dir = parts.slice(0, size).join("/");
    const prefix = dir === "" ? "" : dir + "/";
    if (language === "rust") {
      const manifest = files[prefix + "Cargo.toml"];
      if (manifest === undefined) continue;
      const pkg = /^\[package\][ \t]*(?:\r?\n)([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(manifest)?.[1];
      const name =
        pkg === undefined ? undefined : /^\s*name\s*=\s*["']([^"']+)["']/m.exec(pkg)?.[1];
      if (name !== undefined)
        return {
          name: name.replace(/-/g, "_"),
          relative: parts.slice(size).concat(filename).join("/"),
        };
    } else if (language === "js") {
      const manifest = files[prefix + "package.json"];
      if (manifest === undefined) continue;
      try {
        const pkg = JSON.parse(manifest) as { readonly name?: string };
        if (typeof pkg?.name === "string")
          return { name: pkg.name, relative: parts.slice(size).concat(filename).join("/") };
      } catch {
        // Unrelated, malformed manifests don't resolve a package identity.
      }
    }
  }
  return { relative: path };
}

interface TestSymbol {
  readonly path: string;
  readonly fileIdentities: readonly string[];
  readonly identities: readonly string[];
}

function testSymbols(
  path: string,
  text: string,
  files: Readonly<Record<string, string>>,
): readonly TestSymbol[] {
  const language = path.endsWith(".rs")
    ? "rust"
    : path.endsWith("_test.go")
      ? "go"
      : /\.[cm]?[jt]sx?$/.test(path)
        ? "js"
        : path.endsWith(".py")
          ? "python"
          : path.endsWith(".swift")
            ? "swift"
            : undefined;
  if (language === undefined) return [];
  const tokens =
    language === "python"
      ? []
      : lexSource(language === "swift" ? text.replace(/\r\n?/g, "\n") : text, language);
  const declarations =
    language === "rust"
      ? rustTests(tokens)
      : language === "go"
        ? goTests(tokens)
        : language === "python"
          ? pythonTests(text)
          : language === "swift"
            ? swiftTests(tokens)
            : jsTests(tokens);
  if (declarations.length === 0) return [];
  const pkg = findPackage(path, files, language);
  const relativeModules = pkg.relative.replace(/\.[^./]+$/, "").split("/");
  if (language === "rust" && ["mod", "lib", "main"].includes(relativeModules.at(-1) ?? ""))
    relativeModules.pop();
  const fileModules = relativeModules[0] === "src" ? relativeModules.slice(1) : relativeModules;
  const fallbackName = path.split("/")[0];
  const goPackage = tokens.findIndex((token) => token.kind === "word" && token.text === "package");
  const packageName =
    pkg.name ?? (language === "go" && goPackage >= 0 ? tokens[goPackage + 1]?.text : undefined);
  return declarations.map((decl) => {
    const fileIdentities = [decl.name];
    if (language === "python" && decl.modules.length > 0)
      fileIdentities.push([...decl.modules, decl.name].join("::"));
    const identities = new Set(fileIdentities);
    const moduleVariants = [decl.modules];
    // Conventional Rust test modules may be addressed by their owning module,
    // as well as by the full runner identity. Ambiguous aliases still fail.
    if (language === "rust" && decl.modules.at(-1) === "tests")
      moduleVariants.push(decl.modules.slice(0, -1));
    for (const nested of moduleVariants) {
      for (const prefix of [fileModules, relativeModules]) {
        const modules = [...prefix, ...nested, decl.name];
        identities.add(modules.join("::"));
        if (packageName !== undefined) {
          identities.add([packageName, ...modules].join("::"));
          if (language === "rust")
            identities.add([packageName.replace(/_/g, "-"), ...modules].join("::"));
          if (language === "go") identities.add([packageName, decl.name].join("::"));
        } else if (language === "rust" && fallbackName !== undefined && fallbackName !== "src") {
          const sourceIndex = modules.indexOf("src");
          if (sourceIndex >= 0)
            identities.add(
              [...modules.slice(0, sourceIndex), ...modules.slice(sourceIndex + 1)].join("::"),
            );
        }
      }
    }
    return { path, fileIdentities, identities: [...identities] };
  });
}

function storyExportExists(source: string, name: string): boolean {
  const tokens = lexSource(source, "js");
  for (const [i, token] of tokens.entries()) {
    if (token.kind !== "word" || token.text !== "export") continue;
    let at = i + 1;
    if (isToken(tokens, at, "default") && name === "default") return true;
    if (isToken(tokens, at, "async")) at++;
    if (
      ["const", "let", "var", "function", "class"].some((kind) => isToken(tokens, at, kind)) &&
      tokens[at + 1]?.kind === "word" &&
      tokens[at + 1]?.text === name
    )
      return true;
    if (isToken(tokens, at, "{")) {
      const end = balancedEnd(tokens, at, "{", "}");
      for (let j = at + 1; j < end - 1; j++) {
        const binding = tokens[j];
        if (binding?.kind !== "word" || binding.text === "type" || isToken(tokens, j - 1, "type"))
          continue;
        if (isToken(tokens, j + 1, "as")) {
          if (tokens[j + 2]?.text === name) return true;
          j += 2;
        } else if (binding.text === name && (j === at + 1 || isToken(tokens, j - 1, ",")))
          return true;
      }
    }
  }
  return false;
}

function availableChecks(files: Readonly<Record<string, string>>): Set<string> {
  const names = new Set<string>();
  for (const path of ["justfile", "Justfile", ".justfile"]) {
    for (const line of (files[path] ?? "").split(/\r?\n/)) {
      const recipe = /^([A-Za-z_][\w-]*)(?:\s+[^:#=]*)?\s*:(?!=)/.exec(line)?.[1];
      const alias = /^alias\s+([\w-]+)\s*:=/.exec(line)?.[1];
      if (recipe !== undefined) names.add(recipe);
      if (alias !== undefined) names.add(alias);
    }
  }
  try {
    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      readonly scripts?: Record<string, string>;
    };
    for (const [name, command] of Object.entries(pkg?.scripts ?? {})) {
      if (typeof command === "string" && command.trim() !== "") names.add(name);
    }
  } catch {
    // A malformed optional package.json cannot verify a check target.
  }
  return names;
}

function anchorDiagnostic(
  anchor: Anchor,
  code: string,
  message: string,
  fix: string,
  severity: "error" | "warning" = "error",
): Diagnostic {
  return createDiagnostic({
    code,
    severity,
    file: anchor.path,
    field: anchor.path === "<argv>" ? `argv[${anchor.line - 1}]` : `line ${anchor.line}`,
    message,
    fix,
  });
}

/** Resolve anchor identities once per bundle and return non-destructive relocation suggestions. */
export function validateAnchors(
  anchors: readonly Anchor[],
  files: Readonly<Record<string, string>>,
  checkTargets: readonly string[] = [],
): {
  readonly diagnostics: readonly Diagnostic[];
  readonly fixes: readonly AnchorFix[];
} {
  const diagnostics: Diagnostic[] = [];
  const fixes: AnchorFix[] = [];
  const tests = anchors.some((anchor) => anchor.kind === "test")
    ? Object.entries(files)
        .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(([path, text]) => testSymbols(path, text, files))
    : [];
  const checks = availableChecks(files);
  for (const target of checkTargets) checks.add(target);
  for (const anchor of anchors) {
    if (anchor.kind === "manual") {
      if (anchor.value.trim() === "")
        diagnostics.push(
          anchorDiagnostic(
            anchor,
            "EMPTY_MANUAL_ANCHOR",
            "Manual verification needs a note.",
            "Describe the human verification step.",
          ),
        );
      continue;
    }
    if (anchor.kind === "check") {
      if (!checks.has(anchor.value))
        diagnostics.push(
          anchorDiagnostic(
            anchor,
            "MISSING_CHECK_ANCHOR",
            `No configured check recipe named ${anchor.value}.`,
            "Use a real justfile recipe or configured package script.",
          ),
        );
      continue;
    }
    const fileHint = anchorFileHint(anchor.value);
    const hint = fileHint?.path ?? "";
    const name = fileHint?.name ?? "";
    if (anchor.kind === "story") {
      if (
        !isSpecRepoPath(hint) ||
        name === "" ||
        !Object.hasOwn(files, hint) ||
        !storyExportExists(files[hint] ?? "", name)
      ) {
        diagnostics.push(
          anchorDiagnostic(
            anchor,
            "MISSING_STORY_ANCHOR",
            `Story export not found: ${anchor.value}.`,
            "Reference a real story file and exported story name.",
          ),
        );
      }
      continue;
    }

    if (fileHint !== undefined) {
      if (!isSpecRepoPath(hint) || name === "") {
        diagnostics.push(
          anchorDiagnostic(
            anchor,
            "INVALID_TEST_ANCHOR",
            "Invalid test file hint.",
            "Use a clean repo-relative file path followed by ::test_name.",
          ),
        );
        continue;
      }
      const candidates = tests.filter((symbol) => symbol.fileIdentities.includes(name));
      const exact = candidates.filter((symbol) => symbol.path === hint);
      if (exact.length === 1) continue;
      if (exact.length === 0 && candidates.length === 1 && candidates[0] !== undefined) {
        const replacement = `${candidates[0].path}::${name}`;
        diagnostics.push(
          anchorDiagnostic(
            anchor,
            "RELOCATED_TEST_ANCHOR",
            `Test moved to ${candidates[0].path}.`,
            anchor.path === "<argv>"
              ? `Use test:${replacement} in the proposed anchor.`
              : "Run vasco spec check --fix-anchors to update the file hint.",
            "warning",
          ),
        );
        fixes.push({
          path: anchor.path,
          line: anchor.line,
          from: `test:${anchor.value}`,
          to: `test:${replacement}`,
        });
        continue;
      }
      diagnostics.push(
        anchorDiagnostic(
          anchor,
          candidates.length > 1 ? "AMBIGUOUS_TEST_ANCHOR" : "MISSING_TEST_ANCHOR",
          `Test identity could not be resolved uniquely: ${anchor.value}.`,
          "Reference the qualified identity of a real, enabled test.",
        ),
      );
    } else {
      const candidates = tests.filter((symbol) => symbol.identities.includes(anchor.value));
      if (candidates.length !== 1)
        diagnostics.push(
          anchorDiagnostic(
            anchor,
            candidates.length > 1 ? "AMBIGUOUS_TEST_ANCHOR" : "MISSING_TEST_ANCHOR",
            `Test identity could not be resolved uniquely: ${anchor.value}.`,
            "Reference the qualified identity of a real, enabled test.",
          ),
        );
    }
  }
  return { diagnostics, fixes };
}
