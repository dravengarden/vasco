// Base comparison, regression checking, and governed monotonic transition verification.

import {
  createDiagnostic,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { parseInertTsContract, type AllowedHelperImport } from "../dsl/inert-parser.ts";
import {
  RATCHET_MANIFEST_PATH,
  ratchetDefinitionDigest,
  ratchetTransitionDigest,
  validateRatchetBaseline,
  validateRatchetConfig,
  type RatchetBaselineFile,
  type RatchetConfig,
  type RatchetDirection,
  type RatchetTransitionAction,
  type RatchetTransitionRecord,
} from "../dsl/ratchet-contracts.ts";
import type { JsonValue } from "../dsl/schema.ts";
import { uniqueDiagnostics } from "../spec/bundle.ts";
import {
  commitParents,
  gitText,
  headCommit,
  readTree,
  readTreeText,
  resolveCommit,
} from "../spec/git-data.ts";
import { evaluateRatchetMetrics } from "./metrics.ts";
import {
  isRegularBlob,
  loadCommitSnapshot,
  loadRatchetSnapshot,
  RatchetSnapshotError,
  SnapshotBlobReader,
  type RatchetSnapshot,
  type RatchetSnapshotKind,
} from "./snapshot.ts";

export interface PendingRatchetTransition {
  readonly ratchet: string;
  readonly action: RatchetTransitionAction;
  readonly oldBound: number;
  readonly newBound: number | null;
  readonly oldDefinitionDigest: string;
  readonly newDefinitionDigest: string | null;
  readonly transitionDigest: string;
}

export interface RatchetMeasurementRow {
  readonly id: string;
  readonly direction: RatchetDirection;
  readonly bound: number;
  readonly measured: number | null;
  readonly ok: boolean;
  readonly delta: number | null;
  readonly canTighten: boolean;
  readonly definitionDigest: string;
  readonly transition?: RatchetTransitionAction;
}

export interface RatchetCheckResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly snapshot: RatchetSnapshotKind;
  readonly tree: string;
  readonly base: string | null;
  readonly baselinePath: string | null;
  readonly results: readonly RatchetMeasurementRow[];
  readonly pendingTransitions: readonly PendingRatchetTransition[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface LoadedRatchetState {
  readonly present: boolean;
  readonly config?: RatchetConfig;
  readonly baseline?: RatchetBaselineFile;
  readonly definitionDigests?: ReadonlyMap<string, string>;
  readonly diagnostics: readonly Diagnostic[];
}

export const RATCHET_HELPER_IMPORTS: readonly AllowedHelperImport[] = [
  { modulePath: "vasco/dsl", helperName: "defineRatchets" },
  ...["schema/vasco-dsl", "vasco-dsl", "src/dsl"].flatMap((dir) =>
    ["ratchet-contracts.ts", "index.ts"].map((file) => ({
      modulePath: `./${dir}/${file}`,
      helperName: "defineRatchets",
    })),
  ),
];

export function parseRatchetManifestSource(source: string): {
  readonly config?: RatchetConfig;
  readonly diagnostics: readonly Diagnostic[];
} {
  const parsed = parseInertTsContract(source.replace(/^\uFEFF/, ""), {
    file: RATCHET_MANIFEST_PATH,
    allowedHelpers: RATCHET_HELPER_IMPORTS,
  });
  if (!parsed.ok) return { diagnostics: parsed.diagnostics };
  const diagnostics = validateRatchetConfig(parsed.value, RATCHET_MANIFEST_PATH);
  if (hasDiagnosticErrors(diagnostics)) return { diagnostics };
  return {
    config: parsed.value as typeof parsed.value & RatchetConfig,
    diagnostics,
  };
}

export function parseRatchetBaselineSource(
  source: string,
  file: string,
  config?: RatchetConfig,
): {
  readonly baseline?: RatchetBaselineFile;
  readonly diagnostics: readonly Diagnostic[];
} {
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(source.replace(/^\uFEFF/, "")) as JsonValue;
  } catch {
    return {
      diagnostics: [
        createDiagnostic({
          code: "INVALID_RATCHET_BASELINE",
          file,
          message: `Ratchet baseline file ${file} contains malformed JSON.`,
          fix: `Write a valid JSON object { "version": 1, "baselines": { ... } } to ${file}.`,
        }),
      ],
    };
  }
  const diagnostics = validateRatchetBaseline(parsed, file, config);
  if (hasDiagnosticErrors(diagnostics)) return { diagnostics };
  return {
    baseline: parsed as typeof parsed & RatchetBaselineFile,
    diagnostics,
  };
}

function definitionDigestMap(config: RatchetConfig): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [id, def] of Object.entries(config.ratchets)) {
    map.set(id, ratchetDefinitionDigest(id, def));
  }
  return map;
}

