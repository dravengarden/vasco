// Range-native specification diff, contract digest, and bidirectional
// co-mutation review flags. Pure core plus live Git range adapter.
import { createHash } from "node:crypto";
import { hasDiagnosticErrors, type Diagnostic } from "../dsl/diagnostics.ts";
import { anchorFileHint } from "./anchors.ts";
import { gitIssue, resolveSpecRepoRoot, uniqueDiagnostics } from "./bundle.ts";
import { fileIssue, readSpecFiles } from "./filesystem.ts";
import {
  changedRangePaths,
  headCommit,
  mergeBaseCommit,
  readTree,
  readTreeText,
  resolveCommit,
  worktreePaths,
} from "./git-data.ts";
import type { Anchor, LivingSpec, Requirement } from "./model.ts";
import { isLivingSpecPath, SPEC_CONFIG_PATH } from "./paths.ts";
import { indexBundle, parseHeadSpecs, parseSpecConfig } from "./pure.ts";
import { normativeRequirementText } from "./validation.ts";

export type SpecDiffOperation = "ADDED" | "MODIFIED" | "REMOVED";

export type SpecDiffReviewFlagCode =
  | "CONTRACT_CHANGED_WITHOUT_TEST_CHANGE"
  | "ANCHORED_TEST_CHANGED_WITHOUT_CONTRACT_CHANGE"
  | "ANCHOR_DOWNGRADED_TO_MANUAL"
  | "CONTRACT_REMOVED";

export interface SpecDiffAnchorChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly downgraded: boolean;
}

export interface SpecDiffRequirement {
  readonly operation: SpecDiffOperation;
  readonly reqId: string;
  readonly path: string;
  readonly previousPath?: string;
  readonly title: string;
  readonly previousTitle?: string;
  readonly normativeChanged: boolean;
  readonly moved: boolean;
  readonly anchors: SpecDiffAnchorChange;
}

export interface SpecDiffReviewFlag {
  readonly code: SpecDiffReviewFlagCode;
  readonly path: string;
  readonly reqId?: string;
  readonly reqIds?: readonly string[];
  readonly files?: readonly string[];
  readonly message: string;
}

export interface SpecDiffSummary {
  readonly added: number;
  readonly modified: number;
  readonly removed: number;
  readonly anchorOnly: number;
  readonly moved: number;
  readonly reviewFlags: number;
}

export interface SpecDiffInput {
  readonly base: string;
  readonly mergeBase: string;
  readonly head: string | null;
  readonly baseSpecs: readonly LivingSpec[];
  readonly currentSpecs: readonly LivingSpec[];
  readonly touchedFiles: readonly string[];
  readonly diagnostics?: readonly Diagnostic[];
}

export interface SpecDiffResult {
  readonly ok: boolean;
  readonly base: string;
  readonly mergeBase: string;
  readonly head: string | null;
  readonly contractDigest: string;
  readonly changes: readonly SpecDiffRequirement[];
  readonly reviewFlags: readonly SpecDiffReviewFlag[];
  readonly changedSpecPaths: readonly string[];
  readonly touchedFiles: readonly string[];
  readonly summary: SpecDiffSummary;
  readonly diagnostics: readonly Diagnostic[];
}

export interface SpecDiffOptions {
  readonly base: string;
}

function formatAnchor(anchor: Anchor): string {
  return `${anchor.kind}:${anchor.value}`;
}

function isExecutableAnchor(anchor: Anchor): boolean {
  return anchor.kind !== "manual";
}

function diffAnchors(
  baseAnchors: readonly Anchor[],
  currentAnchors: readonly Anchor[],
): SpecDiffAnchorChange {
  const baseFormatted = new Set(baseAnchors.map(formatAnchor));
  const currentFormatted = new Set(currentAnchors.map(formatAnchor));
  const added = [...currentFormatted].filter((item) => !baseFormatted.has(item)).toSorted();
  const removed = [...baseFormatted].filter((item) => !currentFormatted.has(item)).toSorted();
  const hadExecutable = baseAnchors.some(isExecutableAnchor);
  const hasExecutable = currentAnchors.some(isExecutableAnchor);
  const removedExecutable = baseAnchors.some(
    (anchor) => isExecutableAnchor(anchor) && !currentFormatted.has(formatAnchor(anchor)),
  );
  const addedManual = currentAnchors.some(
    (anchor) => anchor.kind === "manual" && !baseFormatted.has(formatAnchor(anchor)),
  );
  const downgraded = hadExecutable && (!hasExecutable || (removedExecutable && addedManual));
  return { added, removed, downgraded };
}

function anchoredTestFiles(anchors: readonly Anchor[]): string[] {
  const files = new Set<string>();
  for (const anchor of anchors) {
    if (anchor.kind !== "test") continue;
    const hint = anchorFileHint(anchor.value);
    if (hint !== undefined) files.add(hint.path);
  }
  return [...files].toSorted();
}

