// Static SDD contracts. Kept separate from WorkspaceConfig.

import { createDiagnostic, didYouMean, type Diagnostic } from "./diagnostics.ts";
import {
  assertPlainJson,
  deepFreeze,
  defineEnum,
  isPlainObject,
  isProjectName,
  isRelativePosixPath,
  validateClosedObject,
  type JsonValue,
} from "./schema.ts";

/** Built-in change natures; product modules (including UI) belong in areas instead. */
export const BUILTIN_SPEC_KINDS = defineEnum([
  "feature",
  "bug",
  "architecture",
  "ops",
  "other",
] as const);

/** Built-in kind identifier; SpecConfig may register additional kinds. */
export type BuiltinSpecKind = (typeof BUILTIN_SPEC_KINDS.values)[number];

/** Lowercase prefixed Crockford Base32 IDs (six symbols, no i/l/o/u). */
export const SPEC_CHANGE_ID_PATTERN = /^chg-[0-9a-hjkmnp-tv-z]{6}$/;
export const SPEC_REQUIREMENT_ID_PATTERN = /^req-[0-9a-hjkmnp-tv-z]{6}$/;
export const SPEC_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
export const SPEC_BLOB_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * An area maps product modules to their owning Living Specs.
 * Register under `areas.<lowercase-kebab-name>` in specs/vasco-spec.ts.
 */
export interface SpecAreaConfig {
  /**
   * Source path globs, relative to the repo root (e.g. `src/ui/**`).
   * Never use absolute paths, parent traversal or external symlinks.
   */
  readonly paths: readonly string[];
  /**
   * Repo-relative Living Spec files or directories (e.g. `specs/ui/`, `docs/requirements.md`).
   * Never point at active changes or archives.
   */
  readonly specs: readonly string[];
  /** Whether multi-file source changes in this area should have a spec (default: false). */
  readonly requireSpec?: boolean;
}

/** Kind registration or built-in override under `kinds.<name>` in specs/vasco-spec.ts. */
export interface SpecKindConfig {
  /** Repo-relative Markdown template file for new changes; never a command or external path. */
  readonly template: string;
  /** Whether close requires user approval of the canonical digest (default: true). */
  readonly requireApproval?: boolean;
  /** Whether close requires an integrated Living Spec delta (default: true for feature/architecture). */
  readonly requireLivingSpecDelta?: boolean;
}

/** L1 warning thresholds for each Living Spec, not for transient execution logs. */
export interface SpecBloatLimits {
  /** Maximum lines per Living Spec (positive integer, default: 300). */
  readonly maxLines?: number;
  /** Maximum normative requirements per Living Spec (positive integer, default: 25). */
  readonly maxReqs?: number;
}

/**
 * Optional repository-level config at specs/vasco-spec.ts.
 * Never add a spec field to vasco.config.ts or mirror runtime state here.
 */
export interface SpecConfig {
  /** Schema version; must be literal 1. */
  readonly version: 1;
  /** Spec visibility classification ("public" or "private"); never put credentials in specs. */
  readonly visibility?: "public" | "private";
  /** Area registrations keyed by lowercase kebab-case identifier. */
  readonly areas?: Readonly<Record<string, SpecAreaConfig>>;
  /** Custom kinds and built-in overrides, keyed by lowercase kebab-case identifier. */
  readonly kinds?: Readonly<Record<string, SpecKindConfig>>;
  /** Optional overrides to positive-integer Living Spec warning thresholds. */
  readonly bloatLimits?: SpecBloatLimits;
  /** Optional document hygiene exemptions by clean repo-relative area-style glob; never bypass other checks. */
  readonly docRules?: { readonly allowHostPaths?: readonly string[] };
}

