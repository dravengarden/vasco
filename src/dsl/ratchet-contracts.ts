// Static deterministic monotonic ratchet contracts (`vasco/dsl`).
// Kept strictly zero-dependency and separate from WorkspaceConfig and SpecConfig.

import { createHash } from "node:crypto";
import { createDiagnostic, didYouMean, type Diagnostic } from "./diagnostics.ts";
import {
  assertPlainJson,
  deepFreeze,
  defineEnum,
  isPlainObject,
  isProjectName,
  validateClosedObject,
  type JsonValue,
} from "./schema.ts";
import {
  isSpecChangePath,
  isSpecRepoPath,
  isSpecTimestamp,
  SPEC_BLOB_PATTERN,
  SPEC_DIGEST_PATTERN,
} from "./spec-contracts.ts";

/** Canonical repository-root path for the optional inert ratchet manifest. */
export const RATCHET_MANIFEST_PATH = "vasco.ratchets.ts";

/** Allowed monotonic improvement directions for a declared ratchet. */
export const RATCHET_DIRECTIONS = defineEnum(["lower", "higher"] as const);

/** Monotonic improvement direction (`"lower"` or `"higher"`). */
export type RatchetDirection = (typeof RATCHET_DIRECTIONS.values)[number];

/** Built-in Vasco-owned deterministic metrics evaluated over Git tree snapshots. */
export const RATCHET_BUILTIN_METRICS = defineEnum([
  "spec.unverified_requirements",
  "spec.bloat_findings",
  "spec.max_lines",
  "doc.broken_links",
  "file.lines",
] as const);

/** Supported built-in metric identifier. */
export type RatchetBuiltinMetric = (typeof RATCHET_BUILTIN_METRICS.values)[number];

/** Simple built-in metrics that take no path globs. */
export type RatchetSimpleBuiltinMetric = Exclude<RatchetBuiltinMetric, "file.lines">;

/** Allowed governed transition actions recorded in the baseline file. */
export const RATCHET_TRANSITION_ACTIONS = defineEnum(["relax", "redefine", "remove"] as const);

/** Governed transition action (`"relax"`, `"redefine"`, or `"remove"`). */
export type RatchetTransitionAction = (typeof RATCHET_TRANSITION_ACTIONS.values)[number];

/** Canonical digest format `sha256:<64 lowercase hex>`. */
export const RATCHET_DIGEST_PATTERN = SPEC_DIGEST_PATTERN;

/** Canonical Git tree OID format (40-hex SHA-1 or 64-hex SHA-256). */
export const RATCHET_TREE_OID_PATTERN = SPEC_BLOB_PATTERN;

/** Built-in Vasco metric over specs or docs without path globs. */
export interface RatchetBuiltinSimpleSource {
  /** Discriminator selecting a Vasco built-in snapshot metric. */
  readonly kind: "builtin";
  /** Built-in spec or doc metric identifier. */
  readonly metric: RatchetSimpleBuiltinMetric;
  readonly paths?: never;
  readonly resultFile?: never;
}

/** Built-in line-count metric over tracked regular files matching POSIX globs. */
export interface RatchetBuiltinFileLinesSource {
  /** Discriminator selecting a Vasco built-in snapshot metric. */
  readonly kind: "builtin";
  /** Built-in tracked-file line-count metric identifier. */
  readonly metric: "file.lines";
  /** Non-empty unique list of clean repo-relative POSIX globs (area-glob grammar). */
  readonly paths: readonly string[];
  readonly resultFile?: never;
}

/** External metric read from a tree-bound JSON result emitted by a project gate. */
export interface RatchetExternalSource {
  /** Discriminator selecting an external tree-bound result file (never executes commands). */
  readonly kind: "external";
  /** Clean repo-relative POSIX path to the external gate result JSON outside `.git`. */
  readonly resultFile: string;
  /** Non-empty single-line metric key inside the external result file's `metrics` map. */
  readonly metric: string;
  readonly paths?: never;
}

/** Closed union of supported deterministic ratchet metric sources. */
export type RatchetSource =
  | RatchetBuiltinSimpleSource
  | RatchetBuiltinFileLinesSource
  | RatchetExternalSource;

