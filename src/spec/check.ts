// Live deterministic check, optional anchor relocation repair, and range guard.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  createDiagnostic,
  diagnosticFile,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Advisory,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { markdownLines, parseSpecMarkdown } from "./markdown.ts";
import { validateAnchors } from "./anchors.ts";
import {
  evaluateLoaded,
  gitIssue,
  loadAnchorSources,
  loadSpecBundle,
  resolveSpecRepoRoot,
  uniqueDiagnostics,
  type LiveEvalBundleResult,
  type LoadSpecOptions,
  type LoadedSpecBundle,
} from "./bundle.ts";
import {
  fileIssue,
  readRepoText,
  replaceRepoText,
  repoEntry,
  readSpecFiles,
} from "./filesystem.ts";
import { readTree, resolveCommit } from "./git-data.ts";
import type { Anchor, AnchorFix, RangeAreaEvidence } from "./model.ts";
import { isLivingSpecPath, changeDirectoryId, SPEC_ROOT } from "./paths.ts";
import { indexBundle } from "./pure.ts";
import { specDiff, type SpecDiffResult } from "./diff.ts";
import { collectRangeClosedChanges } from "./write-barrier.ts";

export interface CheckSpecOptions extends LoadSpecOptions {
  readonly strict?: boolean;
  readonly allowWarnings?: readonly string[];
  readonly fixAnchors?: boolean;
  readonly requireSpecs?: boolean;
}

export interface CheckSpecResult extends LiveEvalBundleResult {
  readonly ok: boolean;
  readonly fixedAnchors: readonly AnchorFix[];
  readonly rangeDiff?: SpecDiffResult;
}

/** Include all files, not just recognized Living Specs or Git-listed files.
 * Empty descendant directories do not constitute an existing spec tree. */
function containsFiles(dir: string): boolean {
  return readdirSync(dir, { withFileTypes: true }).some(
    (entry) => !entry.isDirectory() || containsFiles(join(dir, entry.name)),
  );
}

/** Root removal is a live-check policy, not part of the pure spec index. */
async function checkSpecRoot(
  loaded: LoadedSpecBundle,
  options: CheckSpecOptions,
): Promise<readonly Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  try {
    const entry = repoEntry(loaded.root, SPEC_ROOT);
    if (entry === undefined && options.requireSpecs === true)
      diagnostics.push(
        createDiagnostic({
          code: "SPEC_ROOT_MISSING",
          file: SPEC_ROOT,
          message: "This check requires a specs/ directory.",
          fix: "Restore the spec root or initialize it with vasco spec init.",
        }),
      );
    if (entry?.isDirectory() && containsFiles(join(loaded.root, SPEC_ROOT))) return diagnostics;
  } catch (error) {
    return [...diagnostics, fileIssue(SPEC_ROOT, error as Error)];
  }
  try {
    const baseline =
      options.base === undefined
        ? loaded.headTree
        : await readTree(loaded.root, await resolveCommit(loaded.root, options.base), [SPEC_ROOT]);
    if ([...baseline.keys()].some((path) => path.startsWith(SPEC_ROOT + "/")))
      diagnostics.push(
        createDiagnostic({
          code: "SPEC_ROOT_REMOVED",
          file: SPEC_ROOT,
          message: "The Git baseline contains specs/ files, but the working tree contains none.",
          fix: "Restore the tracked spec files; do not remove the entire spec root.",
        }),
      );
  } catch (error) {
    diagnostics.push(gitIssue(error as Error));
  }
  return diagnostics;
}

function fixedText(text: string, fixes: readonly AnchorFix[]): string {
  // Retain exact line endings and BOM; only replace the previously parsed hint.
  const lines = text.split(/(\r\n|\r|\n)/);
  for (const fix of fixes) {
    const index = (fix.line - 1) * 2;
    const line = lines[index];
    if (
      line === undefined ||
      !line.includes(fix.from) ||
      line.indexOf(fix.from) !== line.lastIndexOf(fix.from)
    ) {
      throw new Error(`Anchor source changed at line ${fix.line}.`);
    }
    lines[index] = line.replace(fix.from, () => fix.to);
  }
  return lines.join("");
}

