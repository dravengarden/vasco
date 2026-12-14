// One read-only repository check: evaluate complete graphs, then scope the
// findings for an optional developer-side changed-file view.
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  affectedDocFiles,
  checkDocFormatting,
  checkDocIndex,
  checkDocLinks,
  checkDocuments,
  docTextReader,
  loadDocSnapshot,
  priorDocGraph,
  type DocFindings,
  type DocSnapshot,
} from "../doc/index.ts";
import {
  createDiagnostic,
  diagnosticFile,
  formatAdvisoriesText,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Advisory,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { RATCHET_MANIFEST_PATH } from "../dsl/ratchet-contracts.ts";
import { checkRatchets, type RatchetSnapshotKind } from "../ratchet/index.ts";
import { gitIssue, uniqueDiagnostics, loadReferenceWorkspace } from "../spec/bundle.ts";
import {
  checkAllAnchors,
  checkAnchors,
  checkSpecs,
  resolveSpecRepoRoot,
  type Anchor,
} from "../spec/index.ts";
import { gitText, headCommit, resolveCommit } from "../spec/git-data.ts";
import { SPEC_CONFIG_PATH } from "../spec/paths.ts";
import { isBrokenPipe, printDiagnostics, printJson } from "./output.ts";
import { acceptsPositionals, commandUsage, type CommandInvocation } from "./registry.ts";
import { validateWorkspace } from "./validate.ts";

const CHECKS = ["spec", "doc", "index", "fmt", "ratchet"] as const;

export interface UnifiedCheckResult {
  readonly ok: boolean;
  readonly diagnostics: readonly Diagnostic[];
  readonly advisories: readonly Advisory[];
}

export function printAdvisories(advisories: readonly Advisory[] | undefined): void {
  if (advisories !== undefined && advisories.length > 0)
    process.stderr.write("Advisories (non-blocking):\n" + formatAdvisoriesText(advisories) + "\n");
}

function report(
  result: {
    readonly ok: boolean;
    readonly diagnostics: readonly Diagnostic[];
    readonly advisories?: readonly Advisory[];
  },
  json: boolean,
): number {
  if (json) printJson(result);
  else {
    process.stdout.write(result.ok ? "check ok\n" : "check failed\n");
    if (result.diagnostics.length > 0) printDiagnostics(result.diagnostics, "table");
    printAdvisories(result.advisories);
  }
  return result.ok ? 0 : 1;
}

function invalid(invocation: CommandInvocation, message: string, parent?: string): number {
  const diagnostic = createDiagnostic({
    code: "INVALID_CHECK_ARGUMENT",
    file: "<argv>",
    message,
    fix: `Use \`${commandUsage(invocation.command, parent)}\`.`,
  });
  report({ ok: false, diagnostics: [diagnostic] }, invocation.parsed.strings.format === "json");
  return 2;
}

function ratchetManifestPresent(root: string): boolean {
  try {
    lstatSync(join(root, RATCHET_MANIFEST_PATH));
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}

function configPresent(root: string): boolean {
  try {
    lstatSync(join(root, "vasco.config.ts"));
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}

function nulPaths(text: string): string[] {
  if (text === "") return [];
  if (!text.endsWith("\0")) throw new Error("Expected NUL-terminated Git paths.");
  return text.slice(0, -1).split("\0");
}

async function changedPaths(
  root: string,
  base?: string,
): Promise<{
  paths: ReadonlySet<string>;
  baseline?: string;
}> {
  const head = await headCommit(root);
  const baseOid = base === undefined ? undefined : await resolveCommit(root, base);
  const paths = new Set(
    nulPaths(await gitText(root, ["ls-files", "-z", "--others", "--exclude-standard"])),
  );
  const tip = head ?? baseOid;
  if (tip !== undefined) {
    for (const path of nulPaths(
      await gitText(root, ["diff", "--name-only", "--no-renames", "-z", tip, "--"]),
    ))
      paths.add(path);
  } else {
    // On an unborn branch, staged files are new too.
    for (const path of nulPaths(await gitText(root, ["ls-files", "-z", "--cached"])))
      paths.add(path);
  }
  let baseline = tip;
  if (head !== undefined && baseOid !== undefined) {
    baseline = (await gitText(root, ["merge-base", baseOid, head])).trim();
    for (const path of nulPaths(
      await gitText(root, [
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        `${baseline}..${head}`,
        "--",
      ]),
    ))
      paths.add(path);
  }
  return { paths, ...(baseline === undefined ? {} : { baseline }) };
}

function repoFinding(diagnostic: Diagnostic): boolean {
  return (
    diagnostic.file === "." ||
    diagnostic.file.startsWith("<") ||
    diagnostic.file.startsWith("commit:") ||
    diagnostic.file.startsWith("HEAD:") ||
    diagnostic.file === SPEC_CONFIG_PATH ||
    diagnostic.file.endsWith("/" + SPEC_CONFIG_PATH) ||
    diagnostic.code === "SPEC_ROOT_MISSING" ||
    diagnostic.code === "SPEC_ROOT_REMOVED" ||
    diagnostic.code === "INDEX_ROOT_MISSING"
  );
}

async function scopedDiagnostics(
  root: string,
  snapshot: DocSnapshot,
  diagnostics: readonly Diagnostic[],
  base?: string,
): Promise<readonly Diagnostic[]> {
  const changed = await changedPaths(root, base);
  const affected = new Set(affectedDocFiles(snapshot.graph, changed.paths));
  if (changed.baseline !== undefined && changed.paths.size > 0) {
    const prior = await priorDocGraph(root, snapshot, changed.paths, changed.baseline);
    for (const file of affectedDocFiles(prior, changed.paths)) affected.add(file);
  }
  // Some spec diagnostics name a change directory rather than one member.
  // Use the same sanitized filename keys as createDiagnostic (including long
  // paths), without changing any frozen Diagnostic.file placeholders.
  const keys = new Set<string>();
  for (const path of affected) {
    keys.add(diagnosticFile(path));
    for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1))
      keys.add(diagnosticFile(path.slice(0, slash)));
  }
  return diagnostics.filter((diagnostic) => repoFinding(diagnostic) || keys.has(diagnostic.file));
}

export async function runCheck(invocation: CommandInvocation): Promise<number> {
  const { parsed, command } = invocation;
  const { strings, booleans, positionals } = parsed;
  if (!acceptsPositionals(command, positionals))
    return invalid(invocation, "check accepts no positional arguments.");
  if (strings.format !== "human" && strings.format !== "json")
    return invalid(invocation, "Expected --format=human|json.");
  const requested =
    strings.only === undefined ? CHECKS : strings.only.split(",").map((name) => name.trim());
  if (requested.some((name) => !CHECKS.some((check) => check === name)))
    return invalid(
      invocation,
      "--only must be a comma-separated subset of spec,doc,index,fmt,ratchet.",
    );
  const ratchetSnapshot: RatchetSnapshotKind =
    strings["ratchet-snapshot"] === "staged" ? "staged" : "commit";
  const allowedWarnings = new Set(parsed.lists["allow-warning"]);
  if ([...allowedWarnings].some((code) => !/^[A-Z][A-Z0-9_]*$/.test(code)))
    return invalid(
      invocation,
      "--allow-warning requires one code matching [A-Z][A-Z0-9_]* per occurrence.",
    );
  const selected = new Set(requested);
  const json = strings.format === "json";
  const base = strings.base;
  const strict = booleans.strict === true;
  const diagnostics: Diagnostic[] = [];
  const repoDiagnostics: Diagnostic[] = [];
  const advisories: Advisory[] = [];
  const specFindings = new Set<Diagnostic>();
  const finalize = (findings: readonly Diagnostic[]) =>
    uniqueDiagnostics(
      findings.map((d) =>
        (strict || (booleans["strict-specs"] === true && specFindings.has(d))) &&
        d.severity === "warning" &&
        !allowedWarnings.has(d.code)
          ? { ...d, severity: "error" }
          : d,
      ),
    );
  const collect = (result: DocFindings) => {
    diagnostics.push(...result.diagnostics);
    advisories.push(...result.advisories);
  };
  try {
    const root = await resolveSpecRepoRoot(resolve(invocation.root ?? process.cwd()));
    const workspace = strings.workspace === undefined ? undefined : resolve(strings.workspace);
    if (workspace !== undefined) await loadReferenceWorkspace(workspace);
    // The snapshot always contains the entire worktree, including both old
    // and current path registrations. Only reporting is scoped by --changed.
    let snapshot: DocSnapshot | undefined;
    try {
      snapshot = await loadDocSnapshot(root);
    } catch (error) {
      repoDiagnostics.push(gitIssue(error as Error));
    }
    if (selected.has("spec")) {
      try {
        const checked = await checkSpecs(root, {
          ...(base === undefined ? {} : { base }),
          ...(workspace === undefined ? {} : { workspace }),
          requireSpecs: booleans["require-specs"] === true,
        });
        for (const finding of checked.diagnostics) specFindings.add(finding);
        diagnostics.push(...checked.diagnostics);
        advisories.push(...(checked.advisories ?? []));
      } catch (error) {
        if (isBrokenPipe(error)) throw error;
        repoDiagnostics.push(
          createDiagnostic({
            code: "SPEC_ERROR",
            file: "<spec>",
            message: "Could not evaluate the repository's spec graph.",
            fix: "Check the repository and spec files, then run vasco spec check.",
          }),
        );
      }
      if (configPresent(root)) {
        try {
          const checked = await validateWorkspace(root);
          // Workspace validation (including generated-index parity) is a
          // repo-wide configuration gate, not a changed-file lint rule.
          for (const finding of checked.diagnostics) specFindings.add(finding);
          repoDiagnostics.push(...checked.diagnostics);
        } catch {
          repoDiagnostics.push(
            createDiagnostic({
              code: "WORKSPACE_VALIDATE_ERROR",
              file: "vasco.config.ts",
              message: "Could not validate the workspace contracts.",
              fix: "Restore accessible inert workspace/project contracts and run vasco validate.",
            }),
          );
        }
      }
    }
    if (
      snapshot !== undefined &&
      (selected.has("doc") || selected.has("index") || selected.has("fmt"))
    ) {
      diagnostics.push(...snapshot.diagnostics);
      if (selected.has("doc") || selected.has("index")) {
        const links = checkDocLinks(snapshot.graph, docTextReader(root, snapshot));
        if (selected.has("doc")) collect(checkDocuments(snapshot.graph, links));
        if (selected.has("index")) collect(checkDocIndex(snapshot.graph, links));
      }
      if (selected.has("fmt"))
        collect(checkDocFormatting(snapshot.graph, docTextReader(root, snapshot)));
    }
    if (selected.has("ratchet")) {
      try {
        const skipUnbornUnconfigured =
          ratchetSnapshot === "commit" &&
          base === undefined &&
          (await headCommit(root)) === undefined &&
          !ratchetManifestPresent(root);
        if (!skipUnbornUnconfigured) {
          const checked = await checkRatchets(root, {
            snapshot: ratchetSnapshot,
            ...(base === undefined ? {} : { base }),
          });
          // Ratchet findings are repo-level and never hidden by --changed.
          repoDiagnostics.push(...checked.diagnostics);
        }
      } catch (error) {
        if (isBrokenPipe(error)) throw error;
        repoDiagnostics.push(
          createDiagnostic({
            code: "RATCHET_ERROR",
            file: "<ratchet>",
            message: "Could not evaluate repository ratchets.",
            fix: "Check vasco.ratchets.ts and the repository Git state, then run vasco ratchet check.",
          }),
        );
      }
    }
    let scoped: readonly Diagnostic[] = diagnostics;
    if (booleans.changed === true && snapshot !== undefined) {
      try {
        scoped = await scopedDiagnostics(root, snapshot, diagnostics, base);
      } catch (error) {
        // A failed baseline must never look like a successful filtered check.
        repoDiagnostics.push(gitIssue(error as Error));
      }
    }
    const findings = finalize([...scoped, ...repoDiagnostics]);
    return report(
      {
        ok: !hasDiagnosticErrors(findings),
        diagnostics: findings,
        advisories: sortDiagnostics(advisories),
      } satisfies UnifiedCheckResult,
      json,
    );
  } catch (error) {
    if (isBrokenPipe(error)) throw error;
    const findings = finalize([
      ...diagnostics,
      ...repoDiagnostics,
      createDiagnostic({
        code: "CHECK_ERROR",
        file: "<check>",
        message: "Could not complete the repository check.",
        fix: "Run the check in an intact Git worktree with accessible source files.",
      }),
    ]);
    return report(
      {
        ok: false,
        diagnostics: findings,
        advisories: sortDiagnostics(advisories),
      } satisfies UnifiedCheckResult,
      json,
    );
  }
}

export async function runCheckAnchors(invocation: CommandInvocation): Promise<number> {
  const { parsed } = invocation;
  const all = parsed.booleans.all === true;
  if (all === parsed.positionals.length > 0)
    return invalid(
      invocation,
      all ? "Use --all or positional anchors, not both." : "Provide at least one anchor.",
      "spec",
    );
  if (parsed.strings.format !== "human" && parsed.strings.format !== "json")
    return invalid(invocation, "Expected --format=human|json.", "spec");
  if (all) {
    const checked = await checkAllAnchors(resolve(invocation.root ?? process.cwd()));
    const json = parsed.strings.format === "json";
    if (!json) {
      for (const row of checked.anchors)
        process.stdout.write(
          `${row.ok ? "PASS" : "FAIL"} ${row.file}:${row.line} ${row.reqId ?? "-"} ${row.anchor}\n`,
        );
      process.stdout.write(
        `Anchors: ${checked.summary.total} total, ${checked.summary.passed} passed, ${checked.summary.failed} failed\n`,
      );
    }
    return report(checked, json);
  }
  const anchors: Anchor[] = [];
  const invalidAnchors: Diagnostic[] = [];
  for (const [i, value] of parsed.positionals.entries()) {
    const match = /^(test|story|check|manual):(.*)$/.exec(value.trim());
    const payload = match?.[2]?.trim();
    if (match?.[1] === undefined || !payload)
      invalidAnchors.push(
        createDiagnostic({
          code: "INVALID_ANCHOR",
          file: "<argv>",
          field: `argv[${i}]`,
          message: "Expected a supported, non-empty verification anchor.",
          fix: "Use test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>.",
        }),
      );
    else
      anchors.push({
        kind: match[1] as Anchor["kind"],
        value: payload,
        path: "<argv>",
        line: i + 1,
      });
  }
  const json = parsed.strings.format === "json";
  if (anchors.length === 0) {
    report({ ok: false, diagnostics: invalidAnchors }, json);
    return 2;
  }
  try {
    const root = await resolveSpecRepoRoot(resolve(invocation.root ?? process.cwd()));
    const checked = await checkAnchors(root, anchors);
    const diagnostics = uniqueDiagnostics([...invalidAnchors, ...checked.diagnostics]);
    const code = report({ ...checked, ok: !hasDiagnosticErrors(diagnostics), diagnostics }, json);
    return invalidAnchors.length > 0 ? 2 : code;
  } catch (error) {
    if (isBrokenPipe(error)) throw error;
    const code = report(
      {
        ok: false,
        diagnostics: [
          ...invalidAnchors,
          createDiagnostic({
            code: "SPEC_ERROR",
            file: "<spec>",
            message: "Could not inspect repository anchor sources.",
            fix: "Run spec check-anchors in an intact Git worktree.",
          }),
        ],
      },
      json,
    );
    return invalidAnchors.length > 0 ? 2 : code;
  }
}