/** Declaration of one monotonic improvement ratchet under `ratchets.<id>`. */
export interface RatchetDefinition {
  /** Improvement direction: `"lower"` requires `measured <= bound`; `"higher"` requires `measured >= bound`. */
  readonly direction: RatchetDirection;
  /** Optional non-empty single-line human description (excluded from `definitionDigest`). */
  readonly description?: string;
  /** Deterministic metric source (Vasco built-in or external tree-bound JSON). */
  readonly source: RatchetSource;
}

/**
 * Optional repository-root ratchet manifest at `vasco.ratchets.ts`.
 * Parsed inertly as pure literal data; never executes project commands.
 */
export interface RatchetConfig {
  /** Schema version; must be literal 1. */
  readonly version: 1;
  /** Clean repo-relative POSIX JSON path for Git-tracked baselines outside `.git` and `specs/changes/`. */
  readonly baseline: string;
  /** Non-empty map of ratchet declarations keyed by lowercase kebab-case identifiers. */
  readonly ratchets: Readonly<Record<string, RatchetDefinition>>;
}

/**
 * Explicit human approval receipt for one governed ratchet transition
 * (`"relax"`, `"redefine"`, or `"remove"`), stored in the baseline file.
 */
export interface RatchetTransitionRecord {
  /** Lowercase kebab-case ratchet identifier affected by this transition. */
  readonly ratchet: string;
  /** Governed transition action (`"relax"`, `"redefine"`, or `"remove"`). */
  readonly action: RatchetTransitionAction;
  /** Previous accepted numeric bound from the comparison base. */
  readonly oldBound: number;
  /** New numeric bound in the candidate baseline, or `null` iff `action === "remove"`. */
  readonly newBound: number | null;
  /** Canonical `definitionDigest` from the comparison base. */
  readonly oldDefinitionDigest: string;
  /** Canonical `definitionDigest` in the candidate manifest, or `null` iff `action === "remove"`. */
  readonly newDefinitionDigest: string | null;
  /** Canonical `transitionDigest` binding the transition tuple (`sha256:<64 hex>`). */
  readonly transitionDigest: string;
  /** Non-empty single-line human rationale for this governed transition. */
  readonly reason: string;
  /** Approval timestamp in RFC 3339 UTC. */
  readonly at: string;
  /** Non-empty single-line human approver identity; never a credential. */
  readonly by: string;
}

/**
 * Git-tracked JSON baseline file referenced by `RatchetConfig.baseline`.
 * Enforces 1-to-1 parity between `baselines` and declared `ratchets`.
 */
export interface RatchetBaselineFile {
  /** Schema version; must be literal 1. */
  readonly version: 1;
  /** Finite numeric bounds keyed 1-to-1 by declared ratchet IDs (no NaN, Infinity, or -0). */
  readonly baselines: Readonly<Record<string, number>>;
  /** Optional append-only log of explicit human-approved governed transitions. */
  readonly transitions?: readonly RatchetTransitionRecord[];
}

/**
 * Tree-bound JSON metric output produced by an external project gate.
 * Vasco verifies `tree` matches the evaluated Git snapshot OID before reading `metrics`.
 */
export interface RatchetExternalResultFile {
  /** Schema version; must be literal 1. */
  readonly version: 1;
  /** Exact 40- or 64-lowercase-hex Git tree OID of the measured snapshot. */
  readonly tree: string;
  /** Map from non-empty single-line metric keys to finite numeric measurements. */
  readonly metrics: Readonly<Record<string, number>>;
}

/**
 * Declare deterministic monotonic improvement ratchets in `vasco.ratchets.ts`.
 *
 * @example
 * ```ts
 * import { defineRatchets } from "vasco/dsl";
 * export default defineRatchets({
 *   version: 1,
 *   baseline: "ratchets.baseline.json",
 *   ratchets: {
 *     "unverified-reqs": {
 *       direction: "lower",
 *       description: "Keep unverified Living Spec requirements shrinking",
 *       source: { kind: "builtin", metric: "spec.unverified_requirements" },
 *     },
 *   },
 * });
 * ```
 */
export function defineRatchets(config: RatchetConfig): RatchetConfig {
  return deepFreeze(config);
}