export async function checkSpecs(
  root: string,
  options: CheckSpecOptions = {},
): Promise<CheckSpecResult> {
  const evaluate = async (loaded: LoadedSpecBundle) => {
    let rangeEvidence: RangeAreaEvidence | undefined;
    let rangeDiff: SpecDiffResult | undefined;
    if (options.base !== undefined) {
      rangeDiff = await specDiff(loaded.root, { base: options.base });
      const closedChanges =
        loaded.head !== undefined
          ? await collectRangeClosedChanges(loaded.root, options.base, loaded.head)
          : [];
      rangeEvidence = {
        closedChanges,
        syncedSpecPaths: [],
        changedSpecPaths: rangeDiff.changedSpecPaths,
      };
    }
    return {
      evaluated: evaluateLoaded(loaded, rangeEvidence),
      rangeDiff,
    };
  };
  let loaded = await loadSpecBundle(root, options);
  let { evaluated, rangeDiff } = await evaluate(loaded);
  const fixedAnchors: AnchorFix[] = [];
  const repairDiagnostics: Diagnostic[] = [];
  if (options.fixAnchors === true && evaluated.anchorFixes.length > 0) {
    const byPath = new Map<string, AnchorFix[]>();
    for (const fix of evaluated.anchorFixes) {
      const group = byPath.get(fix.path);
      if (group === undefined) byPath.set(fix.path, [fix]);
      else group.push(fix);
    }
    for (const [path, fixes] of byPath) {
      try {
        const before = loaded.bundle.files[path];
        if (before === undefined || readRepoText(loaded.root, path) !== before)
          throw new Error("Anchor source changed since check.");
        replaceRepoText(loaded.root, path, before, fixedText(before, fixes));
        fixedAnchors.push(...fixes);
      } catch (error) {
        repairDiagnostics.push(fileIssue(path, error as Error));
      }
    }
    loaded = await loadSpecBundle(root, options);
    ({ evaluated, rangeDiff } = await evaluate(loaded));
  }
  const diagnostics = uniqueDiagnostics([
    ...evaluated.diagnostics,
    ...repairDiagnostics,
    ...(await checkSpecRoot(loaded, options)),
    ...(rangeDiff?.diagnostics ?? []),
  ]);
  return {
    ...evaluated,
    diagnostics,
    ok:
      !hasDiagnosticErrors(diagnostics) &&
      !(
        options.strict === true &&
        diagnostics.some(
          (d) => d.severity === "warning" && !options.allowWarnings?.includes(d.code),
        )
      ),
    fixedAnchors,
    ...(rangeDiff !== undefined ? { rangeDiff } : {}),
  };
}

export interface CheckAnchorsResult {
  readonly ok: boolean;
  readonly diagnostics: readonly Diagnostic[];
  readonly anchorFixes: readonly AnchorFix[];
  readonly advisories?: readonly Advisory[];
}

/** Preflight proposed anchors independently of existing spec metadata.
 * No modules/check recipes are executed and no fixes are applied. */