export async function loadRatchetStateFromSnapshot(
  reader: SnapshotBlobReader,
): Promise<LoadedRatchetState> {
  const manifestEntry = reader.entry(RATCHET_MANIFEST_PATH);
  if (manifestEntry === undefined) {
    return { present: false, diagnostics: [] };
  }
  if (!isRegularBlob(manifestEntry)) {
    return {
      present: true,
      diagnostics: [
        createDiagnostic({
          code: "RATCHET_INVALID_MANIFEST",
          file: RATCHET_MANIFEST_PATH,
          message: `${RATCHET_MANIFEST_PATH} must be a regular tracked file in the snapshot.`,
          fix: `Replace ${RATCHET_MANIFEST_PATH} with a regular UTF-8 TypeScript contract file.`,
        }),
      ],
    };
  }
  let manifestText: string;
  try {
    manifestText = await reader.readText(RATCHET_MANIFEST_PATH);
  } catch {
    return {
      present: true,
      diagnostics: [
        createDiagnostic({
          code: "RATCHET_INVALID_MANIFEST",
          file: RATCHET_MANIFEST_PATH,
          message: `${RATCHET_MANIFEST_PATH} is not valid UTF-8 text.`,
          fix: `Encode ${RATCHET_MANIFEST_PATH} as valid UTF-8.`,
        }),
      ],
    };
  }
  const parsedConfig = parseRatchetManifestSource(manifestText);
  if (parsedConfig.config === undefined) {
    return { present: true, diagnostics: parsedConfig.diagnostics };
  }
  const config = parsedConfig.config;
  const baselineEntry = reader.entry(config.baseline);
  if (baselineEntry === undefined) {
    return {
      present: true,
      config,
      definitionDigests: definitionDigestMap(config),
      diagnostics: [
        createDiagnostic({
          code: "RATCHET_BASELINE_MISSING_FILE",
          file: config.baseline,
          message: `Declared ratchet baseline file ${config.baseline} is missing from the snapshot.`,
          fix: `Create and track ${config.baseline} with finite numeric baselines for all declared ratchets.`,
        }),
      ],
    };
  }
  if (!isRegularBlob(baselineEntry)) {
    return {
      present: true,
      config,
      definitionDigests: definitionDigestMap(config),
      diagnostics: [
        createDiagnostic({
          code: "INVALID_RATCHET_BASELINE",
          file: config.baseline,
          message: `Ratchet baseline ${config.baseline} must be a regular tracked file.`,
          fix: `Replace ${config.baseline} with a regular UTF-8 JSON file.`,
        }),
      ],
    };
  }
  let baselineText: string;
  try {
    baselineText = await reader.readText(config.baseline);
  } catch {
    return {
      present: true,
      config,
      definitionDigests: definitionDigestMap(config),
      diagnostics: [
        createDiagnostic({
          code: "INVALID_RATCHET_BASELINE",
          file: config.baseline,
          message: `Ratchet baseline ${config.baseline} is not valid UTF-8 text.`,
          fix: `Encode ${config.baseline} as valid UTF-8 JSON.`,
        }),
      ],
    };
  }
  const parsedBaseline = parseRatchetBaselineSource(baselineText, config.baseline, config);
  if (parsedBaseline.baseline === undefined) {
    return {
      present: true,
      config,
      definitionDigests: definitionDigestMap(config),
      diagnostics: [...parsedConfig.diagnostics, ...parsedBaseline.diagnostics],
    };
  }
  return {
    present: true,
    config,
    baseline: parsedBaseline.baseline,
    definitionDigests: definitionDigestMap(config),
    diagnostics: [...parsedConfig.diagnostics, ...parsedBaseline.diagnostics],
  };
}