const CONFIG_KEYS = ["version", "baseline", "ratchets"] as const;
const DEFINITION_KEYS = ["direction", "description", "source"] as const;
const BUILTIN_SIMPLE_KEYS = ["kind", "metric"] as const;
const BUILTIN_FILE_LINES_KEYS = ["kind", "metric", "paths"] as const;
const EXTERNAL_SOURCE_KEYS = ["kind", "resultFile", "metric"] as const;
const BASELINE_KEYS = ["version", "baselines", "transitions"] as const;
const TRANSITION_KEYS = [
  "ratchet",
  "action",
  "oldBound",
  "newBound",
  "oldDefinitionDigest",
  "newDefinitionDigest",
  "transitionDigest",
  "reason",
  "at",
  "by",
] as const;
const EXTERNAL_RESULT_KEYS = ["version", "tree", "metrics"] as const;

function hasControl(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code === 127 || code < 32) return true;
  }
  return false;
}

function isSingleLine(value: JsonValue | undefined): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    !hasControl(value) &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}

/** Reports whether `value` is a valid ratchet numeric bound (finite JSON number, never `-0`). */
export function isRatchetBound(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
}

function isFiniteJsonNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function invalid(
  diagnostics: Diagnostic[],
  file: string,
  field: string,
  expected: string,
  code = "INVALID_RATCHET_FIELD",
  message = "Invalid ratchet contract field.",
): void {
  diagnostics.push(
    createDiagnostic({
      code,
      file,
      field,
      message,
      expected,
      fix: `Set \`${field}\` to ${expected}.`,
    }),
  );
}

/** Serialize plain JSON values with lexicographically sorted object keys. */
export function canonicalRatchetJson(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalRatchetJson(entry)).join(",")}]`;
  }
  const record = value as Readonly<Record<string, JsonValue>>;
  const keys = Object.keys(record).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalRatchetJson(record[key] as JsonValue)}`)
    .join(",")}}`;
}

function canonicalSource(source: RatchetSource): JsonValue {
  if (source.kind === "external") {
    return {
      kind: "external",
      metric: source.metric,
      resultFile: source.resultFile,
    };
  }
  if (source.metric === "file.lines") {
    return {
      kind: "builtin",
      metric: "file.lines",
      paths: [...source.paths].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    };
  }
  return {
    kind: "builtin",
    metric: source.metric,
  };
}

/**
 * Compute canonical `definitionDigest` for a ratchet declaration.
 * Covers `id`, `direction`, and normalized `source` (sorted `paths`, excluding `description`).
 */
export function ratchetDefinitionDigest(
  id: string,
  definition: Pick<RatchetDefinition, "direction" | "source">,
): string {
  const payload = canonicalRatchetJson({
    id,
    direction: definition.direction,
    source: canonicalSource(definition.source),
  });
  const hex = createHash("sha256").update("vasco-ratchet-def-v1\0").update(payload).digest("hex");
  return `sha256:${hex}`;
}

/**
 * Compute canonical `transitionDigest` binding a governed transition tuple.
 */
export function ratchetTransitionDigest(
  input: Pick<
    RatchetTransitionRecord,
    "ratchet" | "action" | "oldBound" | "newBound" | "oldDefinitionDigest" | "newDefinitionDigest"
  >,
): string {
  const payload = canonicalRatchetJson({
    ratchet: input.ratchet,
    action: input.action,
    oldBound: input.oldBound,
    newBound: input.newBound,
    oldDefinitionDigest: input.oldDefinitionDigest,
    newDefinitionDigest: input.newDefinitionDigest,
  });
  const hex = createHash("sha256")
    .update("vasco-ratchet-transition-v1\0")
    .update(payload)
    .digest("hex");
  return `sha256:${hex}`;
}

function validateSource(
  value: JsonValue | undefined,
  file: string,
  field: string,
  diagnostics: Diagnostic[],
): void {
  if (!isPlainObject(value)) {
    invalid(diagnostics, file, field, 'a closed source object with kind "builtin" or "external"');
    return;
  }
  const kind = value.kind;
  if (kind === "builtin") {
    const metric = value.metric;
    if (!RATCHET_BUILTIN_METRICS.is(metric)) {
      const suggestion =
        typeof metric === "string" ? didYouMean(metric, RATCHET_BUILTIN_METRICS.values) : undefined;
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_ENUM",
          file,
          field: `${field}.metric`,
          message: "Unknown built-in ratchet metric.",
          expected: RATCHET_BUILTIN_METRICS.expected,
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix: `Set \`${field}.metric\` to ${RATCHET_BUILTIN_METRICS.expected}.`,
        }),
      );
      return;
    }
    if (metric === "file.lines") {
      diagnostics.push(...validateClosedObject(value, BUILTIN_FILE_LINES_KEYS, file, field));
      if (!Array.isArray(value.paths) || value.paths.length === 0) {
        invalid(
          diagnostics,
          file,
          `${field}.paths`,
          "a non-empty array of unique clean repo-relative POSIX globs",
        );
        return;
      }
      const seen = new Set<string>();
      for (const [i, entry] of value.paths.entries()) {
        if (!isSpecRepoPath(entry, true)) {
          invalid(diagnostics, file, `${field}.paths[${i}]`, "a clean repo-relative POSIX glob");
        } else {
          if (seen.has(entry)) {
            invalid(diagnostics, file, `${field}.paths[${i}]`, "a unique glob", "DUPLICATE_VALUE");
          }
          seen.add(entry);
        }
      }
    } else {
      diagnostics.push(...validateClosedObject(value, BUILTIN_SIMPLE_KEYS, file, field));
    }
    return;
  }
  if (kind === "external") {
    diagnostics.push(...validateClosedObject(value, EXTERNAL_SOURCE_KEYS, file, field));
    if (!isSpecRepoPath(value.resultFile)) {
      invalid(
        diagnostics,
        file,
        `${field}.resultFile`,
        "a clean repo-relative POSIX path outside .git",
      );
    }
    if (!isSingleLine(value.metric)) {
      invalid(diagnostics, file, `${field}.metric`, "a non-empty single-line metric key");
    }
    return;
  }
  const suggestion =
    typeof kind === "string" ? didYouMean(kind, ["builtin", "external"]) : undefined;
  diagnostics.push(
    createDiagnostic({
      code: "INVALID_ENUM",
      file,
      field: `${field}.kind`,
      message: "Invalid ratchet source kind.",
      expected: 'one of ["builtin", "external"]',
      ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
      fix: `Set \`${field}.kind\` to "builtin" or "external".`,
    }),
  );
}