/** Receipt for one human-reviewed snapshot; never compute a fresh approval on the user's behalf. */
export interface SpecApproval {
  /** Canonical spec digest, `sha256:<64 lowercase hex>`, covering text and governance fields. */
  readonly digest: string;
  /** Git blob OID of exact reviewed Markdown bytes (40 or 64 lowercase hex). */
  readonly blob: string;
  /** Approval time in RFC 3339 UTC (e.g. "2026-12-09T03:00:00Z"). */
  readonly at: string;
  /** Non-empty single-line human identity; never a credential. */
  readonly by: string;
}

/** Durable post-approval amendment intent; this record never re-approves a change. */
export interface SpecAmendment {
  /** Non-empty explanation of why the approved spec needs amendment. */
  readonly reason: string;
  /** Amendment time in RFC 3339 UTC. */
  readonly at: string;
  /** Superseded approval digest, `sha256:<64 lowercase hex>`. */
  readonly priorDigest: string;
}

/**
 * Metadata for specs/changes/chg-<6char>-<slug>/spec.ts.
 * Never store workflow status, task state or secrets; approval state is derived.
 */
export interface SpecChange {
  /** Schema version; must be literal 1. */
  readonly version: 1;
  /** Lowercase chg- plus six Crockford Base32 symbols, matching the package directory. */
  readonly id: string;
  /** Non-empty single-line human-readable change title. */
  readonly title: string;
  /** Built-in or registered custom kind identifier (not an area). */
  readonly kind: string;
  /** Unique lowercase kebab-case areas affected by this change. */
  readonly areas: readonly string[];
  /** Unique repo-relative Living Spec Markdown paths; may be new during Draft but must exist on close. */
  readonly targets: readonly string[];
  /** Creation timestamp in RFC 3339 UTC. */
  readonly created: string;
  /** Unique local change/ADR IDs or project-prefixed references (e.g. "core:chg-ab12cd"). */
  readonly refs?: readonly string[];
  /** Optional human approval receipt; absent until the user approves a particular digest. */
  readonly approved?: SpecApproval;
  /** Append-only amendment intent log; never use an entry as approval. */
  readonly amendments?: readonly SpecAmendment[];
}

/**
 * Declare optional repository spec configuration in specs/vasco-spec.ts.
 *
 * @example
 * ```ts
 * import { defineSpecConfig } from "../schema/vasco-dsl/spec-contracts.ts";
 * export default defineSpecConfig({
 *   version: 1,
 *   areas: { ui: { paths: ["src/ui/**"], specs: ["specs/ui/"] } },
 * });
 * ```
 */
export function defineSpecConfig(config: SpecConfig): SpecConfig {
  return deepFreeze(config);
}

/**
 * Declare durable change metadata in specs/changes/chg-<6char>-<slug>/spec.ts.
 *
 * @example
 * ```ts
 * import { defineSpecChange } from "../../../schema/vasco-dsl/spec-contracts.ts";
 * export default defineSpecChange({
 *   version: 1,
 *   id: "chg-ab12cd",
 *   title: "Add a settings panel",
 *   kind: "feature",
 *   areas: ["ui"],
 *   targets: ["specs/ui/settings.md"],
 *   created: "2026-12-09T03:00:00Z",
 * });
 * ```
 */
export function defineSpecChange(change: SpecChange): SpecChange {
  return deepFreeze(change);
}

const CONFIG_KEYS = ["version", "visibility", "areas", "kinds", "bloatLimits", "docRules"] as const;
const CHANGE_KEYS = [
  "version",
  "id",
  "title",
  "kind",
  "areas",
  "targets",
  "created",
  "refs",
  "approved",
  "amendments",
] as const;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const LOCAL_REF = /^(?:chg-[0-9a-hjkmnp-tv-z]{6}|adr-[a-z0-9]+(?:-[a-z0-9]+)*)$/;

