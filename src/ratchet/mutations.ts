// Explicit working-tree ratchet mutations: tighten improved bounds and append
// explicit human-approved transition records atomically.

import { gitReadOut } from "../core/git.ts";
import { createDiagnostic, hasDiagnosticErrors, type Diagnostic } from "../dsl/diagnostics.ts";
import {
  RATCHET_DIGEST_PATTERN,
  RATCHET_MANIFEST_PATH,
  type RatchetBaselineFile,
  type RatchetTransitionRecord,
} from "../dsl/ratchet-contracts.ts";
import { readRepoText, replaceRepoText } from "../spec/filesystem.ts";
import {
  checkRatchets,
  isStrictlyImproved,
  loadRatchetStateFromSnapshot,
  parseRatchetBaselineSource,
  type PendingRatchetTransition,
} from "./evaluate.ts";
import { evaluateRatchetMetrics } from "./metrics.ts";
import {
  loadRatchetSnapshot,
  RatchetSnapshotError,
  SnapshotBlobReader,
  type RatchetSnapshotKind,
} from "./snapshot.ts";

export class RatchetOperationError extends Error {
  readonly diagnostics: readonly Diagnostic[];

  constructor(diagnostics: readonly Diagnostic[]) {
    super(diagnostics.map((d) => `[${d.code}] ${d.message}`).join("\n"));
    this.name = "RatchetOperationError";
    this.diagnostics = diagnostics;
  }
}

function fail(code: string, file: string, message: string, fix: string, field?: string): never {
  throw new RatchetOperationError([
    createDiagnostic({ code, file, ...(field === undefined ? {} : { field }), message, fix }),
  ]);
}

/** Deterministic baseline JSON serializer with sorted `baselines` keys and preserved `transitions`. */
export function renderRatchetBaseline(baseline: RatchetBaselineFile): string {
  const sortedBaselines: Record<string, number> = {};
  for (const key of Object.keys(baseline.baselines).toSorted((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const val = baseline.baselines[key];
    if (val !== undefined) {
      sortedBaselines[key] = Object.is(val, -0) ? 0 : val;
    }
  }
  const output: {
    version: 1;
    baselines: Record<string, number>;
    transitions?: readonly RatchetTransitionRecord[];
  } = {
    version: 1,
    baselines: sortedBaselines,
    ...(baseline.transitions !== undefined ? { transitions: baseline.transitions } : {}),
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}

export interface TightenedBound {
  readonly id: string;
  readonly oldBound: number;
  readonly newBound: number;
  readonly measured: number;
}

export interface TightenRatchetsOptions {
  readonly snapshot?: RatchetSnapshotKind;
  readonly ratchets?: readonly string[];
  readonly dryRun?: boolean;
}

export interface TightenRatchetsResult {
  readonly ok: boolean;
  readonly snapshot: RatchetSnapshotKind;
  readonly tree: string;
  readonly baselinePath: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly tightened: readonly TightenedBound[];
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Tighten strictly improved bounds in the working-tree baseline file using atomic writes.
 * Preserves existing `transitions`, never relaxes a bound, and honors `--dry-run` with zero writes.
 */
export async function tightenRatchets(
  root: string,
  options: TightenRatchetsOptions = {},
): Promise<TightenRatchetsResult> {
  const snapshotKind: RatchetSnapshotKind = options.snapshot ?? "commit";
  let snapshot;
  try {
    snapshot = await loadRatchetSnapshot(root, snapshotKind);
  } catch (error) {
    if (error instanceof RatchetSnapshotError) {
      throw new RatchetOperationError([error.diagnostic]);
    }
    throw error;
  }

  const reader = new SnapshotBlobReader(root, snapshot);
  const state = await loadRatchetStateFromSnapshot(reader);
  if (!state.present) {
    fail(
      "RATCHET_NOT_CONFIGURED",
      RATCHET_MANIFEST_PATH,
      `No ${RATCHET_MANIFEST_PATH} found in the ${snapshotKind} snapshot.`,
      `Create and track ${RATCHET_MANIFEST_PATH} before running \`vasco ratchet tighten\`.`,
    );
  }
  if (hasDiagnosticErrors(state.diagnostics) || state.config === undefined) {
    throw new RatchetOperationError(state.diagnostics);
  }
  const config = state.config;
  const baselinePath = config.baseline;

  const requested = options.ratchets ?? [];
  const declaredIds = new Set(Object.keys(config.ratchets));
  for (const id of requested) {
    if (!declaredIds.has(id)) {
      fail(
        "UNKNOWN_RATCHET_ID",
        RATCHET_MANIFEST_PATH,
        `Unknown ratchet ID ${JSON.stringify(id)}.`,
        `Choose one of: ${[...declaredIds].toSorted().join(", ")}.`,
        `ratchets.${id}`,
      );
    }
  }
  const selectedIds = requested.length > 0 ? new Set(requested) : undefined;

  let workingBaselineText: string | undefined;
  try {
    workingBaselineText = readRepoText(root, baselinePath);
  } catch (error) {
    fail(
      "INVALID_RATCHET_BASELINE",
      baselinePath,
      error instanceof Error ? error.message : String(error),
      `Ensure ${baselinePath} is a regular UTF-8 JSON file in the working tree.`,
    );
  }
  if (workingBaselineText === undefined) {
    fail(
      "RATCHET_BASELINE_MISSING_FILE",
      baselinePath,
      `Working-tree baseline file ${baselinePath} does not exist.`,
      `Restore ${baselinePath} before tightening bounds.`,
    );
  }

  const parsedWorking = parseRatchetBaselineSource(workingBaselineText, baselinePath, config);
  if (parsedWorking.baseline === undefined || hasDiagnosticErrors(parsedWorking.diagnostics)) {
    throw new RatchetOperationError(parsedWorking.diagnostics);
  }
  const workingBaseline = parsedWorking.baseline;

  const evaluated = await evaluateRatchetMetrics(root, snapshot, reader, config, selectedIds);
  if (hasDiagnosticErrors(evaluated.diagnostics)) {
    throw new RatchetOperationError(evaluated.diagnostics);
  }

  const tightened: TightenedBound[] = [];
  const nextBaselines: Record<string, number> = { ...workingBaseline.baselines };
  const targetIds = Object.keys(config.ratchets)
    .filter((id) => selectedIds === undefined || selectedIds.has(id))
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const id of targetIds) {
    const def = config.ratchets[id];
    const currentBound = workingBaseline.baselines[id];
    const measured = evaluated.values.get(id);
    if (def === undefined || currentBound === undefined || measured === undefined) continue;
    // Never relax a bound; tighten only when strictly improved.
    if (isStrictlyImproved(def.direction, measured, currentBound)) {
      nextBaselines[id] = measured;
      tightened.push({
        id,
        oldBound: currentBound,
        newBound: measured,
        measured,
      });
    }
  }

  const dryRun = options.dryRun === true;
  const changed = tightened.length > 0;
  if (changed && !dryRun) {
    const rendered = renderRatchetBaseline({
      version: 1,
      baselines: nextBaselines,
      ...(workingBaseline.transitions === undefined
        ? {}
        : { transitions: workingBaseline.transitions }),
    });
    replaceRepoText(root, baselinePath, workingBaselineText, rendered);
  }

  return {
    ok: true,
    snapshot: snapshotKind,
    tree: snapshot.treeOid,
    baselinePath,
    dryRun,
    changed,
    tightened,
    diagnostics: [],
  };
}

function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code === 127 || code < 32) return true;
  }
  return false;
}