/** Validate a declarative `vasco.ratchets.ts` manifest (including every nested closed object). */
export function validateRatchetConfig(value: JsonValue, file: string): readonly Diagnostic[] {
  const diagnostics = [...assertPlainJson(value, file)];
  if (diagnostics.length > 0) return diagnostics;
  diagnostics.push(...validateClosedObject(value, CONFIG_KEYS, file));
  if (!isPlainObject(value)) return diagnostics;

  if (value.version !== 1) invalid(diagnostics, file, "version", "literal 1", "INVALID_VERSION");
  if (
    !isSpecRepoPath(value.baseline) ||
    !value.baseline.endsWith(".json") ||
    isSpecChangePath(value.baseline)
  ) {
    invalid(
      diagnostics,
      file,
      "baseline",
      "a clean repo-relative POSIX .json path outside .git and specs/changes/",
    );
  }
  if (!isPlainObject(value.ratchets) || Object.keys(value.ratchets).length === 0) {
    invalid(
      diagnostics,
      file,
      "ratchets",
      "a non-empty object keyed by lowercase kebab-case ratchet IDs",
    );
    return diagnostics;
  }
  for (const [id, entry] of Object.entries(value.ratchets)) {
    if (!isProjectName(id)) {
      invalid(
        diagnostics,
        file,
        "ratchets",
        "lowercase kebab-case identifiers matching /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/",
      );
      continue;
    }
    const field = `ratchets.${id}`;
    diagnostics.push(...validateClosedObject(entry, DEFINITION_KEYS, file, field));
    if (!isPlainObject(entry)) continue;
    if (!RATCHET_DIRECTIONS.is(entry.direction)) {
      const suggestion =
        typeof entry.direction === "string"
          ? didYouMean(entry.direction, RATCHET_DIRECTIONS.values)
          : undefined;
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_ENUM",
          file,
          field: `${field}.direction`,
          message: "Invalid ratchet direction.",
          expected: RATCHET_DIRECTIONS.expected,
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix: `Set \`${field}.direction\` to ${RATCHET_DIRECTIONS.expected}.`,
        }),
      );
    }
    if (entry.description !== undefined && !isSingleLine(entry.description)) {
      invalid(diagnostics, file, `${field}.description`, "a non-empty single-line string");
    }
    validateSource(entry.source, file, `${field}.source`, diagnostics);
  }
  return diagnostics;
}