/** Validate the UTC timestamp's syntax and calendar date. */
export function isSpecTimestamp(value: JsonValue | undefined): value is string {
  if (typeof value !== "string" || !UTC_TIMESTAMP.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

/** Clean repo-relative paths, optionally with a trailing directory separator. */
export function isSpecRepoPath(value: JsonValue | undefined, directory = false): value is string {
  if (typeof value !== "string" || hasControl(value) || /[\uD800-\uDFFF]/u.test(value))
    return false;
  const path = directory ? value.replace(/\/$/, "") : value;
  return (
    isRelativePosixPath(path) && !path.split("/").some((part) => part.toLowerCase() === ".git")
  );
}

/** True for active-change and obsolete archive paths, never Living Specs. */
export function isSpecChangePath(path: string): boolean {
  return /^(?:specs\/(?:changes|archive))(?:\/|$)/.test(path);
}

function hasControl(value: string, allowNewlines = false): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (
      code === 127 ||
      (code < 32 && !(allowNewlines && (code === 9 || code === 10 || code === 13)))
    )
      return true;
  }
  return false;
}

function nonBlank(value: JsonValue | undefined): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    !hasControl(value, true) &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}

function singleLine(value: JsonValue | undefined): value is string {
  return nonBlank(value) && !hasControl(value);
}

function matches(value: JsonValue | undefined, pattern: RegExp): boolean {
  return typeof value === "string" && pattern.test(value);
}

function isRef(value: JsonValue | undefined): boolean {
  if (typeof value !== "string") return false;
  const parts = value.split(":");
  if (parts.length === 1) return LOCAL_REF.test(value);
  return parts.length === 2 && isProjectName(parts[0]) && LOCAL_REF.test(parts[1] ?? "");
}

function invalid(
  diagnostics: Diagnostic[],
  file: string,
  field: string,
  expected: string,
  code = "INVALID_SPEC_FIELD",
): void {
  diagnostics.push(
    createDiagnostic({
      code,
      file,
      field,
      message: "Invalid spec contract field.",
      expected,
      fix: `Set \`${field}\` to ${expected}.`,
    }),
  );
}

function checkList(
  diagnostics: Diagnostic[],
  file: string,
  field: string,
  value: JsonValue | undefined,
  valid: (entry: JsonValue) => boolean,
  expected: string,
): void {
  if (!Array.isArray(value)) {
    invalid(diagnostics, file, field, `an array of ${expected}`);
    return;
  }
  const seen = new Set<string>();
  for (const [i, entry] of value.entries()) {
    if (!valid(entry)) {
      invalid(diagnostics, file, `${field}[${i}]`, expected);
    } else if (typeof entry === "string") {
      if (seen.has(entry)) {
        invalid(diagnostics, file, `${field}[${i}]`, "a unique entry", "DUPLICATE_VALUE");
      }
      seen.add(entry);
    }
  }
}

function checkBoolean(
  diagnostics: Diagnostic[],
  file: string,
  field: string,
  value: JsonValue | undefined,
): void {
  if (value !== undefined && typeof value !== "boolean")
    invalid(diagnostics, file, field, "a boolean");
}

function checkNamedMap(
  diagnostics: Diagnostic[],
  file: string,
  field: string,
  value: JsonValue | undefined,
  checkEntry: (entry: JsonValue, field: string) => void,
): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    invalid(diagnostics, file, field, "an object keyed by lowercase kebab-case names");
    return;
  }
  for (const [name, entry] of Object.entries(value)) {
    if (!isProjectName(name)) {
      invalid(diagnostics, file, field, "lowercase kebab-case map keys");
    } else if (entry !== undefined) {
      checkEntry(entry, `${field}.${name}`);
    }
  }
}

