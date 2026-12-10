// Live deterministic check, optional anchor relocation repair, and range guard.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  createDiagnostic,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Advisory,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { validateAnchors } from "./anchors.ts";
import {
  evaluateLoaded,
  gitIssue,
  loadAnchorSources,
  loadSpecBundle,
  uniqueDiagnostics,
  type LiveEvalBundleResult,
  type LoadSpecOptions,
  type LoadedSpecBundle,
} from "./bundle.ts";
import { fileIssue, readRepoText, replaceRepoText, repoEntry } from "./filesystem.ts";
import { readTree, resolveCommit } from "./git-data.ts";
import type { Anchor, AnchorFix } from "./model.ts";
import { SPEC_CONFIG_PATH, SPEC_ROOT } from "./paths.ts";
import { parseSpecConfig } from "./pure.ts";
import { inspectSpecRange, type CheckDiffResult } from "./write-barrier.ts";

export interface CheckSpecOptions extends LoadSpecOptions {
  readonly strict?: boolean;
  readonly fixAnchors?: boolean;
  readonly requireSpecs?: boolean;
}

export interface CheckSpecResult extends LiveEvalBundleResult {
  readonly ok: boolean;
  readonly fixedAnchors: readonly AnchorFix[];
  readonly writeBarrier?: CheckDiffResult;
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
    const range =
      options.base === undefined
        ? undefined
        : await inspectSpecRange(
            loaded.root,
            `${options.base}..${loaded.head ?? "HEAD"}`,
            parseSpecConfig(loaded.bundle.files[SPEC_CONFIG_PATH]).config,
          );
    return {
      evaluated: evaluateLoaded(loaded, range?.areaEvidence),
      barrier: range?.writeBarrier,
    };
  };
  let loaded = await loadSpecBundle(root, options);
  let { evaluated, barrier } = await evaluate(loaded);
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
    ({ evaluated, barrier } = await evaluate(loaded));
  }
  const diagnostics = uniqueDiagnostics([
    ...evaluated.diagnostics,
    ...repairDiagnostics,
    ...(await checkSpecRoot(loaded, options)),
    ...(barrier?.diagnostics ?? []),
  ]);
  return {
    ...evaluated,
    diagnostics,
    ok:
      !hasDiagnosticErrors(diagnostics) &&
      !(options.strict === true && diagnostics.some((d) => d.severity === "warning")),
    fixedAnchors,
    ...(barrier !== undefined ? { writeBarrier: barrier } : {}),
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