async function resolveApproverIdentity(root: string, by?: string): Promise<string> {
  if (by !== undefined) {
    if (by.trim().length === 0 || hasControlChar(by)) {
      fail(
        "INVALID_RATCHET_ARGUMENT",
        "<argv>",
        "Approver identity `--by` must be a non-empty single-line string.",
        'Pass `--by="Name <email>"` or configure Git user.name and user.email.',
        "--by",
      );
    }
    return by;
  }
  const [name, email] = await Promise.all([
    gitReadOut(root, ["config", "--get", "user.name"]),
    gitReadOut(root, ["config", "--get", "user.email"]),
  ]);
  if (!name || !email) {
    fail(
      "MISSING_APPROVER_IDENTITY",
      "<git>",
      "Configure a Git user identity or supply `--by=<identity>`.",
      'Set `git config user.name` and `git config user.email`, or pass `--by="Name <email>"`.',
    );
  }
  return `${name} <${email}>`;
}

export interface ApproveRatchetOptions {
  /** Required explicitly reviewed transition digest; never self-computed or auto-supplied. */
  readonly digest: string;
  readonly reason: string;
  readonly by?: string;
  readonly base?: string;
  readonly snapshot?: RatchetSnapshotKind;
  readonly now?: string;
}

export interface ApproveRatchetResult {
  readonly ok: boolean;
  readonly snapshot: RatchetSnapshotKind;
  readonly tree: string;
  readonly base: string | null;
  readonly baselinePath: string;
  readonly record: RatchetTransitionRecord;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Verify that `<id>` has a pending governed transition matching `--digest` and
 * atomically append its `RatchetTransitionRecord` to the working-tree baseline file.
 */
export async function approveRatchet(
  root: string,
  id: string,
  options: ApproveRatchetOptions,
): Promise<ApproveRatchetResult> {
  if (!RATCHET_DIGEST_PATTERN.test(options.digest)) {
    fail(
      "RATCHET_APPROVAL_DIGEST_MISMATCH",
      "<argv>",
      "Transition approval `--digest` must be a full `sha256:<64 lowercase hex>` digest.",
      "Run `vasco ratchet check` to inspect the pending transition digest, obtain human review, and pass `--digest=sha256:...`.",
      "--digest",
    );
  }
  if (options.reason.trim().length === 0 || hasControlChar(options.reason)) {
    fail(
      "INVALID_RATCHET_ARGUMENT",
      "<argv>",
      "Transition approval `--reason` must be a non-empty single-line string.",
      'Pass `--reason="<why this transition is approved>"`.',
      "--reason",
    );
  }

  const checked = await checkRatchets(root, {
    snapshot: options.snapshot ?? "commit",
    ...(options.base === undefined ? {} : { base: options.base }),
  });

  const matchingPending: PendingRatchetTransition | undefined = checked.pendingTransitions.find(
    (entry) => entry.ratchet === id,
  );
  if (matchingPending === undefined) {
    fail(
      "RATCHET_TRANSITION_NOT_FOUND",
      checked.baselinePath ?? RATCHET_MANIFEST_PATH,
      `No pending governed transition found for ratchet ${JSON.stringify(id)}.`,
      "Run `vasco ratchet check` with the same `--snapshot` and `--base` flags to inspect pending governed transitions.",
      `ratchets.${id}`,
    );
  }
  if (matchingPending.transitionDigest !== options.digest) {
    fail(
      "RATCHET_APPROVAL_DIGEST_MISMATCH",
      checked.baselinePath ?? RATCHET_MANIFEST_PATH,
      `Supplied approval digest does not match the pending ${matchingPending.action} transition for ${JSON.stringify(id)}.`,
      `Present the pending transition (${matchingPending.transitionDigest}) for human review and supply its exact approved digest.`,
      `ratchets.${id}`,
    );
  }

  const baselinePath = checked.baselinePath;
  if (baselinePath === null) {
    fail(
      "RATCHET_BASELINE_MISSING_FILE",
      RATCHET_MANIFEST_PATH,
      "Cannot locate the ratchet baseline file for recording approval.",
      "Ensure the baseline file exists in the working tree before running `vasco ratchet approve`.",
    );
  }

  let workingBaselineText: string | undefined;
  try {
    workingBaselineText = readRepoText(root, baselinePath);
  } catch (error) {
    fail(
      "INVALID_RATCHET_BASELINE",
      baselinePath,
      error instanceof Error ? error.message : String(error),
      `Ensure ${baselinePath} is a regular UTF-8 JSON file in the working tree.`,
    );
  }
  if (workingBaselineText === undefined) {
    fail(
      "RATCHET_BASELINE_MISSING_FILE",
      baselinePath,
      `Working-tree baseline file ${baselinePath} does not exist.`,
      `Keep ${baselinePath} in the working tree so the governed transition approval can be recorded.`,
    );
  }

  // Validate working baseline (without manifest parity when approving a manifest removal).
  const parsedWorking = parseRatchetBaselineSource(workingBaselineText, baselinePath);
  if (parsedWorking.baseline === undefined || hasDiagnosticErrors(parsedWorking.diagnostics)) {
    throw new RatchetOperationError(parsedWorking.diagnostics);
  }
  const workingBaseline = parsedWorking.baseline;
  const by = await resolveApproverIdentity(root, options.by);
  const at = options.now ?? new Date().toISOString();

  const record: RatchetTransitionRecord = {
    ratchet: matchingPending.ratchet,
    action: matchingPending.action,
    oldBound: matchingPending.oldBound,
    newBound: matchingPending.newBound,
    oldDefinitionDigest: matchingPending.oldDefinitionDigest,
    newDefinitionDigest: matchingPending.newDefinitionDigest,
    transitionDigest: matchingPending.transitionDigest,
    reason: options.reason,
    at,
    by,
  };

  const nextBaseline: RatchetBaselineFile = {
    version: 1,
    baselines: workingBaseline.baselines,
    transitions: [...(workingBaseline.transitions ?? []), record],
  };
  const rendered = renderRatchetBaseline(nextBaseline);
  // Validate rendered record before publishing.
  const revalidated = parseRatchetBaselineSource(rendered, baselinePath);
  if (hasDiagnosticErrors(revalidated.diagnostics)) {
    throw new RatchetOperationError(revalidated.diagnostics);
  }

  replaceRepoText(root, baselinePath, workingBaselineText, rendered);
  return {
    ok: true,
    snapshot: checked.snapshot,
    tree: checked.tree,
    base: checked.base,
    baselinePath,
    record,
    diagnostics: [],
  };
}