/** Validate repository spec settings (including every nested closed object). */
export function validateSpecConfig(value: JsonValue, file: string): readonly Diagnostic[] {
  const diagnostics = [...assertPlainJson(value, file)];
  if (diagnostics.length > 0) return diagnostics;
  diagnostics.push(...validateClosedObject(value, CONFIG_KEYS, file));
  if (!isPlainObject(value)) return diagnostics;
  if (value.version !== 1) invalid(diagnostics, file, "version", "literal 1", "INVALID_VERSION");
  if (
    value.visibility !== undefined &&
    value.visibility !== "public" &&
    value.visibility !== "private"
  ) {
    invalid(diagnostics, file, "visibility", '"public" or "private"');
  }
  checkNamedMap(diagnostics, file, "areas", value.areas, (entry, field) => {
    diagnostics.push(
      ...validateClosedObject(entry, ["paths", "specs", "requireSpec"], file, field),
    );
    if (!isPlainObject(entry)) return;
    checkList(
      diagnostics,
      file,
      `${field}.paths`,
      entry.paths,
      (path) => isSpecRepoPath(path, true),
      "repo-relative path globs",
    );
    checkList(
      diagnostics,
      file,
      `${field}.specs`,
      entry.specs,
      (path) => isSpecRepoPath(path, true) && !isSpecChangePath(path),
      "repo-relative Living Spec file or directory paths",
    );
    checkBoolean(diagnostics, file, `${field}.requireSpec`, entry.requireSpec);
  });
  checkNamedMap(diagnostics, file, "kinds", value.kinds, (entry, field) => {
    diagnostics.push(
      ...validateClosedObject(
        entry,
        ["template", "requireApproval", "requireLivingSpecDelta"],
        file,
        field,
      ),
    );
    if (!isPlainObject(entry)) return;
    if (
      !isSpecRepoPath(entry.template) ||
      !entry.template.endsWith(".md") ||
      isSpecChangePath(entry.template)
    ) {
      invalid(diagnostics, file, `${field}.template`, "a repo-relative Markdown template path");
    }
    checkBoolean(diagnostics, file, `${field}.requireApproval`, entry.requireApproval);
    checkBoolean(
      diagnostics,
      file,
      `${field}.requireLivingSpecDelta`,
      entry.requireLivingSpecDelta,
    );
  });
  if (value.docRules !== undefined) {
    diagnostics.push(...validateClosedObject(value.docRules, ["allowHostPaths"], file, "docRules"));
    if (isPlainObject(value.docRules) && value.docRules.allowHostPaths !== undefined)
      checkList(
        diagnostics,
        file,
        "docRules.allowHostPaths",
        value.docRules.allowHostPaths,
        (path) => isSpecRepoPath(path, true),
        "repo-relative path globs",
      );
  }
  if (value.bloatLimits !== undefined) {
    diagnostics.push(
      ...validateClosedObject(value.bloatLimits, ["maxLines", "maxReqs"], file, "bloatLimits"),
    );
    if (isPlainObject(value.bloatLimits)) {
      for (const key of ["maxLines", "maxReqs"] as const) {
        const limit = value.bloatLimits[key];
        if (
          limit !== undefined &&
          (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0)
        ) {
          invalid(diagnostics, file, `bloatLimits.${key}`, "a positive safe integer");
        }
      }
    }
  }
  return diagnostics;
}

function validateApproval(value: JsonValue, file: string, diagnostics: Diagnostic[]): void {
  diagnostics.push(
    ...validateClosedObject(value, ["digest", "blob", "at", "by"], file, "approved"),
  );
  if (!isPlainObject(value)) return;
  if (!matches(value.digest, SPEC_DIGEST_PATTERN))
    invalid(diagnostics, file, "approved.digest", "sha256:<64 lowercase hex>");
  if (!matches(value.blob, SPEC_BLOB_PATTERN))
    invalid(diagnostics, file, "approved.blob", "a 40- or 64-hex Git blob OID");
  if (!isSpecTimestamp(value.at))
    invalid(diagnostics, file, "approved.at", "an RFC 3339 UTC timestamp");
  if (!singleLine(value.by))
    invalid(diagnostics, file, "approved.by", "a non-empty single-line identity");
}