function validateTransitionRecord(
  value: JsonValue,
  file: string,
  field: string,
  diagnostics: Diagnostic[],
): void {
  diagnostics.push(...validateClosedObject(value, TRANSITION_KEYS, file, field));
  if (!isPlainObject(value)) return;

  let digestInputsValid = true;
  if (!isProjectName(value.ratchet)) {
    invalid(diagnostics, file, `${field}.ratchet`, "a lowercase kebab-case ratchet ID");
    digestInputsValid = false;
  }
  if (!RATCHET_TRANSITION_ACTIONS.is(value.action)) {
    const suggestion =
      typeof value.action === "string"
        ? didYouMean(value.action, RATCHET_TRANSITION_ACTIONS.values)
        : undefined;
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_ENUM",
        file,
        field: `${field}.action`,
        message: "Invalid ratchet transition action.",
        expected: RATCHET_TRANSITION_ACTIONS.expected,
        ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
        fix: `Set \`${field}.action\` to ${RATCHET_TRANSITION_ACTIONS.expected}.`,
      }),
    );
    digestInputsValid = false;
  }
  if (!isRatchetBound(value.oldBound)) {
    invalid(diagnostics, file, `${field}.oldBound`, "a finite JSON number (not -0)");
    digestInputsValid = false;
  }
  if (
    typeof value.oldDefinitionDigest !== "string" ||
    !RATCHET_DIGEST_PATTERN.test(value.oldDefinitionDigest)
  ) {
    invalid(diagnostics, file, `${field}.oldDefinitionDigest`, "sha256:<64 lowercase hex>");
    digestInputsValid = false;
  }
  if (value.action === "remove") {
    if (value.newBound !== null) {
      invalid(diagnostics, file, `${field}.newBound`, "null for remove transitions");
      digestInputsValid = false;
    }
    if (value.newDefinitionDigest !== null) {
      invalid(diagnostics, file, `${field}.newDefinitionDigest`, "null for remove transitions");
      digestInputsValid = false;
    }
  } else if (RATCHET_TRANSITION_ACTIONS.is(value.action)) {
    if (!isRatchetBound(value.newBound)) {
      invalid(diagnostics, file, `${field}.newBound`, "a finite JSON number (not -0)");
      digestInputsValid = false;
    }
    if (
      typeof value.newDefinitionDigest !== "string" ||
      !RATCHET_DIGEST_PATTERN.test(value.newDefinitionDigest)
    ) {
      invalid(diagnostics, file, `${field}.newDefinitionDigest`, "sha256:<64 lowercase hex>");
      digestInputsValid = false;
    }
  }
  if (
    typeof value.transitionDigest !== "string" ||
    !RATCHET_DIGEST_PATTERN.test(value.transitionDigest)
  ) {
    invalid(diagnostics, file, `${field}.transitionDigest`, "sha256:<64 lowercase hex>");
  } else if (digestInputsValid) {
    const expectedDigest = ratchetTransitionDigest({
      ratchet: value.ratchet as string,
      action: value.action as RatchetTransitionAction,
      oldBound: value.oldBound as number,
      newBound: value.newBound as number | null,
      oldDefinitionDigest: value.oldDefinitionDigest as string,
      newDefinitionDigest: value.newDefinitionDigest as string | null,
    });
    if (value.transitionDigest !== expectedDigest) {
      diagnostics.push(
        createDiagnostic({
          code: "RATCHET_TRANSITION_DIGEST_MISMATCH",
          file,
          field: `${field}.transitionDigest`,
          message: "Transition record digest does not match its canonical fields.",
          got: value.transitionDigest,
          expected: expectedDigest,
          fix: "Approve the transition explicitly with `vasco ratchet approve` using the exact computed transition digest.",
        }),
      );
    }
  }
  if (!isSingleLine(value.reason)) {
    invalid(diagnostics, file, `${field}.reason`, "a non-empty single-line reason");
  }
  if (!isSpecTimestamp(value.at)) {
    invalid(diagnostics, file, `${field}.at`, "an RFC 3339 UTC timestamp");
  }
  if (!isSingleLine(value.by)) {
    invalid(diagnostics, file, `${field}.by`, "a non-empty single-line identity");
  }
}