/** Lightweight reader for historical commit transition checks (only reads manifest & baseline blobs). */
async function loadRatchetStateAtCommit(
  root: string,
  commitOid: string,
  fallbackBaselinePath?: string,
): Promise<{
  readonly state: LoadedRatchetState;
  readonly fallbackBaseline?: RatchetBaselineFile;
  readonly fallbackDiagnostics: readonly Diagnostic[];
}> {
  const manifestTree = await readTree(root, commitOid, [RATCHET_MANIFEST_PATH]);
  const manifestEntry = manifestTree.get(RATCHET_MANIFEST_PATH);
  if (manifestEntry === undefined) {
    if (fallbackBaselinePath === undefined) {
      return { state: { present: false, diagnostics: [] }, fallbackDiagnostics: [] };
    }
    const baseTree = await readTree(root, commitOid, [fallbackBaselinePath]);
    const baseEntry = baseTree.get(fallbackBaselinePath);
    if (baseEntry === undefined || !isRegularBlob(baseEntry)) {
      return { state: { present: false, diagnostics: [] }, fallbackDiagnostics: [] };
    }
    try {
      const text = await readTreeText(root, baseEntry);
      const parsed = parseRatchetBaselineSource(text, fallbackBaselinePath);
      return {
        state: { present: false, diagnostics: [] },
        ...(parsed.baseline === undefined ? {} : { fallbackBaseline: parsed.baseline }),
        fallbackDiagnostics: parsed.diagnostics,
      };
    } catch {
      return {
        state: { present: false, diagnostics: [] },
        fallbackDiagnostics: [
          createDiagnostic({
            code: "INVALID_RATCHET_BASELINE",
            file: fallbackBaselinePath,
            message: `Ratchet baseline ${fallbackBaselinePath} is unreadable or non-UTF-8 at commit ${commitOid}.`,
            fix: `Keep ${fallbackBaselinePath} valid UTF-8 JSON.`,
          }),
        ],
      };
    }
  }

  if (!isRegularBlob(manifestEntry)) {
    return {
      state: {
        present: true,
        diagnostics: [
          createDiagnostic({
            code: "RATCHET_INVALID_MANIFEST",
            file: RATCHET_MANIFEST_PATH,
            message: `${RATCHET_MANIFEST_PATH} is not a regular file at commit ${commitOid}.`,
            fix: `Keep ${RATCHET_MANIFEST_PATH} as a regular tracked file.`,
          }),
        ],
      },
      fallbackDiagnostics: [],
    };
  }

  let manifestText: string;
  try {
    manifestText = await readTreeText(root, manifestEntry);
  } catch {
    return {
      state: {
        present: true,
        diagnostics: [
          createDiagnostic({
            code: "RATCHET_INVALID_MANIFEST",
            file: RATCHET_MANIFEST_PATH,
            message: `${RATCHET_MANIFEST_PATH} is not valid UTF-8 at commit ${commitOid}.`,
            fix: `Keep ${RATCHET_MANIFEST_PATH} valid UTF-8.`,
          }),
        ],
      },
      fallbackDiagnostics: [],
    };
  }

  const parsedConfig = parseRatchetManifestSource(manifestText);
  if (parsedConfig.config === undefined) {
    return {
      state: { present: true, diagnostics: parsedConfig.diagnostics },
      fallbackDiagnostics: [],
    };
  }
  const config = parsedConfig.config;
  const baselineTree = await readTree(root, commitOid, [config.baseline]);
  const baselineEntry = baselineTree.get(config.baseline);
  if (baselineEntry === undefined || !isRegularBlob(baselineEntry)) {
    return {
      state: {
        present: true,
        config,
        definitionDigests: definitionDigestMap(config),
        diagnostics: [
          createDiagnostic({
            code: "RATCHET_BASELINE_MISSING_FILE",
            file: config.baseline,
            message: `Declared ratchet baseline ${config.baseline} is missing at commit ${commitOid}.`,
            fix: `Commit ${config.baseline} alongside ${RATCHET_MANIFEST_PATH}.`,
          }),
        ],
      },
      fallbackDiagnostics: [],
    };
  }
  let baselineText: string;
  try {
    baselineText = await readTreeText(root, baselineEntry);
  } catch {
    return {
      state: {
        present: true,
        config,
        definitionDigests: definitionDigestMap(config),
        diagnostics: [
          createDiagnostic({
            code: "INVALID_RATCHET_BASELINE",
            file: config.baseline,
            message: `Ratchet baseline ${config.baseline} is not valid UTF-8 at commit ${commitOid}.`,
            fix: `Keep ${config.baseline} valid UTF-8 JSON.`,
          }),
        ],
      },
      fallbackDiagnostics: [],
    };
  }
  const parsedBaseline = parseRatchetBaselineSource(baselineText, config.baseline, config);
  return {
    state: {
      present: true,
      config,
      ...(parsedBaseline.baseline === undefined ? {} : { baseline: parsedBaseline.baseline }),
      definitionDigests: definitionDigestMap(config),
      diagnostics: [...parsedConfig.diagnostics, ...parsedBaseline.diagnostics],
    },
    fallbackDiagnostics: [],
  };
}