export async function checkAnchors(
  root: string,
  anchors: readonly Anchor[],
): Promise<CheckAnchorsResult> {
  const files = Object.create(null) as Record<string, string>;
  const advisories: Advisory[] = [];
  try {
    await loadAnchorSources(root, files, anchors, advisories);
    const { diagnostics, fixes } = validateAnchors(anchors, files);
    return {
      ok: !hasDiagnosticErrors(diagnostics),
      diagnostics: sortDiagnostics(diagnostics),
      anchorFixes: fixes,
      ...(advisories.length > 0 ? { advisories: sortDiagnostics(advisories) } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      diagnostics: [gitIssue(error as Error)],
      anchorFixes: [],
      ...(advisories.length > 0 ? { advisories: sortDiagnostics(advisories) } : {}),
    };
  }
}

export const SPEC_CHECK_WARNING_CODES = [
  "CROSS_REPO_REF_UNAVAILABLE_LOCALLY",
  "CROSS_REPO_REF_UNCHECKED",
  "SPEC_L1_BLOAT",
  "OVERLAPPING_CHANGES",
  "SPEC_AREA_REQUIRES_CHANGE",
  "MISSING_AREA_SPEC",
  "STALE_CHANGE",
  "RELOCATED_TEST_ANCHOR",
] as const;

interface AnchorRow {
  readonly anchor: string;
  readonly file: string;
  readonly line: number;
  readonly reqId: string | null;
  readonly ok: boolean;
}

export async function checkAllAnchors(cwd: string): Promise<
  CheckAnchorsResult & {
    readonly anchors: readonly AnchorRow[];
    readonly summary: { total: number; passed: number; failed: number };
  }
> {
  const diagnostics: Diagnostic[] = [];
  const advisories: Advisory[] = [];
  const anchors: Anchor[] = [];
  const rows: AnchorRow[] = [];
  let anchorFixes: readonly AnchorFix[] = [];
  let resolved = false;
  try {
    const root = await resolveSpecRepoRoot(cwd);
    const source = readSpecFiles(root, { requireReadable: true });
    diagnostics.push(...source.diagnostics, ...indexBundle(source.files).diagnostics);
    for (const [file, text] of Object.entries(source.files).toSorted(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const mode = isLivingSpecPath(file, source.config)
        ? "living"
        : file.endsWith("/spec.md") && changeDirectoryId(file.slice(0, -8)) !== undefined
          ? "change"
          : undefined;
      if (mode === undefined) continue;
      const parsed = parseSpecMarkdown(file, text, mode);
      diagnostics.push(...parsed.diagnostics);
      const blocks = [...parsed.requirements, ...parsed.deltas];
      const reqId = (line: number) =>
        blocks.find((block) => block.line <= line && block.endLine >= line)?.id ?? null;
      for (const anchor of parsed.anchors) {
        anchors.push(anchor);
        rows.push({
          anchor: `${anchor.kind}:${anchor.value}`,
          file,
          line: anchor.line,
          reqId: reqId(anchor.line),
          ok: true,
        });
      }
      for (const finding of parsed.diagnostics) {
        if (finding.code !== "INVALID_ANCHOR") continue;
        const line = Number(finding.field?.slice(5));
        const raw = markdownLines(text)[line - 1] ?? "";
        rows.push({
          anchor: raw.slice(raw.indexOf("Verified-by:") + 12).trim(),
          file,
          line,
          reqId: reqId(line),
          ok: false,
        });
      }
    }
    const evidence = Object.create(null) as Record<string, string>;
    await loadAnchorSources(root, evidence, anchors, advisories);
    const validated = validateAnchors(anchors, evidence);
    diagnostics.push(...validated.diagnostics);
    anchorFixes = validated.fixes;
    resolved = true;
  } catch (error) {
    diagnostics.push(gitIssue(error as Error));
  }
  const failures = new Set(diagnostics.map((d) => JSON.stringify([d.file, d.field])));
  const result = rows
    .map((row) => ({
      ...row,
      ok:
        resolved &&
        row.ok &&
        !failures.has(JSON.stringify([diagnosticFile(row.file), `line ${row.line}`])),
    }))
    .toSorted((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const passed = result.filter((row) => row.ok).length;
  return {
    ok: !hasDiagnosticErrors(diagnostics) && passed === result.length,
    diagnostics: uniqueDiagnostics(diagnostics),
    anchorFixes,
    ...(advisories.length ? { advisories: sortDiagnostics(advisories) } : {}),
    anchors: result,
    summary: { total: result.length, passed, failed: result.length - passed },
  };
}
