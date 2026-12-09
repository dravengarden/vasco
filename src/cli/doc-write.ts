// CLI adapters for explicit document writes. Read-only doc and check commands
// continue to use their own adapters and never invoke these handlers.
import { resolve } from "node:path";
import process from "node:process";
import { fixDocuments, type DocWriteResult, type FixKind } from "../doc/fix.ts";
import type { DocStatus } from "../doc/graph.ts";
import { moveDocument, type DocMoveResult } from "../doc/move.ts";
import { newDocument } from "../doc/new.ts";
import { WriteConflict } from "../doc/write-guard.ts";
import { createDiagnostic } from "../dsl/diagnostics.ts";
import { resolveSpecRepoRoot } from "../spec/bundle.ts";
import { isBrokenPipe, printDiagnostics, printJson, printTable } from "./output.ts";
import { acceptsPositionals, commandUsage, type CommandInvocation } from "./registry.ts";

function report(result: DocWriteResult, json: boolean): number {
  if (json) printJson(result);
  else {
    printTable(
      result.dryRun ? "Planned edits (dry run)" : "Applied edits",
      ["path", "actions"],
      result.edits.map((edit) => [edit.path, edit.actions.join(", ")]),
    );
    if (result.skipped.length > 0) {
      printTable(
        "Skipped files",
        ["file", "code", "reason"],
        result.skipped.map((item) => [item.file, item.code, item.message]),
      );
    }
    if (result.trailerHint !== undefined) process.stdout.write(result.trailerHint + "\n");
  }
  return result.ok ? 0 : 1;
}

function invalid(invocation: CommandInvocation, message: string, parent?: string): number {
  const diagnostic = createDiagnostic({
    code: "INVALID_DOC_ARGUMENT",
    file: "<argv>",
    message,
    fix: `Use \`${commandUsage(invocation.command, parent)}\`.`,
  });
  if (invocation.parsed.strings.format === "json")
    printJson({ ok: false, error_class: "diagnostic", diagnostics: [diagnostic] });
  else printDiagnostics([diagnostic], "table");
  return 2;
}

function failed(error: unknown, json: boolean): number {
  if (isBrokenPipe(error)) throw error;
  const conflict = error instanceof WriteConflict;
  const diagnostic = createDiagnostic({
    code: conflict ? error.code : "DOC_WRITE_ERROR",
    file: conflict ? error.path : "<doc>",
    message: (error as Error).message,
    fix: "Use an accessible, unprotected repository-relative path and resolve any conflicting edits.",
  });
  if (json)
    printJson({
      ok: false,
      error_class: conflict ? "conflict" : "diagnostic",
      diagnostics: [diagnostic],
    });
  else printDiagnostics([diagnostic], "table");
  return 1;
}

export async function runFix(invocation: CommandInvocation): Promise<number> {
  const { strings, booleans, positionals } = invocation.parsed;
  if (strings.format !== "human" && strings.format !== "json")
    return invalid(invocation, "Expected --format=human|json.");
  const selected = (strings.only ?? "index,fmt").split(",").map((name) => name.trim());
  if (selected.some((name) => name !== "index" && name !== "fmt"))
    return invalid(invocation, "--only must be a comma-separated subset of index,fmt.");
  try {
    const root = await resolveSpecRepoRoot(resolve(invocation.root ?? process.cwd()));
    return report(
      await fixDocuments(root, {
        only: selected as FixKind[],
        includeProtected: booleans["include-protected"] === true,
        paths: positionals,
        dryRun: booleans["dry-run"] === true,
      }),
      strings.format === "json",
    );
  } catch (error) {
    return failed(error, strings.format === "json");
  }
}

function nonemptyLine(value: string): boolean {
  if (value.trim() === "") return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0x2028 ||
      code === 0x2029
    )
      return false;
  }
  return true;
}

export async function runDocNew(invocation: CommandInvocation): Promise<number> {
  const { command, parsed } = invocation;
  const { strings, booleans, positionals } = parsed;
  if (!acceptsPositionals(command, positionals))
    return invalid(invocation, "Provide exactly one new document path.", "doc");
  for (const flag of command.flags) {
    const value = strings[flag.name];
    if (flag.required && !value?.trim())
      return invalid(invocation, `Missing required --${flag.name}.`, "doc");
    if (flag.choices !== undefined && !flag.choices.includes(value ?? ""))
      return invalid(invocation, `Expected --${flag.name}=${flag.choices.join("|")}.`, "doc");
  }
  for (const field of ["description", "title", "category"]) {
    const value = strings[field];
    if (value !== undefined && !nonemptyLine(value))
      return invalid(invocation, `--${field} must be a non-empty single line.`, "doc");
  }
  try {
    const root = await resolveSpecRepoRoot(resolve(invocation.root ?? process.cwd()));
    return report(
      await newDocument(root, positionals[0] ?? "", {
        description: strings.description ?? "",
        status: strings.status as DocStatus,
        ...(strings.category === undefined ? {} : { category: strings.category }),
        ...(strings.title === undefined ? {} : { title: strings.title }),
        dryRun: booleans["dry-run"] === true,
      }),
      strings.format === "json",
    );
  } catch (error) {
    return failed(error, strings.format === "json");
  }
}

function reportMove(result: DocMoveResult, json: boolean): number {
  if (json) printJson(result);
  else {
    const { move } = result;
    printTable(
      result.ok ? (result.dryRun ? "Planned move (dry run)" : "Applied move") : "Refused move",
      ["from", "to", "method"],
      [[move.from, move.to, move.method ?? "-"]],
    );
    process.stdout.write("plan_digest: " + result.plan_digest + "\n");
    if (result.edits.length > 0)
      printTable(
        result.ok && !result.dryRun ? "Applied edits" : "Planned edits",
        ["path", "actions"],
        result.edits.map((edit) => [edit.path, edit.actions.join(", ")]),
      );
    if (result.unrewrittenMentions.length > 0)
      printTable(
        "Unrewritten literal mentions (inspect manually)",
        ["file", "line"],
        result.unrewrittenMentions.map((mention) => [
          mention.file,
          mention.line === undefined ? "-" : String(mention.line),
        ]),
      );
    if (result.editorialTrailerHint !== null)
      process.stdout.write(result.editorialTrailerHint + "\n");
    if (result.conflicts.length > 0) printDiagnostics(result.conflicts, "table");
  }
  return result.ok ? 0 : 1;
}

export async function runDocMv(invocation: CommandInvocation): Promise<number> {
  const { strings, booleans, positionals } = invocation.parsed;
  if (!acceptsPositionals(invocation.command, positionals))
    return invalid(invocation, "Provide exactly two document paths.", "doc");
  if (strings.format !== "human" && strings.format !== "json")
    return invalid(invocation, "Expected --format=human|json.", "doc");
  try {
    const root = await resolveSpecRepoRoot(resolve(invocation.root ?? process.cwd()));
    return reportMove(
      await moveDocument(root, positionals[0] ?? "", positionals[1] ?? "", {
        dryRun: booleans["dry-run"] === true,
        ...(strings["plan-digest"] === undefined ? {} : { planDigest: strings["plan-digest"] }),
      }),
      strings.format === "json",
    );
  } catch (error) {
    return failed(error, strings.format === "json");
  }
}