function isWorseBound(direction: RatchetDirection, oldBound: number, newBound: number): boolean {
  return direction === "lower" ? newBound > oldBound : newBound < oldBound;
}

export function isBoundPassing(
  direction: RatchetDirection,
  measured: number,
  bound: number,
): boolean {
  return direction === "lower" ? measured <= bound : measured >= bound;
}

export function isStrictlyImproved(
  direction: RatchetDirection,
  measured: number,
  bound: number,
): boolean {
  return direction === "lower" ? measured < bound : measured > bound;
}

export function classifyGovernedTransitions(
  baseConfig: RatchetConfig,
  baseBaseline: RatchetBaselineFile,
  baseDigests: ReadonlyMap<string, string>,
  candidateConfig?: RatchetConfig,
  candidateBaseline?: RatchetBaselineFile,
  candidateDigests?: ReadonlyMap<string, string>,
): readonly PendingRatchetTransition[] {
  const transitions: PendingRatchetTransition[] = [];
  const baseIds = Object.keys(baseConfig.ratchets).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const id of baseIds) {
    const baseDef = baseConfig.ratchets[id];
    const oldBound = baseBaseline.baselines[id];
    const oldDefinitionDigest = baseDigests.get(id);
    if (baseDef === undefined || oldBound === undefined || oldDefinitionDigest === undefined) {
      continue;
    }

    const candDef = candidateConfig?.ratchets[id];
    const newBound = candidateBaseline?.baselines[id];
    const newDefinitionDigest = candidateDigests?.get(id);

    if (candDef === undefined || newBound === undefined || newDefinitionDigest === undefined) {
      const transitionDigest = ratchetTransitionDigest({
        ratchet: id,
        action: "remove",
        oldBound,
        newBound: null,
        oldDefinitionDigest,
        newDefinitionDigest: null,
      });
      transitions.push({
        ratchet: id,
        action: "remove",
        oldBound,
        newBound: null,
        oldDefinitionDigest,
        newDefinitionDigest: null,
        transitionDigest,
      });
      continue;
    }

    if (newDefinitionDigest !== oldDefinitionDigest) {
      const transitionDigest = ratchetTransitionDigest({
        ratchet: id,
        action: "redefine",
        oldBound,
        newBound,
        oldDefinitionDigest,
        newDefinitionDigest,
      });
      transitions.push({
        ratchet: id,
        action: "redefine",
        oldBound,
        newBound,
        oldDefinitionDigest,
        newDefinitionDigest,
        transitionDigest,
      });
      continue;
    }

    if (isWorseBound(baseDef.direction, oldBound, newBound)) {
      const transitionDigest = ratchetTransitionDigest({
        ratchet: id,
        action: "relax",
        oldBound,
        newBound,
        oldDefinitionDigest,
        newDefinitionDigest,
      });
      transitions.push({
        ratchet: id,
        action: "relax",
        oldBound,
        newBound,
        oldDefinitionDigest,
        newDefinitionDigest,
        transitionDigest,
      });
    }
  }
  return transitions;
}