function collectById(specs: readonly LivingSpec[]): Map<string, Requirement> {
  const map = new Map<string, Requirement>();
  for (const spec of specs) {
    for (const req of spec.requirements) {
      if (!map.has(req.id)) map.set(req.id, req);
    }
  }
  return map;
}

function computeContractDigest(
  entries: readonly {
    readonly operation: SpecDiffOperation;
    readonly reqId: string;
    readonly path: string;
    readonly text: string;
  }[],
): string {
  const payload = JSON.stringify(
    [...entries].toSorted((a, b) => (a.reqId < b.reqId ? -1 : a.reqId > b.reqId ? 1 : 0)),
  );
  const hash = createHash("sha256").update("vasco-spec-diff-v1\0").update(payload).digest("hex");
  return `sha256:${hash}`;
}

/** Pure deterministic spec diff and co-mutation analysis over pre-parsed Living Specs. */
export function diffSpecs(input: SpecDiffInput): SpecDiffResult {
  const baseById = collectById(input.baseSpecs);
  const currentById = collectById(input.currentSpecs);
  const currentPaths = new Set(input.currentSpecs.map((spec) => spec.path));
  const allIds = [...new Set([...baseById.keys(), ...currentById.keys()])].toSorted();
  const touchedFiles = [...new Set(input.touchedFiles)].toSorted();
  const touchedSet = new Set(touchedFiles);

  const changes: SpecDiffRequirement[] = [];
  const digestEntries: {
    readonly operation: SpecDiffOperation;
    readonly reqId: string;
    readonly path: string;
    readonly text: string;
  }[] = [];
  const changedSpecPaths = new Set<string>();
  const normativelyChangedIds = new Set<string>();
  const reviewFlags: SpecDiffReviewFlag[] = [];

  for (const reqId of allIds) {
    const prior = baseById.get(reqId);
    const current = currentById.get(reqId);

    if (prior === undefined && current !== undefined) {
      const anchors = diffAnchors([], current.anchors);
      changes.push({
        operation: "ADDED",
        reqId,
        path: current.path,
        title: current.title,
        normativeChanged: true,
        moved: false,
        anchors,
      });
      digestEntries.push({
        operation: "ADDED",
        reqId,
        path: current.path,
        text: normativeRequirementText(current),
      });
      changedSpecPaths.add(current.path);
      normativelyChangedIds.add(reqId);

      const testFiles = anchoredTestFiles(current.anchors);
      if (testFiles.length > 0 && !testFiles.some((file) => touchedSet.has(file))) {
        reviewFlags.push({
          code: "CONTRACT_CHANGED_WITHOUT_TEST_CHANGE",
          reqId,
          path: current.path,
          files: testFiles,
          message: `Added ${reqId} references test file(s) not modified in this range: ${testFiles.join(", ")}.`,
        });
      }
      continue;
    }

    if (prior !== undefined && current === undefined) {
      const anchors = diffAnchors(prior.anchors, []);
      changes.push({
        operation: "REMOVED",
        reqId,
        path: prior.path,
        title: prior.title,
        normativeChanged: true,
        moved: false,
        anchors,
      });
      digestEntries.push({
        operation: "REMOVED",
        reqId,
        path: prior.path,
        text: "",
      });
      if (currentPaths.has(prior.path)) changedSpecPaths.add(prior.path);
      normativelyChangedIds.add(reqId);
      reviewFlags.push({
        code: "CONTRACT_REMOVED",
        reqId,
        path: prior.path,
        message: `Requirement ${reqId} ("${prior.title}") was removed from ${prior.path}.`,
      });
      continue;
    }

    if (prior !== undefined && current !== undefined) {
      const moved = prior.path !== current.path;
      const priorText = normativeRequirementText(prior);
      const currentText = normativeRequirementText(current);
      const normativeChanged = priorText !== currentText;
      const anchors = diffAnchors(prior.anchors, current.anchors);
      const anchorsChanged = anchors.added.length > 0 || anchors.removed.length > 0;
      if (!moved && !normativeChanged && !anchorsChanged) continue;

      changes.push({
        operation: "MODIFIED",
        reqId,
        path: current.path,
        ...(moved ? { previousPath: prior.path } : {}),
        title: current.title,
        ...(prior.title !== current.title ? { previousTitle: prior.title } : {}),
        normativeChanged,
        moved,
        anchors,
      });

      if (normativeChanged) {
        digestEntries.push({
          operation: "MODIFIED",
          reqId,
          path: current.path,
          text: currentText,
        });
        changedSpecPaths.add(current.path);
        normativelyChangedIds.add(reqId);

        const testFiles = anchoredTestFiles(current.anchors);
        if (testFiles.length > 0 && !testFiles.some((file) => touchedSet.has(file))) {
          reviewFlags.push({
            code: "CONTRACT_CHANGED_WITHOUT_TEST_CHANGE",
            reqId,
            path: current.path,
            files: testFiles,
            message: `Modified ${reqId} references test file(s) not modified in this range: ${testFiles.join(", ")}.`,
          });
        }
      }

      if (anchors.downgraded) {
        reviewFlags.push({
          code: "ANCHOR_DOWNGRADED_TO_MANUAL",
          reqId,
          path: current.path,
          message: `Verification anchors for ${reqId} downgraded executable coverage toward manual or empty verification.`,
        });
      }
    }
  }

  // Bidirectional co-mutation flag: anchored test files modified while none
  // of the requirements anchored to them changed normatively.
  const testFileToReqs = new Map<string, Set<string>>();
  for (const spec of input.currentSpecs) {
    for (const req of spec.requirements) {
      for (const file of anchoredTestFiles(req.anchors)) {
        const set = testFileToReqs.get(file);
        if (set === undefined) testFileToReqs.set(file, new Set([req.id]));
        else set.add(req.id);
      }
    }
  }
  for (const [testFile, reqIds] of [...testFileToReqs.entries()].toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (!touchedSet.has(testFile)) continue;
    const sortedReqs = [...reqIds].toSorted();
    if (!sortedReqs.some((id) => normativelyChangedIds.has(id))) {
      reviewFlags.push({
        code: "ANCHORED_TEST_CHANGED_WITHOUT_CONTRACT_CHANGE",
        path: testFile,
        reqIds: sortedReqs,
        message: `Anchored test file ${testFile} changed while linked requirement(s) stayed unchanged: ${sortedReqs.join(", ")}.`,
      });
    }
  }

  reviewFlags.sort((a, b) =>
    a.code !== b.code
      ? a.code < b.code
        ? -1
        : 1
      : a.path !== b.path
        ? a.path < b.path
          ? -1
          : 1
        : (a.reqId ?? "") < (b.reqId ?? "")
          ? -1
          : (a.reqId ?? "") > (b.reqId ?? "")
            ? 1
            : 0,
  );

  const added = changes.filter((c) => c.operation === "ADDED").length;
  const removed = changes.filter((c) => c.operation === "REMOVED").length;
  const modified = changes.filter((c) => c.operation === "MODIFIED" && c.normativeChanged).length;
  const moved = changes.filter(
    (c) => c.operation === "MODIFIED" && !c.normativeChanged && c.moved,
  ).length;
  const anchorOnly = changes.filter(
    (c) => c.operation === "MODIFIED" && !c.normativeChanged && !c.moved,
  ).length;
  const diagnostics = uniqueDiagnostics(input.diagnostics ?? []);

  return {
    ok: !hasDiagnosticErrors(diagnostics),
    base: input.base,
    mergeBase: input.mergeBase,
    head: input.head,
    contractDigest: computeContractDigest(digestEntries),
    changes,
    reviewFlags,
    changedSpecPaths: [...changedSpecPaths].toSorted(),
    touchedFiles,
    summary: {
      added,
      modified,
      removed,
      anchorOnly,
      moved,
      reviewFlags: reviewFlags.length,
    },
    diagnostics,
  };
}