function validateAmendments(value: JsonValue, file: string, diagnostics: Diagnostic[]): void {
  if (!Array.isArray(value)) {
    invalid(diagnostics, file, "amendments", "an array of amendment records");
    return;
  }
  for (const [i, entry] of value.entries()) {
    const field = `amendments[${i}]`;
    diagnostics.push(...validateClosedObject(entry, ["reason", "at", "priorDigest"], file, field));
    if (!isPlainObject(entry)) continue;
    if (!nonBlank(entry.reason))
      invalid(diagnostics, file, `${field}.reason`, "a non-empty reason");
    if (!isSpecTimestamp(entry.at))
      invalid(diagnostics, file, `${field}.at`, "an RFC 3339 UTC timestamp");
    if (!matches(entry.priorDigest, SPEC_DIGEST_PATTERN))
      invalid(diagnostics, file, `${field}.priorDigest`, "sha256:<64 lowercase hex>");
  }
}

/** Validate change metadata against its directory ID and the built-in/custom kind registry. */
export function validateSpecChange(
  value: JsonValue,
  file: string,
  expectedId?: string,
  config?: SpecConfig,
): readonly Diagnostic[] {
  const diagnostics = [...assertPlainJson(value, file)];
  if (diagnostics.length > 0) return diagnostics;
  diagnostics.push(...validateClosedObject(value, CHANGE_KEYS, file));
  if (!isPlainObject(value)) return diagnostics;

  if (value.version !== 1) invalid(diagnostics, file, "version", "literal 1", "INVALID_VERSION");
  if (!matches(value.id, SPEC_CHANGE_ID_PATTERN)) {
    invalid(
      diagnostics,
      file,
      "id",
      "chg- plus six lowercase Crockford Base32 symbols",
      "INVALID_SPEC_ID",
    );
  } else if (expectedId !== undefined && value.id !== expectedId) {
    invalid(diagnostics, file, "id", JSON.stringify(expectedId), "SPEC_ID_MISMATCH");
  }
  if (!singleLine(value.title))
    invalid(diagnostics, file, "title", "a non-empty single-line title");
  const kinds = [...new Set([...BUILTIN_SPEC_KINDS.values, ...Object.keys(config?.kinds ?? {})])];
  if (typeof value.kind !== "string" || !kinds.includes(value.kind)) {
    const suggestion = typeof value.kind === "string" ? didYouMean(value.kind, kinds) : undefined;
    diagnostics.push(
      createDiagnostic({
        code: "INVALID_ENUM",
        file,
        field: "kind",
        message: "Unknown spec change kind.",
        expected: kinds.join(", "),
        ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
        fix: "Use a built-in kind or register a custom kind in specs/vasco-spec.ts.",
      }),
    );
  }
  checkList(
    diagnostics,
    file,
    "areas",
    value.areas,
    isProjectName,
    "lowercase kebab-case area names",
  );
  checkList(
    diagnostics,
    file,
    "targets",
    value.targets,
    (path) => isSpecRepoPath(path) && path.endsWith(".md") && !isSpecChangePath(path),
    "repo-relative Living Spec Markdown paths",
  );
  if (!isSpecTimestamp(value.created))
    invalid(diagnostics, file, "created", "an RFC 3339 UTC timestamp");
  if (value.refs !== undefined)
    checkList(
      diagnostics,
      file,
      "refs",
      value.refs,
      isRef,
      "change/ADR IDs or project-prefixed references",
    );
  if (value.approved !== undefined) validateApproval(value.approved, file, diagnostics);
  if (value.amendments !== undefined) {
    validateAmendments(value.amendments, file, diagnostics);
    if (
      Array.isArray(value.amendments) &&
      value.amendments.length > 0 &&
      value.approved === undefined
    ) {
      invalid(diagnostics, file, "amendments", "amendments only after an approval");
    }
  }
  return diagnostics;
}
