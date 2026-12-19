// Public SDD core for the CLI adapter and the pure bundle entrypoint.
export * from "./model.ts";
export type { ClosePreview, CloseLocation } from "./close-preview.ts";
export {
  canonicalSpecDigest,
  canonicalRequirementHash,
  normalizeSpecMarkdown,
  deriveSpecState,
} from "./digest.ts";
export { scanMarkdown, parseSpecMarkdown } from "./markdown.ts";
export {
  parseSpecConfig,
  parseLivingSpec,
  parseChangeSpec,
  computeDigest,
  evalBundle,
  indexBundle,
} from "./pure.ts";
export {
  SPEC_ROOT,
  SPEC_CONFIG_PATH,
  SPEC_CHANGES_DIR,
  protectedSpecPaths,
  matchSpecGlob,
} from "./paths.ts";
export {
  resolveSpecRepoRoot,
  loadSpecBundle,
  evaluateLoaded,
  type LoadSpecOptions,
  type LoadedSpecBundle,
  type LiveEvalBundleResult,
} from "./bundle.ts";
export {
  indexSpecs,
  context,
  contextForIndex,
  query,
  queryIndex,
  type SpecIndexResult,
  type SpecContextResult,
  type SpecQueryResult,
  type SpecQueryMatch,
} from "./indexer.ts";
export {
  checkSpecs,
  checkAnchors,
  checkAllAnchors,
  SPEC_CHECK_WARNING_CODES,
  type CheckSpecOptions,
  type CheckSpecResult,
  type CheckAnchorsResult,
} from "./check.ts";
export {
  checkDiff,
  verifyClosedArchive,
  type CheckDiffResult,
  type ArchiveResult,
  type ArchivedChange,
} from "./write-barrier.ts";
export {
  SPEC_DIFF_MARKDOWN_MARKER,
  diffSpecs,
  formatSpecDiffMarkdown,
  specDiff,
  type SpecDiffOperation,
  type SpecDiffReviewFlagCode,
  type SpecDiffAnchorChange,
  type SpecDiffRequirement,
  type SpecDiffReviewFlag,
  type SpecDiffSummary,
  type SpecDiffInput,
  type SpecDiffResult,
  type SpecDiffOptions,
} from "./diff.ts";
export { BUILTIN_SPEC_TEMPLATES, loadSpecTemplate, type TemplateValues } from "./templates.ts";
export {
  SpecOperationError,
  initSpecs,
  newSpec,
  deltaInit,
  specStatus,
  approveSpec,
  amendSpec,
  closeSpec,
  previewClose,
  dropSpec,
  specHistory,
  auditSpecs,
  renderSpecChange,
  type NewSpecOptions,
  type DeltaInitOptions,
  type ApproveSpecOptions,
  type AmendSpecOptions,
  type CloseSpecOptions,
  type CloseSpecResult,
  type DropSpecOptions,
  type DropSpecResult,
  type AuditSpecOptions,
} from "./lifecycle.ts";