/** Live range-native spec diff from merge-base(base, HEAD) to the working tree. */
export async function specDiff(root: string, options: SpecDiffOptions): Promise<SpecDiffResult> {
  const diagnostics: Diagnostic[] = [];
  let baseCommit = options.base;
  let mergeBase = options.base;
  let head: string | null = null;
  let baseSpecs: readonly LivingSpec[] = [];
  let currentSpecs: readonly LivingSpec[] = [];
  let touchedFiles: readonly string[] = [];

  try {
    const realRoot = await resolveSpecRepoRoot(root);
    baseCommit = await resolveCommit(realRoot, options.base);
    const resolvedHead = await headCommit(realRoot);
    head = resolvedHead ?? null;
    mergeBase =
      resolvedHead !== undefined
        ? await mergeBaseCommit(realRoot, baseCommit, resolvedHead)
        : baseCommit;

    const source = readSpecFiles(realRoot);
    diagnostics.push(...source.diagnostics);
    const parsedCurrent = indexBundle(source.files);
    diagnostics.push(...parsedCurrent.diagnostics);
    currentSpecs = parsedCurrent.index.livingSpecs;

    const baseTree = await readTree(realRoot, mergeBase);
    const baseFiles: Record<string, string> = Object.create(null) as Record<string, string>;
    const baseConfigEntry = baseTree.get(SPEC_CONFIG_PATH);
    if (baseConfigEntry !== undefined) {
      try {
        baseFiles[SPEC_CONFIG_PATH] = await readTreeText(realRoot, baseConfigEntry);
      } catch (error) {
        diagnostics.push(fileIssue("BASE:" + SPEC_CONFIG_PATH, error as Error));
      }
    }
    const baseConfig = parseSpecConfig(baseFiles[SPEC_CONFIG_PATH]).config;
    for (const [path, entry] of baseTree) {
      if (!isLivingSpecPath(path, source.config) && !isLivingSpecPath(path, baseConfig)) continue;
      try {
        baseFiles[path] = await readTreeText(realRoot, entry);
      } catch (error) {
        diagnostics.push(fileIssue("BASE:" + path, error as Error));
      }
    }
    const parsedBase = parseHeadSpecs(baseFiles, baseConfig);
    diagnostics.push(...parsedBase.diagnostics);
    baseSpecs = parsedBase.specs;

    const rangeChanged =
      resolvedHead !== undefined ? await changedRangePaths(realRoot, mergeBase, resolvedHead) : [];
    const dirty = await worktreePaths(realRoot);
    touchedFiles = [...new Set([...rangeChanged, ...dirty])].toSorted();
  } catch (error) {
    diagnostics.push(gitIssue(error as Error));
  }

  return diffSpecs({
    base: baseCommit,
    mergeBase,
    head,
    baseSpecs,
    currentSpecs,
    touchedFiles,
    diagnostics,
  });
}