function recordMatchesTransition(
  rec: RatchetTransitionRecord,
  transition: PendingRatchetTransition,
): boolean {
  return (
    rec.ratchet === transition.ratchet &&
    rec.action === transition.action &&
    rec.oldBound === transition.oldBound &&
    rec.newBound === transition.newBound &&
    rec.oldDefinitionDigest === transition.oldDefinitionDigest &&
    rec.newDefinitionDigest === transition.newDefinitionDigest &&
    rec.transitionDigest === transition.transitionDigest
  );
}

/**
 * Verify that `candidateTransitions` contains a newly added matching approval record
 * that was NOT already present in `baseTransitions` (preventing replay).
 */
export function hasNewlyAddedTransitionApproval(
  transition: PendingRatchetTransition,
  baseTransitions: readonly RatchetTransitionRecord[],
  candidateTransitions: readonly RatchetTransitionRecord[],
): boolean {
  const baseCount = baseTransitions.filter((rec) =>
    recordMatchesTransition(rec, transition),
  ).length;
  const candidateCount = candidateTransitions.filter((rec) =>
    recordMatchesTransition(rec, transition),
  ).length;
  return candidateCount > baseCount;
}

function unapprovedTransitionDiagnostic(
  transition: PendingRatchetTransition,
  file: string,
  commitNote?: string,
): Diagnostic {
  const where = commitNote === undefined ? "" : ` in ${commitNote}`;
  return createDiagnostic({
    code: "RATCHET_TRANSITION_APPROVAL_REQUIRED",
    file,
    field: `ratchets.${transition.ratchet}`,
    message: `Governed ratchet transition (${transition.action}) for ${JSON.stringify(transition.ratchet)}${where} requires an explicit same-commit human approval record matching ${transition.transitionDigest}.`,
    expected: transition.transitionDigest,
    fix: `Run \`vasco ratchet approve ${transition.ratchet} --digest=${transition.transitionDigest} --reason="<why>"\` after human review and include it in the same commit as the change.`,
  });
}