/**
 * Validate a Git-tracked ratchet baseline JSON document.
 * When `config` is supplied, enforces exact 1-to-1 parity between `baselines` and `config.ratchets`.
 */
export function validateRatchetBaseline(
  value: JsonValue,
  file: string,
  config?: RatchetConfig,
): readonly Diagnostic[] {
  const diagnostics = [...assertPlainJson(value, file)];
  if (diagnostics.length > 0) return diagnostics;
  diagnostics.push(...validateClosedObject(value, BASELINE_KEYS, file));
  if (!isPlainObject(value)) return diagnostics;

  if (value.version !== 1) invalid(diagnostics, file, "version", "literal 1", "INVALID_VERSION");
  if (!isPlainObject(value.baselines)) {
    invalid(diagnostics, file, "baselines", "an object mapping ratchet IDs to finite JSON numbers");
  } else {
    for (const [id, bound] of Object.entries(value.baselines)) {
      if (!isProjectName(id)) {
        invalid(diagnostics, file, "baselines", "lowercase kebab-case ratchet IDs");
      } else if (!isRatchetBound(bound)) {
        invalid(diagnostics, file, `baselines.${id}`, "a finite JSON number (not -0)");
      }
    }
    if (config !== undefined) {
      const declared = Object.keys(config.ratchets).toSorted();
      const recorded = Object.keys(value.baselines).toSorted();
      const recordedSet = new Set(recorded);
      const declaredSet = new Set(declared);
      for (const id of declared) {
        if (!recordedSet.has(id)) {
          diagnostics.push(
            createDiagnostic({
              code: "RATCHET_BASELINE_MISSING",
              file,
              field: `baselines.${id}`,
              message: `Declared ratchet ${JSON.stringify(id)} is missing from the baseline file.`,
              fix: `Add a finite numeric baseline for ${JSON.stringify(id)} to ${file}.`,
            }),
          );
        }
      }
      for (const id of recorded) {
        if (!declaredSet.has(id)) {
          diagnostics.push(
            createDiagnostic({
              code: "RATCHET_BASELINE_ORPHAN",
              file,
              field: `baselines.${id}`,
              message: `Baseline entry ${JSON.stringify(id)} has no matching ratchet in ${RATCHET_MANIFEST_PATH}.`,
              fix: `Remove ${JSON.stringify(id)} from ${file} or declare it in ${RATCHET_MANIFEST_PATH}.`,
            }),
          );
        }
      }
    }
  }
  if (value.transitions !== undefined) {
    if (!Array.isArray(value.transitions)) {
      invalid(diagnostics, file, "transitions", "an array of transition records");
    } else {
      for (const [i, entry] of value.transitions.entries()) {
        validateTransitionRecord(entry, file, `transitions[${i}]`, diagnostics);
      }
    }
  }
  return diagnostics;
}

/** Validate an external tree-bound metric result JSON file. */
export function validateExternalRatchetResult(
  value: JsonValue,
  file: string,
): readonly Diagnostic[] {
  const diagnostics = [...assertPlainJson(value, file)];
  if (diagnostics.length > 0) return diagnostics;
  diagnostics.push(...validateClosedObject(value, EXTERNAL_RESULT_KEYS, file));
  if (!isPlainObject(value)) return diagnostics;

  if (value.version !== 1) invalid(diagnostics, file, "version", "literal 1", "INVALID_VERSION");
  if (typeof value.tree !== "string" || !RATCHET_TREE_OID_PATTERN.test(value.tree)) {
    invalid(diagnostics, file, "tree", "a 40- or 64-lowercase-hex Git tree OID");
  }
  if (!isPlainObject(value.metrics)) {
    invalid(diagnostics, file, "metrics", "an object mapping metric keys to finite JSON numbers");
  } else {
    for (const [key, num] of Object.entries(value.metrics)) {
      if (!isSingleLine(key)) {
        invalid(diagnostics, file, "metrics", "non-empty single-line metric keys");
      } else if (!isFiniteJsonNumber(num)) {
        invalid(diagnostics, file, `metrics.${key}`, "a finite JSON number");
      }
    }
  }
  return diagnostics;
}
