// Live deterministic check, optional anchor relocation repair, and range guard.
import { hasDiagnosticErrors, type Diagnostic } from "../dsl/diagnostics.ts";
import {
  evaluateLoaded,
  loadSpecBundle,
  uniqueDiagnostics,
  type LoadSpecOptions,
} from "./bundle.ts";
import { fileIssue, readRepoText, replaceRepoText } from "./filesystem.ts";
import type { AnchorFix, EvalBundleResult } from "./model.ts";
import { checkDiff, type CheckDiffResult } from "./write-barrier.ts";

export interface CheckSpecOptions extends LoadSpecOptions {
  readonly strict?: boolean;
  readonly fixAnchors?: boolean;
}

export interface CheckSpecResult extends EvalBundleResult {
  readonly ok: boolean;
  readonly fixedAnchors: readonly AnchorFix[];
  readonly writeBarrier?: CheckDiffResult;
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
  let loaded = await loadSpecBundle(root, options);
  let evaluated = evaluateLoaded(loaded);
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
    evaluated = evaluateLoaded(loaded);
  }
  const barrier =
    options.base === undefined ? undefined : await checkDiff(loaded.root, `${options.base}..HEAD`);
  const diagnostics = uniqueDiagnostics([
    ...evaluated.diagnostics,
    ...repairDiagnostics,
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
