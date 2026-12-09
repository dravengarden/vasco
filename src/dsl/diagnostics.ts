// Template-safe, credential-redacting, self-repairing diagnostics for AI agents
// and humans. Every validator collects all diagnostics in one pass and routes
// values through the redaction boundary before text or JSON rendering.

/**
 * Severity level for a contract or CLI diagnostic.
 * - `"error"`: blocks validation, emission, or mutation (nonzero exit).
 * - `"warning"`: informational hygiene finding that does not abort execution.
 */
export type DiagnosticSeverity = "error" | "warning";

/**
 * Structured, self-repairing diagnostic emitted by Vasco and `vasco/dsl`.
 * Designed so an agent or human can fix every issue in a single edit without
 * reading validator source code.
 */
export interface Diagnostic {
  /** Stable machine-readable rule identifier (UPPER_SNAKE_CASE), e.g. `"UNKNOWN_KEY"`. */
  readonly code: string;
  /** Diagnostic severity (`"error"` blocks execution; `"warning"` is advisory). */
  readonly severity: DiagnosticSeverity;
  /** Repo-relative POSIX path, or `"<argv>"` for CLI argument errors. */
  readonly file: string;
  /** Optional dot/bracket field path (e.g. `"provider.name"`) or argv position (`"argv[2]"`). */
  readonly field?: string;
  /** Optional one-based source location for file-scoped checks. */
  readonly line?: number;
  readonly column?: number;
  /** Concise summary constructed from trusted templates and sanitized parameters. */
  readonly message: string;
  /** Redacted, length-bounded, control-char-escaped representation of the offending value. */
  readonly got?: string;
  /** Exact expected format, regex, or enumerated allow-list. */
  readonly expected?: string;
  /** Closest valid non-secret suggestion from a known allow-list. */
  readonly didYouMean?: string;
  /** Concrete one-step repair instruction. */
  readonly fix: string;
}

/** Non-blocking hygiene information, deliberately outside DiagnosticSeverity. */
export type Advisory = Omit<Diagnostic, "severity">;

/** Input options for {@link createDiagnostic}. */
export interface CreateDiagnosticInput {
  readonly code: string;
  readonly severity?: DiagnosticSeverity;
  readonly file: string;
  readonly field?: string;
  readonly line?: number;
  readonly column?: number;
  readonly message: string;
  /** Raw value to sanitize/redact (pass `sensitive: true` or sensitive field paths to force redaction). */
  readonly got?: string;
  readonly expected?: string;
  /** Candidate non-secret suggestion; ignored automatically when the field is sensitive. */
  readonly didYouMean?: string;
  readonly fix: string;
  /** Force full redaction of `got` regardless of field name. */
  readonly sensitive?: boolean;
}

const MAX_FIELD_LEN = 120;
const MAX_MESSAGE_LEN = 320;
const MAX_FIX_LEN = 320;

const SENSITIVE_PATH_PATTERN =
  /(?:^|[.[\]/_-])(secret|secrets|token|password|passwd|apikey|api_key|credential|credentials|privatekey|private_key|auth|bearer|cookie|sessionkey)(?:$|[.[\]/_-])/i;

const URL_USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;
const KNOWN_TOKEN_PATTERN =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;
const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;

/** Escape ASCII control characters and ANSI sequences, capping output length. */
export function sanitizeDiagnosticText(raw: string, maxLen: number = MAX_MESSAGE_LEN): string {
  const redacted = raw
    .replace(URL_USERINFO_PATTERN, "$1<redacted>@")
    .replace(KNOWN_TOKEN_PATTERN, "<redacted-token>")
    .replace(BEARER_PATTERN, "$1 <redacted>");

  let escaped = "";
  for (let i = 0; i < redacted.length; i++) {
    const code = redacted.charCodeAt(i);
    if (code === 0x0a) {
      escaped += "\\n";
    } else if (code === 0x0d) {
      escaped += "\\r";
    } else if (code === 0x09) {
      escaped += "\\t";
    } else if (code < 0x20 || code === 0x7f) {
      escaped += `\\x${code.toString(16).padStart(2, "0")}`;
    } else {
      escaped += redacted[i] ?? "";
    }
    if (escaped.length >= maxLen) {
      return `${escaped.slice(0, Math.max(0, maxLen - 3))}...`;
    }
  }
  return escaped;
}

/** Reports whether a field path denotes potentially secret/credential data. */
export function isSensitiveField(field: string | undefined): boolean {
  if (field === undefined || field.length === 0) {
    return false;
  }
  return SENSITIVE_PATH_PATTERN.test(field);
}

/** Use the same file key when selecting already-sanitized diagnostic records. */
export function diagnosticFile(path: string): string {
  return sanitizeDiagnosticText(path.replace(/\\/g, "/"), MAX_FIELD_LEN);
}

/**
 * Construct a redacted, length-bounded {@link Diagnostic}.
 * Both text and JSON renderers receive the same sanitized payload.
 */