async function verifySameCommitRange(
  root: string,
  baseCommitOid: string,
  headCommitOid: string,
  diagnostics: Diagnostic[],
): Promise<void> {
  const revListText = (
    await gitText(root, ["rev-list", "--reverse", `${baseCommitOid}..${headCommitOid}`])
  ).trim();
  if (revListText === "") return;
  const commits = revListText.split("\n").filter(Boolean);

  const stateCache = new Map<string, LoadedRatchetState>();
  const getState = async (commit: string): Promise<LoadedRatchetState> => {
    const cached = stateCache.get(commit);
    if (cached !== undefined) return cached;
    const loaded = await loadRatchetStateAtCommit(root, commit);
    stateCache.set(commit, loaded.state);
    return loaded.state;
  };

  for (const commit of commits) {
    const parents = await commitParents(root, commit);
    const parent = parents[0];
    if (parent === undefined) continue;
    const parentState = await getState(parent);
    if (
      !parentState.present ||
      parentState.config === undefined ||
      parentState.baseline === undefined ||
      parentState.definitionDigests === undefined
    ) {
      continue;
    }

    const childLoaded = await loadRatchetStateAtCommit(root, commit, parentState.config.baseline);
    const childState = childLoaded.state;
    stateCache.set(commit, childState);

    if (childState.present && hasDiagnosticErrors(childState.diagnostics)) {
      // Child commit has an invalid manifest/baseline; if it's HEAD, net check already reports it.
      if (commit !== headCommitOid) {
        diagnostics.push(
          createDiagnostic({
            code: "RATCHET_TRANSITION_APPROVAL_REQUIRED",
            file: `commit:${commit}`,
            message: `Commit ${commit} left the ratchet manifest or baseline invalid in ${baseCommitOid}..${headCommitOid}.`,
            fix: "Ensure every commit introducing ratchet changes keeps the manifest and baseline valid with matching same-commit approvals.",
          }),
        );
      }
      continue;
    }

    const transitions = classifyGovernedTransitions(
      parentState.config,
      parentState.baseline,
      parentState.definitionDigests,
      childState.present ? childState.config : undefined,
      childState.present ? childState.baseline : undefined,
      childState.present ? childState.definitionDigests : undefined,
    );
    if (transitions.length === 0) continue;

    const childTransitions = childState.present
      ? (childState.baseline?.transitions ?? [])
      : (childLoaded.fallbackBaseline?.transitions ?? []);
    const baseTransitions = parentState.baseline.transitions ?? [];

    for (const transition of transitions) {
      if (!hasNewlyAddedTransitionApproval(transition, baseTransitions, childTransitions)) {
        diagnostics.push(
          unapprovedTransitionDiagnostic(
            transition,
            commit === headCommitOid
              ? (childState.config?.baseline ?? parentState.config.baseline)
              : `commit:${commit}`,
            commit === headCommitOid ? undefined : `commit ${commit}`,
          ),
        );
      }
    }
  }
}

export interface CheckRatchetsOptions {
  readonly snapshot?: RatchetSnapshotKind;
  readonly base?: string;
}

/**
 * Evaluate ratchets over a tree-addressed snapshot and compare against the comparison base.
 * Strictly read-only. Returns zero diagnostics when unconfigured in both candidate and base.
 */
