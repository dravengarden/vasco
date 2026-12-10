// Thin CLI adapter for the independent, read-only document graph.
import { resolve } from "node:path";
import process from "node:process";
import {
  DocQueryError,
  findDocs,
  loadDocGraph,
  outlineDoc,
  refsForDoc,
  showDoc,
  type DocFindFilters,
  type DocFindResult,
  type DocOutline,
  type DocRefsResult,
  type DocShow,
  type LineSpan,
} from "../doc/index.ts";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { isBrokenPipe, printDiagnostics, printJson, printTable } from "./output.ts";
import { acceptsPositionals, commandUsage, type CommandInvocation } from "./registry.ts";

function lines(span: LineSpan): string {
  return span.endLine < span.startLine ? "(empty)" : `L${span.startLine}-L${span.endLine}`;
}

function printOutline(result: DocOutline): void {
  printTable(
    `${result.file} (${result.lineCount} lines)`,
    ["level", "lines", "slug", "heading"],
    result.headings.map((heading) => [
      String(heading.level),
      lines(heading),
      heading.slug,
      "  ".repeat(heading.level - 1) + heading.text,
    ]),
  );
  printTable(
    "Requirements",
    ["id", "alias", "lines", "anchors", "title"],
    result.requirements.map((req) => [
      req.id,
      req.legacyAlias ?? "",
      lines(req),
      String(req.anchorCount),
      req.title,
    ]),
  );
}

function printShow(result: DocShow): void {
  printTable(
    `${result.file}:${lines(result)}`,
    ["kind", "id", "title", "status", "areas"],
    [[result.kind, result.id ?? "", result.title, result.status, result.areas.join(", ")]],
  );
  if (result.description !== "") process.stdout.write(result.description + "\n");
  if (result.text !== undefined) process.stdout.write("\n" + result.text);
}

function printFind(result: DocFindResult): void {
  printTable(
    "Document matches",
    ["file", "lines", "kind", "id", "status", "areas", "title"],
    result.matches.map((match) => [
      match.file,
      lines(match),
      match.kind,
      match.id ?? "",
      match.status,
      match.areas.join(", "),
      match.title,
    ]),
  );
}

function printRefs(result: DocRefsResult): void {
  printTable(
    `Markdown links to ${result.target}`,
    ["file", "lines", "label", "target"],
    result.markdownLinks.map((ref) => [ref.file, lines(ref), ref.label, ref.target]),
  );
  printTable(
    "Active change deltas",
    ["change", "id", "operation", "file", "lines"],
    result.activeChangeDeltas.map((ref) => [
      ref.changeId ?? "",
      ref.id ?? "",
      ref.operation ?? "",
      ref.file,
      lines(ref),
    ]),
  );
  printTable(
    "Spec targets",
    ["change", "file", "relation", "target"],
    result.specTargets.map((ref) => [ref.changeId, ref.file, ref.relation, ref.target]),
  );
  printTable(
    "Verified-by anchors",
    ["file", "line", "requirement", "anchor"],
    result.verifiedByAnchors.map((ref) => [
      ref.path,
      String(ref.line),
      ref.requirementId ?? "",
      `${ref.kind}:${ref.value}`,
    ]),
  );
  process.stdout.write(`Covered areas: ${result.coveredAreas.join(", ") || "(none)"}\n`);
}

export async function runDoc({ root, command, parsed }: CommandInvocation): Promise<number> {
  const { strings, lists, booleans, positionals } = parsed;
  const json = strings.format === "json";
  const error = (diagnostic: Diagnostic, code: number, query?: DocQueryError): number => {
    if (json)
      printJson({
        ok: false,
        error_class: query?.errorClass ?? "diagnostic",
        diagnostics: [diagnostic],
        ...(query?.errorClass === "conflict" ? { candidates: query.candidates } : {}),
      });
    else printDiagnostics([diagnostic], "table");
    return code;
  };
  const invalid = (message: string): number =>
    error(
      createDiagnostic({
        code: "INVALID_DOC_ARGUMENT",
        file: "<argv>",
        message,
        fix: `Use \`${commandUsage(command, "doc")}\`.`,
      }),
      2,
    );
  if (!acceptsPositionals(command, positionals))
    return invalid("Incorrect number of positional arguments.");
  for (const flag of command.flags)
    if (
      flag.choices !== undefined &&
      strings[flag.name] !== undefined &&
      !flag.choices.includes(strings[flag.name] ?? "")
    )
      return invalid(`Expected --${flag.name}=${flag.choices.join("|")}.`);

  const output = <T extends object>(result: T, human: (value: T) => void): number => {
    if (json) printJson(result);
    else human(result);
    return 0;
  };
  const target = positionals[0] ?? "";
  try {
    const graph = await loadDocGraph(resolve(root ?? process.cwd()));
    switch (command.name) {
      case "outline":
        return output(outlineDoc(graph, target), printOutline);
      case "show":
        return output(showDoc(graph, target, booleans["span-only"] === true), printShow);
      case "find":
        // All enumerated choices were validated against the command registry.
        return output(
          findDocs(graph, {
            ...(strings.text === undefined ? {} : { text: strings.text }),
            ...(strings.scope === undefined
              ? {}
              : { scope: strings.scope as NonNullable<DocFindFilters["scope"]> }),
            ...(strings.status === undefined
              ? {}
              : { status: strings.status as NonNullable<DocFindFilters["status"]> }),
            ...(strings.kind === undefined
              ? {}
              : { kind: strings.kind as NonNullable<DocFindFilters["kind"]> }),
            ...(strings.in === undefined
              ? {}
              : { in: strings.in as NonNullable<DocFindFilters["in"]> }),
            areas: (lists.area ?? []).flatMap((area) =>
              area
                .split(",")
                .map((part) => part.trim())
                .filter(Boolean),
            ),
            unverified: booleans.unverified === true,
          }),
          printFind,
        );
      case "refs":
        return output(refsForDoc(graph, target), printRefs);
      default:
        return invalid("Unknown doc subcommand.");
    }
  } catch (err) {
    if (isBrokenPipe(err)) throw err;
    const query = err instanceof DocQueryError ? err : undefined;
    return error(
      createDiagnostic({
        code:
          query?.errorClass === "conflict"
            ? "DOC_TARGET_CONFLICT"
            : query
              ? "DOC_TARGET_NOT_FOUND"
              : "DOC_ERROR",
        file: "<doc>",
        message: err instanceof Error ? err.message : String(err),
        fix:
          query?.errorClass === "conflict"
            ? "Use a specific root-relative path or path#L<line> to disambiguate."
            : "Check the target and selected directory or Git worktree; use vasco doc find to discover documents.",
      }),
      1,
      query,
    );
  }
}
