// Public zero-dependency barrel for `lattice/dsl`.
// Mirrored byte-for-byte into consuming workspaces (e.g. `schema/lattice-dsl/`).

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
  validateWorkItemAdapter,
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
  WORK_ITEM_RECIPES,
  WORKSPACE_RUNTIMES,
  defineProject,
  defineWorkItem,
  defineWorkspace,
  validateProject,
  validateWorkItem,
  validateWorkspaceConfig,
  type ExternalProject,
  type Project,
  type ProjectKind,
  type SubdirProject,
  type WorkItem,
  type WorkItemRecipe,
  type WorkspaceConfig,
  type WorkspaceRuntime,
} from "./contracts.ts";
