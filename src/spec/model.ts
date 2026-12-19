// Parsed SDD records and the JSON bundle boundary shared by live and pure readers.

import type { Diagnostic } from "../dsl/diagnostics.ts";
import type { SpecChange, SpecConfig } from "../dsl/spec-contracts.ts";

export type DerivedState = "Draft" | "Approved" | "Amended";
export type AnchorKind = "test" | "story" | "check" | "manual";

export interface Anchor {
  readonly kind: AnchorKind;
  /** Payload after the kind prefix (e.g. src/lib.rs::test_name). */
  readonly value: string;
  /** Markdown source location (one-based). */
  readonly path: string;
  readonly line: number;
}

export interface RequirementBlock {
  readonly id: string;
  readonly title: string;
  readonly legacyAlias?: string;
  readonly path: string;
  readonly line: number;
  /** Inclusive last line of the requirement block, excluding separator blank lines. */
  readonly endLine: number;
  /** Markdown including the heading. */
  readonly markdown: string;
  readonly body: string;
  readonly anchors: readonly Anchor[];
}

export interface Requirement extends RequirementBlock {
  /** Canonical 12-hex SHA-256 prefix (without the sha256: prefix). */
  readonly hash: string;
}

export type DeltaEntry = RequirementBlock &
  (
    | { readonly operation: "ADDED"; readonly baseline?: never }
    | { readonly operation: "MODIFIED" | "REMOVED"; readonly baseline: string }
  );

export interface LivingSpec {
  readonly path: string;
  readonly title: string;
  readonly areas: readonly string[];
  readonly text: string;
  readonly lineCount: number;
  readonly requirements: readonly Requirement[];
  readonly anchors: readonly Anchor[];
}

export interface ChangePackage {
  readonly dir: string;
  readonly markdownPath: string;
  readonly metadataPath: string;
  readonly meta: SpecChange;
  readonly text: string;
  /** Original inert metadata source, retained for snapshot checks. */
  readonly metadataText: string;
  readonly helperImport: string;
  readonly exportName: string;
  readonly deltas: readonly DeltaEntry[];
  readonly anchors: readonly Anchor[];
  readonly digest: string;
  readonly state: DerivedState;
}

export interface SpecIndex {
  readonly config: SpecConfig;
  readonly livingSpecs: readonly LivingSpec[];
  readonly changes: readonly ChangePackage[];
}

export type RefObservation = { readonly ref: string } & (
  | { readonly state: "active"; readonly changeState: DerivedState }
  | { readonly state: "closed"; readonly closingCommit: string }
  | { readonly state: "dropped"; readonly droppingCommit: string }
  | { readonly state: "resolved_adr" | "missing" | "unavailable_locally" | "unchecked" }
);

/** Live, pre-read reference context, not a public bundle field. */
export interface ReferenceEvidence {
  readonly observations: ReadonlyMap<string, RefObservation>;
  readonly workspaceBacklink?: string;
}

export interface ChangeStatus {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly areas: readonly string[];
  readonly targets: readonly string[];
  readonly dir: string;
  readonly path: string;
  readonly state: DerivedState;
  readonly digest: string;
  /** Exact raw Markdown blob OID, provided by the live reader or bundle producer. */
  readonly blobOid?: string;
  readonly touched: boolean;
  readonly refStates?: readonly RefObservation[];
}

export interface AnchorFix {
  readonly path: string;
  readonly line: number;
  readonly from: string;
  readonly to: string;
}

/** Pre-verified area coverage from a live range inspection. This is
 * evaluator context, not an additional field of the public JSON bundle. */
export interface RangeAreaEvidence {
  readonly closedChanges: readonly Pick<SpecChange, "areas" | "targets">[];
  readonly syncedSpecPaths: readonly string[];
  /** Living Spec paths with normative requirement deltas in the net range. */
  readonly changedSpecPaths?: readonly string[];
}

/**
 * JSON-serializable, pre-read input. Keys are repo-relative POSIX file paths;
 * values are strictly decoded UTF-8, including any original BOM.
 *
 * - files: working-tree spec config, Living Specs, active packages and source
 *   files needed to resolve anchors (including justfile).
 * - headFiles: committed snapshot of Living Specs, not working-tree copies.
 *   Omit only when no baseline evidence is available; an empty map explicitly
 *   represents an empty/unborn HEAD.
 * - closedChanges: IDs discovered through structured Vasco-Closed trailers.
 * - workspaceRefs: when in a workspace or registered child checkout, reference IDs by project.
 *   Omit in standalone worktrees (cross-repo refs then produce warnings).
 * - blobOids: optional exact Markdown blob IDs from the bundle producer.
 * - touchedPaths: changes relative to the requested base and/or working tree.
 * - now: opt-in RFC 3339 UTC timestamp for deterministic stale warnings.
 *
 * No field is interpreted as a host path, command, or executable module.
 */
export interface SpecBundle {
  readonly files: Readonly<Record<string, string>>;
  readonly headFiles?: Readonly<Record<string, string>>;
  readonly closedChanges?: readonly string[];
  readonly droppedChanges?: readonly string[];
  readonly workspaceRefs?: Readonly<Record<string, readonly string[]>>;
  readonly blobOids?: Readonly<Record<string, string>>;
  /** Optional configured CI target names, supplied as data, never commands. */
  readonly checkTargets?: readonly string[];
  readonly touchedPaths?: readonly string[];
  readonly now?: string;
}

export interface EvalBundleResult {
  readonly index: SpecIndex;
  readonly status: readonly ChangeStatus[];
  readonly diagnostics: readonly Diagnostic[];
  readonly digests: Readonly<Record<string, string>>;
  readonly anchorFixes: readonly AnchorFix[];
}
