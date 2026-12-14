// Public barrel for the deterministic monotonic ratchet engine (`src/ratchet/`).

export {
  computeGitTreeOid,
  isRegularBlob,
  loadCommitSnapshot,
  loadRatchetSnapshot,
  loadStagedSnapshot,
  RatchetSnapshotError,
  repoHashAlgorithm,
  SnapshotBlobReader,
  type GitHashAlgorithm,
  type RatchetSnapshot,
  type RatchetSnapshotKind,
} from "./snapshot.ts";

export { countTextLines, evaluateRatchetMetrics, type MetricEvaluationResult } from "./metrics.ts";

export {
  checkRatchets,
  classifyGovernedTransitions,
  hasNewlyAddedTransitionApproval,
  isBoundPassing,
  isStrictlyImproved,
  loadRatchetStateFromSnapshot,
  parseRatchetBaselineSource,
  parseRatchetManifestSource,
  RATCHET_HELPER_IMPORTS,
  type CheckRatchetsOptions,
  type LoadedRatchetState,
  type PendingRatchetTransition,
  type RatchetCheckResult,
  type RatchetMeasurementRow,
} from "./evaluate.ts";

export {
  approveRatchet,
  RatchetOperationError,
  renderRatchetBaseline,
  tightenRatchets,
  type ApproveRatchetOptions,
  type ApproveRatchetResult,
  type TightenedBound,
  type TightenRatchetsOptions,
  type TightenRatchetsResult,
} from "./mutations.ts";