export async function checkRatchets(
  root: string,
  options: CheckRatchetsOptions = {},
): Promise<RatchetCheckResult> {
  const snapshotKind: RatchetSnapshotKind = options.snapshot ?? "commit";
  let snapshot: RatchetSnapshot;
  try {
    snapshot = await loadRatchetSnapshot(root, snapshotKind);
  } catch (error) {
    if (error instanceof RatchetSnapshotError) {
      return {
        ok: false,
        configured: false,
        snapshot: snapshotKind,
        tree: "",
        base: null,
        baselinePath: null,
        results: [],
        pendingTransitions: [],
        diagnostics: [error.diagnostic],
      };
    }
    throw error;
  }

  const reader = new SnapshotBlobReader(root, snapshot);
  const candidateState = await loadRatchetStateFromSnapshot(reader);

  // Resolve comparison base:
  // - explicit --base=<ref>: resolve <ref>^{commit}
  // - omitted: "staged" compares against HEAD (if present); "commit" performs steady-state check.
  let baseCommitOid: string | undefined;
  let baseSnapshot: RatchetSnapshot | undefined;
  let baseState: LoadedRatchetState = { present: false, diagnostics: [] };
  const diagnostics: Diagnostic[] = [];

  if (options.base !== undefined) {
    try {
      baseCommitOid = await resolveCommit(root, options.base);
      baseSnapshot = await loadCommitSnapshot(root, baseCommitOid);
      baseState = await loadRatchetStateFromSnapshot(new SnapshotBlobReader(root, baseSnapshot));
    } catch (error) {
      if (error instanceof RatchetSnapshotError) {
        return {
          ok: false,
          configured: candidateState.present,
          snapshot: snapshotKind,
          tree: snapshot.treeOid,
          base: null,
          baselinePath: candidateState.config?.baseline ?? null,
          results: [],
          pendingTransitions: [],
          diagnostics: [error.diagnostic],
        };
      }
      return {
        ok: false,
        configured: candidateState.present,
        snapshot: snapshotKind,
        tree: snapshot.treeOid,
        base: null,
        baselinePath: candidateState.config?.baseline ?? null,
        results: [],
        pendingTransitions: [],
        diagnostics: [
          createDiagnostic({
            code: "RATCHET_INVALID_BASE",
            file: "<git>",
            message: `Cannot resolve comparison base ${JSON.stringify(options.base)}.`,
            fix: "Pass a valid commit-ish ref to `--base=<ref>`.",
          }),
        ],
      };
    }
  } else if (snapshotKind === "staged") {
    const head = await headCommit(root);
    if (head !== undefined) {
      baseCommitOid = head;
      baseSnapshot = await loadCommitSnapshot(root, head);
      baseState = await loadRatchetStateFromSnapshot(new SnapshotBlobReader(root, baseSnapshot));
    }
  }

  // Zero diagnostics for repositories without vasco.ratchets.ts in both candidate and base.
  if (!candidateState.present && !baseState.present) {
    return {
      ok: true,
      configured: false,
      snapshot: snapshotKind,
      tree: snapshot.treeOid,
      base: baseCommitOid ?? null,
      baselinePath: null,
      results: [],
      pendingTransitions: [],
      diagnostics: [],
    };
  }

  diagnostics.push(...candidateState.diagnostics);
  if (hasDiagnosticErrors(baseState.diagnostics)) {
    diagnostics.push(...baseState.diagnostics);
  }

  const pendingTransitions: PendingRatchetTransition[] = [];
  const transitionActionByRatchet = new Map<string, RatchetTransitionAction>();

  // Handle governed transitions when base has a valid ratchet state.
  if (
    baseState.present &&
    baseState.config !== undefined &&
    baseState.baseline !== undefined &&
    baseState.definitionDigests !== undefined
  ) {
    if (!candidateState.present) {
      // Manifest was deleted! Look up removal records at base's config.baseline path.
      const removalPath = baseState.config.baseline;
      const removalEntry = reader.entry(removalPath);
      let candidateTransitions: readonly RatchetTransitionRecord[] = [];
      if (removalEntry !== undefined) {
        if (!isRegularBlob(removalEntry)) {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_RATCHET_BASELINE",
              file: removalPath,
              message: `Removal baseline file ${removalPath} must be a regular tracked file.`,
              fix: `Keep ${removalPath} as a regular JSON file carrying the approved removal records.`,
            }),
          );
        } else {
          try {
            const text = await reader.readText(removalPath);
            const parsed = parseRatchetBaselineSource(text, removalPath);
            diagnostics.push(...parsed.diagnostics);
            candidateTransitions = parsed.baseline?.transitions ?? [];
          } catch {
            diagnostics.push(
              createDiagnostic({
                code: "INVALID_RATCHET_BASELINE",
                file: removalPath,
                message: `Removal baseline file ${removalPath} is not valid UTF-8.`,
                fix: `Keep ${removalPath} valid UTF-8 JSON.`,
              }),
            );
          }
        }
      }

      const transitions = classifyGovernedTransitions(
        baseState.config,
        baseState.baseline,
        baseState.definitionDigests,
      );
      const baseTransitions = baseState.baseline.transitions ?? [];
      for (const transition of transitions) {
        transitionActionByRatchet.set(transition.ratchet, transition.action);
        if (!hasNewlyAddedTransitionApproval(transition, baseTransitions, candidateTransitions)) {
          pendingTransitions.push(transition);
          diagnostics.push(unapprovedTransitionDiagnostic(transition, removalPath));
        }
      }
    } else if (
      candidateState.config !== undefined &&
      candidateState.baseline !== undefined &&
      candidateState.definitionDigests !== undefined
    ) {
      const transitions = classifyGovernedTransitions(
        baseState.config,
        baseState.baseline,
        baseState.definitionDigests,
        candidateState.config,
        candidateState.baseline,
        candidateState.definitionDigests,
      );
      const baseTransitions = baseState.baseline.transitions ?? [];
      const candidateTransitions = candidateState.baseline.transitions ?? [];
      for (const transition of transitions) {
        transitionActionByRatchet.set(transition.ratchet, transition.action);
        if (!hasNewlyAddedTransitionApproval(transition, baseTransitions, candidateTransitions)) {
          pendingTransitions.push(transition);
          diagnostics.push(
            unapprovedTransitionDiagnostic(transition, candidateState.config.baseline),
          );
        }
      }
    }

    // In commit mode with explicit --base, also verify commit-by-commit across base..HEAD
    // that the commit introducing any governed change added the matching record in the same commit.
    if (
      snapshotKind === "commit" &&
      options.base !== undefined &&
      baseCommitOid !== undefined &&
      snapshot.commitOid !== undefined &&
      baseCommitOid !== snapshot.commitOid
    ) {
      await verifySameCommitRange(root, baseCommitOid, snapshot.commitOid, diagnostics);
    }
  }

  // Evaluate metrics and check regressions when candidate manifest & baseline are valid.
  const results: RatchetMeasurementRow[] = [];
  if (
    candidateState.present &&
    candidateState.config !== undefined &&
    candidateState.baseline !== undefined &&
    candidateState.definitionDigests !== undefined &&
    !hasDiagnosticErrors(candidateState.diagnostics)
  ) {
    const evaluated = await evaluateRatchetMetrics(root, snapshot, reader, candidateState.config);
    diagnostics.push(...evaluated.diagnostics);

    const ids = Object.keys(candidateState.config.ratchets).toSorted((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const id of ids) {
      const def = candidateState.config.ratchets[id];
      const bound = candidateState.baseline.baselines[id];
      const definitionDigest = candidateState.definitionDigests.get(id);
      if (def === undefined || bound === undefined || definitionDigest === undefined) continue;
      const measured = evaluated.values.get(id);
      const transition = transitionActionByRatchet.get(id);
      if (measured === undefined) {
        results.push({
          id,
          direction: def.direction,
          bound,
          measured: null,
          ok: false,
          delta: null,
          canTighten: false,
          definitionDigest,
          ...(transition === undefined ? {} : { transition }),
        });
        continue;
      }
      const passing = isBoundPassing(def.direction, measured, bound);
      const canTighten = isStrictlyImproved(def.direction, measured, bound);
      if (!passing) {
        diagnostics.push(
          createDiagnostic({
            code: "RATCHET_REGRESSION",
            file: candidateState.config.baseline,
            field: `baselines.${id}`,
            message: `Ratchet ${JSON.stringify(id)} regressed: measured ${measured} violates ${def.direction === "lower" ? "<=" : ">="} bound ${bound}.`,
            got: String(measured),
            expected: `${def.direction === "lower" ? "<=" : ">="} ${bound}`,
            fix: `Improve ${JSON.stringify(id)} back within ${bound}, or explicitly approve a governed relaxation with human review.`,
          }),
        );
      }
      results.push({
        id,
        direction: def.direction,
        bound,
        measured,
        ok: passing,
        delta: measured - bound,
        canTighten,
        definitionDigest,
        ...(transition === undefined ? {} : { transition }),
      });
    }
  }

  const finalDiagnostics = sortDiagnostics(uniqueDiagnostics(diagnostics));
  return {
    ok: !hasDiagnosticErrors(finalDiagnostics),
    configured: true,
    snapshot: snapshotKind,
    tree: snapshot.treeOid,
    base: baseCommitOid ?? null,
    baselinePath: candidateState.config?.baseline ?? baseState.config?.baseline ?? null,
    results,
    pendingTransitions,
    diagnostics: finalDiagnostics,
  };
}
