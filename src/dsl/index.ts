// Public zero-dependency barrel for `vasco/dsl`.
// Mirrored byte-for-byte into consuming workspaces (e.g. `schema/vasco-dsl/`).

export {
  createDiagnostic,
  didYouMean,
  formatDiagnosticsJson,
  formatDiagnosticsText,
  hasDiagnosticErrors,
  isSensitiveField,
  sanitizeDiagnosticText,
  sortDiagnostics,
  type CreateDiagnosticInput,
  type Diagnostic,
  type DiagnosticSeverity,
} from "./diagnostics.ts";

export {
  assertPlainJson,
  deepFreeze,
  defineEnum,
  isAccountRef,
  isDnsName,
  isEndpointUrl,
  isId,
  isNonEmptyString,
  isPlainObject,
  isProjectName,
  isRelativePosixPath,
  isSecretName,
  isStableHostName,
  validateClosedObject,
  type EnumDef,
  type JsonPrimitive,
  type JsonValue,
} from "./schema.ts";

export {
  assertContainedRegularFile,
  isWithinRoot,
  resolveInRepoNoBounce,
  verifyRegistryParity,
  type SafePathResult,
} from "./fs-guard.ts";

export {
  parseInertTsContract,
  type AllowedHelperImport,
  type ParseInertContractOptions,
  type ParseInertContractResult,
} from "./inert-parser.ts";

export {
  emitArtifacts,
  type EmitArtifactsOptions,
  type EmitArtifactsResult,
  type EmittedArtifact,
} from "./emit.ts";

export { lintContractJsdoc } from "./jsdoc-lint.ts";

export {
  PROJECT_KINDS,
  WORKSPACE_RUNTIMES,
  defineProject,
  defineWorkspace,
  validateProject,
  validateWorkspaceConfig,
  type ExternalProject,
  type Project,
  type ProjectKind,
  type SubdirProject,
  type WorkspaceConfig,
  type WorkspaceRuntime,
} from "./contracts.ts";

export {
  BUILTIN_SPEC_KINDS,
  SPEC_CHANGE_ID_PATTERN,
  SPEC_REQUIREMENT_ID_PATTERN,
  SPEC_DIGEST_PATTERN,
  SPEC_BLOB_PATTERN,
  defineSpecConfig,
  defineSpecChange,
  isSpecTimestamp,
  isSpecRepoPath,
  isSpecChangePath,
  validateSpecConfig,
  validateSpecChange,
  type BuiltinSpecKind,
  type SpecAreaConfig,
  type SpecKindConfig,
  type SpecBloatLimits,
  type SpecConfig,
  type SpecApproval,
  type SpecAmendment,
  type SpecChange,
} from "./spec-contracts.ts";

export {
  RATCHET_MANIFEST_PATH,
  RATCHET_DIRECTIONS,
  RATCHET_BUILTIN_METRICS,
  RATCHET_TRANSITION_ACTIONS,
  RATCHET_DIGEST_PATTERN,
  RATCHET_TREE_OID_PATTERN,
  defineRatchets,
  isRatchetBound,
  canonicalRatchetJson,
  ratchetDefinitionDigest,
  ratchetTransitionDigest,
  validateRatchetConfig,
  validateRatchetBaseline,
  validateExternalRatchetResult,
  type RatchetDirection,
  type RatchetBuiltinMetric,
  type RatchetSimpleBuiltinMetric,
  type RatchetTransitionAction,
  type RatchetBuiltinSimpleSource,
  type RatchetBuiltinFileLinesSource,
  type RatchetExternalSource,
  type RatchetSource,
  type RatchetDefinition,
  type RatchetConfig,
  type RatchetTransitionRecord,
  type RatchetBaselineFile,
  type RatchetExternalResultFile,
} from "./ratchet-contracts.ts";
