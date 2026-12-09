// Unified CLI output helpers (clean table, canonical JSON, minimal YAML, and
// stderr-only status lines so stdout remains strictly machine-parseable).

import process from "node:process";
import { formatDiagnosticsJson, formatDiagnosticsText, type Diagnostic } from "../dsl/index.ts";

export type OutputFormat = "table" | "json" | "yaml";

export function parseOutputFormat(raw: string | undefined): OutputFormat {
  if (raw === undefined || raw === "" || raw === "table") return "table";
  if (raw === "json" || raw === "yaml") return raw;
  throw new Error(`unsupported --format ${JSON.stringify(raw)} (expected table, json, or yaml)`);
}

export function printJson(value: object | readonly object[]): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

// The mirrored DSL's runtime declarations intentionally expose only write().
// Finishing stdio is a CLI concern, so keep the additional stream types here.
type CliOutputStream = typeof process.stdout & {
  readonly destroyed: boolean;
  on(event: "error", listener: (error: Error) => void): void;
  once(event: "close", listener: () => void): void;
  end(callback: (error?: Error | null) => void): void;
};

export function isBrokenPipe(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EPIPE";
}

/** Install error handlers before the first write, and finish both streams at CLI shutdown. */
export function prepareOutputDrain(): () => Promise<void> {
  let outputFailed = false;
  const drains = [process.stdout, process.stderr].map((stdio) => {
    const stream = stdio as CliOutputStream;
    let finished = false;
    let settle: (() => void) | undefined;
    const finish = () => {
      finished = true;
      settle?.();
    };
    const fail = (error: unknown) => {
      // A downstream reader such as head may intentionally stop reading.
      if (!isBrokenPipe(error)) {
        outputFailed = true;
        process.exitCode ||= 1;
      }
      finish();
    };
    stream.on("error", fail);
    stream.once("close", finish);
    return () =>
      new Promise<void>((resolve) => {
        if (finished || stream.destroyed) {
          resolve();
          return;
        }
        settle = resolve;
        // Bun's pipe writes may be pending even when writableNeedDrain is
        // false. End with a callback rather than polling stream flags or
        // forcing process.exit() while native pipe buffers are still draining.
        try {
          stream.end((error) => (error ? fail(error) : finish()));
        } catch (error) {
          fail(error);
        }
      });
  });
  return async () => {
    await Promise.all(drains.map((drain) => drain()));
    if (outputFailed) process.exitCode ||= 1;
  };
}

function padCell(text: string, width: number): string {
  return text.length >= width ? text : `${text}${" ".repeat(width - text.length)}`;
}

function tableCell(text: string): string {
  // Flatten multiline cells (and their indentation) without changing
  // intentional spaces in ordinary one-line values such as paths.
  return text.replace(/\s+/g, (space) => (/[^ ]/.test(space) ? " " : space)).trimEnd();
}

export function printTable(
  title: string,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): void {
  const normalizedHeaders = headers.map(tableCell);
  const normalizedRows = rows.map((row) => row.map(tableCell));
  const widths = normalizedHeaders.map((h, col) => {
    let w = h.length;
    for (const r of normalizedRows) {
      const cell = r[col] ?? "";
      if (cell.length > w) w = cell.length;
    }
    return w;
  });
  const renderRow = (row: readonly string[]): string =>
    row
      .map((cell, col) =>
        col === row.length - 1 ? cell : padCell(cell, widths[col] ?? cell.length),
      )
      .join("  ")
      .trimEnd();

  const lines: string[] = [];
  if (title.length > 0) lines.push(tableCell(title));
  lines.push(renderRow(normalizedHeaders));
  lines.push(
    widths
      .map((w) => "-".repeat(w))
      .join("  ")
      .trimEnd(),
  );
  for (const row of normalizedRows) lines.push(renderRow(row));
  process.stdout.write(`${lines.join("\n")}\n`);
}

export function printDiagnostics(diagnostics: readonly Diagnostic[], format: OutputFormat): void {
  if (format === "json") {
    process.stdout.write(formatDiagnosticsJson(diagnostics));
  } else {
    process.stderr.write(`${formatDiagnosticsText(diagnostics)}\n`);
  }
}