export function createDiagnostic(input: CreateDiagnosticInput): Diagnostic {
  const sensitive = input.sensitive === true || isSensitiveField(input.field);
  const file = diagnosticFile(input.file);
  const field =
    input.field !== undefined ? sanitizeDiagnosticText(input.field, MAX_FIELD_LEN) : undefined;
  const message = sanitizeDiagnosticText(input.message, MAX_MESSAGE_LEN);
  const fix = sanitizeDiagnosticText(input.fix, MAX_FIX_LEN);
  const expected =
    input.expected !== undefined
      ? sanitizeDiagnosticText(input.expected, MAX_MESSAGE_LEN)
      : undefined;
  const got =
    input.got !== undefined
      ? sensitive
        ? "<redacted>"
        : sanitizeDiagnosticText(input.got, MAX_FIELD_LEN)
      : undefined;
  const suggestion =
    !sensitive && input.didYouMean !== undefined
      ? sanitizeDiagnosticText(input.didYouMean, MAX_FIELD_LEN)
      : undefined;

  return {
    code: input.code,
    severity: input.severity ?? "error",
    file,
    ...(field !== undefined ? { field } : {}),
    ...(input.line !== undefined ? { line: input.line } : {}),
    ...(input.column !== undefined ? { column: input.column } : {}),
    message,
    ...(got !== undefined ? { got } : {}),
    ...(expected !== undefined ? { expected } : {}),
    ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
    fix,
  };
}

/** Construct an advisory using the same sanitization boundary as diagnostics. */
export function createAdvisory(input: Omit<CreateDiagnosticInput, "severity">): Advisory {
  const { severity: _severity, ...advisory } = createDiagnostic(input);
  return advisory;
}

/** Compute Levenshtein edit distance between two short strings. */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  const curr: number[] = Array.from({ length: n + 1 }, () => 0);

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= n; j++) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[n] ?? m + n;
}

/**
 * Find the closest valid non-secret suggestion from a known allow-list.
 * Returns `undefined` when no candidate is close enough or when the match is ambiguous.
 */
export function didYouMean(input: string, allowed: readonly string[]): string | undefined {
  const normalized = input.toLowerCase().replace(/[_-]/g, "");
  if (normalized.length === 0 || allowed.length === 0) {
    return undefined;
  }

  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  let tied = false;

  for (const candidate of allowed) {
    const candNorm = candidate.toLowerCase().replace(/[_-]/g, "");
    if (candNorm === normalized) {
      return candidate;
    }
    const rawDist = levenshtein(input.toLowerCase(), candidate.toLowerCase());
    const normDist = levenshtein(normalized, candNorm);
    const score = Math.min(rawDist, normDist + 0.5);
    const threshold = Math.max(2, Math.floor(candidate.length * 0.4));
    if (score <= threshold) {
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
        tied = false;
      } else if (score === bestScore) {
        tied = true;
      }
    }
  }

  return tied ? undefined : best;
}

/** Deterministically sort diagnostics by file, field, code, and message. */
export function sortDiagnostics<T extends Advisory>(diagnostics: readonly T[]): readonly T[] {
  return diagnostics.toSorted((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    const fa = a.field ?? "";
    const fb = b.field ?? "";
    if (fa !== fb) return fa < fb ? -1 : 1;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.message !== b.message) return a.message < b.message ? -1 : 1;
    return (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0);
  });
}

/** Format diagnostics as readable, AI-self-repairing multi-line plain text. */
export function formatDiagnosticsText(diagnostics: readonly Diagnostic[]): string {
  return formatFindingsText(diagnostics);
}

export function formatAdvisoriesText(advisories: readonly Advisory[]): string {
  return formatFindingsText(advisories);
}

function formatFindingsText(diagnostics: readonly Advisory[]): string {
  const sorted = sortDiagnostics(diagnostics);
  const blocks: string[] = [];
  for (const d of sorted) {
    const location =
      d.field !== undefined
        ? `${d.file}#${d.field}`
        : d.line !== undefined
          ? `${d.file}:${d.line}${d.column === undefined ? "" : `:${d.column}`}`
          : d.file;
    const lines: string[] = [`[${d.code}] ${location}`, `  message:  ${d.message}`];
    if (d.got !== undefined) {
      lines.push(`  got:      ${d.got}`);
    }
    if (d.expected !== undefined) {
      lines.push(`  expected: ${d.expected}`);
    }
    if (d.didYouMean !== undefined) {
      lines.push(`  suggest:  ${d.didYouMean}`);
    }
    lines.push(`  fix:      ${d.fix}`);
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

/** Format diagnostics as deterministic canonical JSON. */
export function formatDiagnosticsJson(diagnostics: readonly Diagnostic[]): string {
  return `${JSON.stringify(sortDiagnostics(diagnostics), null, 2)}\n`;
}

/** Reports whether any diagnostic has severity `"error"`. */
export function hasDiagnosticErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === "error");
}