export const SPEC_DIFF_MARKDOWN_MARKER = "<!-- vasco:spec-diff -->";

function escapeMarkdownCell(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .trim();
}

function shortRef(ref: string | null): string {
  if (!ref) return "(unborn)";
  return /^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 12) : ref;
}

/** Deterministic PR/MR-ready Markdown summary for `vasco spec diff --format=markdown`. */
export function formatSpecDiffMarkdown(result: SpecDiffResult): string {
  const lines: string[] = [
    SPEC_DIFF_MARKDOWN_MARKER,
    "## Vasco Spec Diff",
    "",
    `- **Status:** ${result.ok ? "ok" : "error"}`,
    `- **Range:** \`${shortRef(result.mergeBase)}..${shortRef(result.head)}\` (base: \`${shortRef(result.base)}\`)`,
    `- **Contract digest:** \`${result.contractDigest}\``,
    `- **Summary:** +${result.summary.added} added, ~${result.summary.modified} modified, -${result.summary.removed} removed, ${result.summary.anchorOnly} anchor-only, ${result.summary.moved} moved, **${result.summary.reviewFlags} review flag${result.summary.reviewFlags === 1 ? "" : "s"}**`,
  ];

  if (result.reviewFlags.length > 0) {
    lines.push(
      "",
      "### Review Flags",
      "",
      "| Code | Target | Message |",
      "|---|---|---|",
      ...result.reviewFlags.map((flag) => {
        const target = flag.reqId ? `\`${flag.reqId}\` (\`${flag.path}\`)` : `\`${flag.path}\``;
        return `| \`${flag.code}\` | ${escapeMarkdownCell(target)} | ${escapeMarkdownCell(flag.message)} |`;
      }),
    );
  }

  if (result.changes.length > 0) {
    lines.push(
      "",
      "### Requirement Changes",
      "",
      "| Operation | Req ID | Path | Kind | Anchors | Title |",
      "|---|---|---|---|---|---|",
      ...result.changes.map((entry) => {
        const pathLabel = entry.previousPath
          ? `\`${entry.previousPath}\` -> \`${entry.path}\``
          : `\`${entry.path}\``;
        const kind = entry.normativeChanged ? "normative" : entry.moved ? "moved" : "anchor-only";
        const anchors = `+${entry.anchors.added.length}/-${entry.anchors.removed.length}${entry.anchors.downgraded ? " (downgraded)" : ""}`;
        return `| \`${entry.operation}\` | \`${entry.reqId}\` | ${escapeMarkdownCell(pathLabel)} | ${kind} | \`${anchors}\` | ${escapeMarkdownCell(entry.title)} |`;
      }),
    );
  } else if (result.reviewFlags.length === 0 && result.diagnostics.length === 0) {
    lines.push("", "No Living Spec requirement changes or co-mutation review flags in this range.");
  }

  if (result.diagnostics.length > 0) {
    lines.push(
      "",
      "### Diagnostics",
      "",
      "| Severity | Code | File | Message |",
      "|---|---|---|---|",
      ...result.diagnostics.map(
        (diag) =>
          `| ${diag.severity ?? "error"} | \`${diag.code}\` | \`${escapeMarkdownCell(diag.file)}\` | ${escapeMarkdownCell(diag.message)} |`,
      ),
    );
  }

  return `${lines.join("\n")}\n`;
}
