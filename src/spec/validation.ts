// Pure SDD validation shared by check, close and pure bundle evaluation.
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import type {
  SpecBundle,
  SpecIndex,
  ChangePackage,
  Requirement,
  DeltaEntry,
  LivingSpec,
  AnchorFix,
  RangeAreaEvidence,
  ReferenceEvidence,
} from "./model.ts";
import { normalizeSpecMarkdown } from "./digest.ts";
import { validateAnchors } from "./anchors.ts";
import { markdownLines } from "./markdown.ts";
import { isLivingSpecPath, matchSpecGlob, pathWithin, SPEC_CONFIG_PATH } from "./paths.ts";

export type RequirementsById = ReadonlyMap<string, readonly Requirement[]>;

export function requirementsById(specs: readonly LivingSpec[]): RequirementsById {
  const byId = new Map<string, Requirement[]>();
  for (const spec of specs) {
    for (const requirement of spec.requirements) {
      const existing = byId.get(requirement.id);
      if (existing === undefined) byId.set(requirement.id, [requirement]);
      else existing.push(requirement);
    }
  }
  return byId;
}

function deltaIssue(
  change: ChangePackage,
  delta: DeltaEntry,
  code: string,
  message: string,
  fix: string,
): Diagnostic {
  return createDiagnostic({
    code,
    file: change.markdownPath,
    field: `line ${delta.line}`,
    message,
    fix,
  });
}

export function deltaLivingMarkdown(delta: DeltaEntry, prior?: Requirement): string {
  const alias = delta.legacyAlias ?? prior?.legacyAlias;
  return `### ${delta.id}${alias === undefined ? "" : ` (${alias})`}: ${delta.title}\n${delta.body}`;
}

export function sameRequirement(a: Requirement, b: Requirement): boolean {
  return (
    a.path === b.path && normalizeSpecMarkdown(a.markdown) === normalizeSpecMarkdown(b.markdown)
  );
}

/** Compare parsed normative content, allowing equivalent heading decoration. */
export function deltaIntegrated(
  change: ChangePackage,
  delta: DeltaEntry,
  live: readonly Requirement[],
  prior?: Requirement,
): boolean {
  if (delta.operation === "REMOVED") return live.length === 0;
  const requirement = live.length === 1 ? live[0] : undefined;
  return (
    requirement !== undefined &&
    change.meta.targets.includes(requirement.path) &&
    (prior === undefined || requirement.path === prior.path) &&
    requirement.title === delta.title &&
    requirement.legacyAlias === (delta.legacyAlias ?? prior?.legacyAlias) &&
    normalizeSpecMarkdown(requirement.body) === normalizeSpecMarkdown(delta.body)
  );
}

function validateDelta(
  change: ChangePackage,
  delta: DeltaEntry,
  live: readonly Requirement[],
  head: readonly Requirement[],
  hasHead: boolean,
): readonly Diagnostic[] {
  const issue = (code: string, message: string, fix: string) =>
    deltaIssue(change, delta, code, message, fix);
  if (delta.operation === "ADDED") {
    // An ADDED ID may already be integrated in the working tree, but only
    // if absent from HEAD and exactly represented in a declared target.
    if (
      head.length > 0 ||
      (live.length > 0 && (!hasHead || !deltaIntegrated(change, delta, live)))
    ) {
      return [
        issue(
          "DUPLICATE_REQUIREMENT_ID",
          `ADDED ${delta.id} already exists in a Living Spec.`,
          "Use a new req- ID, or initialize a MODIFIED delta from HEAD.",
        ),
      ];
    }
    return [];
  }
  if (!hasHead || head.length !== 1 || head[0] === undefined) {
    return [
      issue(
        "MISSING_BASELINE",
        `Expected one committed HEAD requirement for ${delta.id}, found ${head.length}.`,
        "Read the current HEAD Living Spec and re-draft or initialize the delta from its unique baseline.",
      ),
    ];
  }
  const prior = head[0];
  if (prior.hash !== delta.baseline) {
    return [
      issue(
        "BASELINE_MISMATCH",
        `${delta.id}: baseline sha256:${delta.baseline} does not match HEAD sha256:${prior.hash}.`,
        "Reconcile the change with the committed Living Spec before updating its baseline and seeking approval.",
      ),
    ];
  }
  if (!change.meta.targets.includes(prior.path)) {
    return [
      issue(
        "DELTA_TARGET_MISSING",
        `The baseline for ${delta.id} is in ${prior.path}, not a declared target.`,
        "Add the baseline Living Spec path to spec.ts targets.",
      ),
    ];
  }
  if (
    deltaIntegrated(change, delta, live, prior) ||
    (live.length === 1 && live[0] !== undefined && sameRequirement(live[0], prior))
  ) {
    return [];
  }
  return [
    issue(
      "DELTA_INTEGRATION_CONFLICT",
      `Working-tree requirement ${delta.id} is neither its HEAD baseline nor the declared integrated delta.`,
      "Reconcile the local Living Spec edits with the delta; do not overwrite unrelated changes.",
    ),
  ];
}

function localRefExists(ref: string, index: SpecIndex, closed: ReadonlySet<string>): boolean {
  if (ref.startsWith("chg-")) {
    // Active changes take precedence; closing an upstream change does not break references.
    return index.changes.some((change) => change.meta.id === ref) || closed.has(ref);
  }
  return index.livingSpecs.some((spec) => {
    const basename = spec.path.split("/").at(-1)?.replace(/\.md$/, "");
    return basename === ref || basename?.startsWith(ref + "-") === true;
  });
}

function validateRefs(
  change: ChangePackage,
  index: SpecIndex,
  bundle: SpecBundle,
  closed: ReadonlySet<string>,
  dropped: ReadonlySet<string>,
  refs?: ReferenceEvidence,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [i, ref] of (change.meta.refs ?? []).entries()) {
    const parts = ref.split(":");
    if (parts.length === 1) {
      if (localRefExists(ref, index, closed)) continue;
      if (dropped.has(ref)) {
        diagnostics.push(
          createDiagnostic({
            code: "DROPPED_SPEC_REF",
            file: change.metadataPath,
            field: `refs[${i}]`,
            message: `Reference ${ref} points to a dropped change package (not delivered).`,
            fix: "Remove the dropped reference or replace it with a superseding change or ADR.",
          }),
        );
        continue;
      }
    }
    const project = parts[0] ?? "";
    const observation = refs?.observations.get(ref);
    if (observation !== undefined) {
      if (
        observation.state === "active" ||
        observation.state === "closed" ||
        observation.state === "resolved_adr"
      )
        continue;
      if (observation.state === "dropped") {
        diagnostics.push(
          createDiagnostic({
            code: "DROPPED_SPEC_REF",
            file: change.metadataPath,
            field: `refs[${i}]`,
            message: `Cross-repo reference ${ref} was dropped at ${observation.droppingCommit} (not delivered).`,
            fix: "Remove the dropped reference or replace it with a superseding change or ADR.",
          }),
        );
        continue;
      }
      if (observation.state === "unavailable_locally") {
        diagnostics.push(
          createDiagnostic({
            code: "CROSS_REPO_REF_UNAVAILABLE_LOCALLY",
            severity: "warning",
            file: change.metadataPath,
            field: `refs[${i}]`,
            message: `Registered project for ${ref} has no local checkout.`,
            fix: "Check the reference from a workspace with the project checked out.",
          }),
        );
        continue;
      }
    } else if (parts.length === 2 && refs !== undefined) {
      // The live reader already reported invalid checkout/archive evidence.
      continue;
    }
    if (
      observation === undefined &&
      parts.length === 2 &&
      bundle.workspaceRefs !== undefined &&
      Object.hasOwn(bundle.workspaceRefs, project) &&
      bundle.workspaceRefs[project]?.includes(parts[1] ?? "")
    )
      continue;
    const standalone =
      observation?.state === "unchecked" ||
      (observation === undefined && parts.length === 2 && bundle.workspaceRefs === undefined);
    diagnostics.push(
      createDiagnostic({
        code: standalone ? "CROSS_REPO_REF_UNCHECKED" : "MISSING_SPEC_REF",
        severity: standalone ? "warning" : "error",
        file: change.metadataPath,
        field: `refs[${i}]`,
        message: standalone
          ? `Cross-repo reference ${ref} cannot be checked from a standalone worktree.`
          : `Unresolved spec reference ${ref}.`,
        fix: standalone
          ? "Run spec check in the registered workspace checkout to resolve cross-repo references."
          : "Reference an active change, a closed change in Git history, or an existing ADR.",
      }),
    );
  }
  return diagnostics;
}

export function auditBloat(spec: LivingSpec, config: SpecIndex["config"]): Diagnostic | undefined {
  const { maxLines = 300, maxReqs = 25 } = config.bloatLimits ?? {};
  if (spec.lineCount <= maxLines * 2 && spec.requirements.length <= maxReqs * 2) return undefined;
  return createDiagnostic({
    code: "SPEC_L2_BLOAT",
    severity: "warning",
    file: spec.path,
    message: "Living Spec exceeds twice its L1 bloat threshold.",
    fix: "Split the spec into focused modules and preserve requirement IDs.",
  });
}

export function validateLivingSpecs(index: SpecIndex, live: RequirementsById): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [id, requirements] of live) {
    if (requirements.length <= 1) continue;
    for (const req of requirements) {
      diagnostics.push(
        createDiagnostic({
          code: "DUPLICATE_REQUIREMENT_ID",
          file: req.path,
          field: `line ${req.line}`,
          message: `${id} is declared more than once in Living Specs.`,
          fix: "Keep one declaration for each req- ID; use references elsewhere.",
        }),
      );
    }
  }
  for (const spec of index.livingSpecs) {
    const maxLines = index.config.bloatLimits?.maxLines ?? 300;
    const maxReqs = index.config.bloatLimits?.maxReqs ?? 25;
    if (spec.lineCount > maxLines || spec.requirements.length > maxReqs) {
      diagnostics.push(
        createDiagnostic({
          code: "SPEC_L1_BLOAT",
          severity: "warning",
          file: spec.path,
          message: `Living Spec has ${spec.lineCount} lines / ${spec.requirements.length} requirements (limits: ${maxLines} / ${maxReqs}).`,
          fix: "Split or consolidate Living Specs by module; keep requirement IDs stable.",
        }),
      );
    }
  }
  return diagnostics;
}

interface DeltaClaim {
  readonly change: ChangePackage;
  readonly delta: DeltaEntry;
}

function claimDelta(
  claims: Map<string, DeltaClaim>,
  change: ChangePackage,
  delta: DeltaEntry,
  diagnostics: Diagnostic[],
): void {
  const existing = claims.get(delta.id);
  if (existing === undefined) {
    claims.set(delta.id, { change, delta });
    return;
  }
  diagnostics.push(
    deltaIssue(
      change,
      delta,
      delta.operation === "ADDED" ? "DUPLICATE_REQUIREMENT_ID" : "CONCURRENT_DELTA_CONFLICT",
      `${delta.id} is already claimed by ${existing.change.meta.id} (${existing.delta.operation}).`,
      "Coordinate the two active changes before modifying the same requirement.",
    ),
  );
}

function overlapWarnings(changes: readonly ChangePackage[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [i, change] of changes.entries()) {
    for (const other of changes.slice(0, i)) {
      const targets = change.meta.targets.filter((path) => other.meta.targets.includes(path));
      const areas = change.meta.areas.filter((area) => other.meta.areas.includes(area));
      if (targets.length === 0 && areas.length === 0) continue;
      diagnostics.push(
        createDiagnostic({
          code: "OVERLAPPING_CHANGES",
          severity: "warning",
          file: change.metadataPath,
          message: `${change.meta.id} overlaps ${other.meta.id} (targets: ${targets.join(", ") || "none"}; areas: ${areas.join(", ") || "none"}).`,
          fix: "Coordinate changes touching the same Living Specs or areas.",
        }),
      );
    }
  }
  return diagnostics;
}

/** Canonical normative text of a requirement block excluding Verified-by anchor lines. */
export function normativeRequirementText(requirement: Requirement): string {
  const anchorLines = new Set(requirement.anchors.map((anchor) => anchor.line));
  const kept = markdownLines(requirement.markdown).filter(
    (_, offset) => !anchorLines.has(requirement.line + offset),
  );
  return normalizeSpecMarkdown(kept.join("\n"));
}

function normativelyChangedLivingSpecPaths(
  livingSpecs: readonly LivingSpec[],
  headSpecs: readonly LivingSpec[],
): ReadonlySet<string> {
  const headByPath = new Map(headSpecs.map((spec) => [spec.path, spec]));
  const changed = new Set<string>();
  for (const spec of livingSpecs) {
    const prior = headByPath.get(spec.path);
    if (prior === undefined) {
      if (spec.requirements.length > 0) changed.add(spec.path);
      continue;
    }
    const priorMap = new Map(
      prior.requirements.map((req) => [req.id, normativeRequirementText(req)]),
    );
    const currMap = new Map(
      spec.requirements.map((req) => [req.id, normativeRequirementText(req)]),
    );
    if (priorMap.size !== currMap.size) {
      changed.add(spec.path);
      continue;
    }
    for (const [id, text] of currMap) {
      if (priorMap.get(id) !== text) {
        changed.add(spec.path);
        break;
      }
    }
  }
  return changed;
}

function requiredAreaWarnings(
  index: SpecIndex,
  headSpecs: readonly LivingSpec[],
  hasHead: boolean,
  touched: readonly string[],
  rangeEvidence?: RangeAreaEvidence,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const localNormativeChanges = hasHead
    ? normativelyChangedLivingSpecPaths(index.livingSpecs, headSpecs)
    : new Set<string>();
  for (const [name, area] of Object.entries(index.config.areas ?? {})) {
    if (area.requireSpec !== true) continue;
    const sources = new Set(
      touched.filter((path) => area.paths.some((glob) => matchSpecGlob(path, glob))),
    );
    if (sources.size < 2) continue;
    const matchesSpec = (path: string) => area.specs.some((prefix) => pathWithin(path, prefix));
    const paths = [...sources].toSorted();
    const matchesChange = (meta: RangeAreaEvidence["closedChanges"][number]) =>
      meta.areas.includes(name) || meta.targets.some(matchesSpec);
    const touchedMatchingChange = index.changes.some(
      (change) =>
        matchesChange(change.meta) && touched.some((path) => pathWithin(path, change.dir)),
    );
    const changedLivingSpec =
      (rangeEvidence?.changedSpecPaths?.some(matchesSpec) ?? false) ||
      [...localNormativeChanges].some(matchesSpec);
    if (
      changedLivingSpec ||
      touchedMatchingChange ||
      rangeEvidence?.closedChanges.some(matchesChange) ||
      rangeEvidence?.syncedSpecPaths.some(matchesSpec)
    )
      continue;
    diagnostics.push(
      createDiagnostic({
        code: "SPEC_AREA_REQUIRES_CHANGE",
        severity: "warning",
        file: "specs/vasco-spec.ts",
        field: `areas.${name}.requireSpec`,
        message: `Area ${name} has no matching spec change for ${paths.join(", ")}.`,
        fix: "Update the area's Living Spec directly on this branch (or touch a matching change package), then verify with vasco spec diff --base=<ref> and vasco spec check --base=<ref>.",
      }),
    );
  }
  return diagnostics;
}

function missingAreaSpecWarnings(index: SpecIndex): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const specPaths = [
    ...index.livingSpecs.map((spec) => spec.path),
    ...index.changes.flatMap((change) => change.meta.targets),
  ];
  for (const [areaName, area] of Object.entries(index.config.areas ?? {})) {
    for (const specPath of area.specs) {
      // Area registrations may be directory prefixes as well as exact
      // Markdown files. A Living Spec or active target under a registered
      // directory likewise fulfills that registration.
      if (specPaths.some((path) => pathWithin(path, specPath))) continue;
      diagnostics.push(
        createDiagnostic({
          code: "MISSING_AREA_SPEC",
          severity: "warning",
          file: SPEC_CONFIG_PATH,
          field: `areas.${areaName}.specs`,
          message: `Area "${areaName}" references missing Living Spec "${specPath}".`,
          fix: "Create the Living Spec, target it from an active change, or fix the path in specs/vasco-spec.ts.",
        }),
      );
    }
  }
  return diagnostics;
}

/** Deterministic check. All data, including HEAD and history evidence, is supplied by the caller. */
export function validateSpecIndex(
  index: SpecIndex,
  headSpecs: readonly LivingSpec[],
  bundle: SpecBundle,
  rangeEvidence?: RangeAreaEvidence,
  refs?: ReferenceEvidence,
): { readonly diagnostics: readonly Diagnostic[]; readonly anchorFixes: readonly AnchorFix[] } {
  const live = requirementsById(index.livingSpecs);
  const head = requirementsById(headSpecs);
  const diagnostics = validateLivingSpecs(index, live);
  const changes = new Set<string>();
  const additions = new Map<string, DeltaClaim>();
  const edits = new Map<string, DeltaClaim>();
  const closed = new Set(bundle.closedChanges ?? []);
  const dropped = new Set(bundle.droppedChanges ?? []);
  for (const change of index.changes) {
    if (changes.has(change.meta.id) || closed.has(change.meta.id) || dropped.has(change.meta.id)) {
      diagnostics.push(
        createDiagnostic({
          code: "DUPLICATE_CHANGE_ID",
          file: change.metadataPath,
          message: `Change ID ${change.meta.id} is already used in the active tree, closed history, or dropped history.`,
          fix: "Mint a unique change ID; do not reuse archived or dropped IDs.",
        }),
      );
    }
    changes.add(change.meta.id);
    for (const [i, target] of change.meta.targets.entries()) {
      if (!isLivingSpecPath(target, index.config))
        diagnostics.push(
          createDiagnostic({
            code: "INVALID_SPEC_TARGET",
            file: change.metadataPath,
            field: `targets[${i}]`,
            message: `Target ${target} is not a Living Spec path.`,
            fix: "Use a Markdown path under specs/ or a configured transitional Living Spec path.",
          }),
        );
    }
    diagnostics.push(...validateRefs(change, index, bundle, closed, dropped, refs));
    if (
      bundle.now !== undefined &&
      Date.parse(bundle.now) - Date.parse(change.meta.created) > 30 * 86_400_000
    ) {
      diagnostics.push(
        createDiagnostic({
          code: "STALE_CHANGE",
          severity: "warning",
          file: change.metadataPath,
          message: `Active change ${change.meta.id} is more than 30 days old.`,
          fix: "Review, close, or explicitly continue the change.",
        }),
      );
    }

    const ownIds = new Set<string>();
    for (const delta of change.deltas) {
      if (ownIds.has(delta.id)) {
        diagnostics.push(
          deltaIssue(
            change,
            delta,
            "DUPLICATE_DELTA",
            `More than one delta for ${delta.id} in the same change.`,
            "Use one operation per req- ID.",
          ),
        );
      }
      ownIds.add(delta.id);
      claimDelta(delta.operation === "ADDED" ? additions : edits, change, delta, diagnostics);
      diagnostics.push(
        ...validateDelta(
          change,
          delta,
          live.get(delta.id) ?? [],
          head.get(delta.id) ?? [],
          bundle.headFiles !== undefined,
        ),
      );
    }
  }
  diagnostics.push(
    ...overlapWarnings(index.changes),
    ...missingAreaSpecWarnings(index),
    ...requiredAreaWarnings(
      index,
      headSpecs,
      bundle.headFiles !== undefined,
      bundle.touchedPaths ?? [],
      rangeEvidence,
    ),
  );
  const anchors = validateAnchors(
    [
      ...index.livingSpecs.flatMap((spec) => spec.anchors),
      ...index.changes.flatMap((change) => change.anchors),
    ],
    bundle.files,
    bundle.checkTargets,
  );
  diagnostics.push(...anchors.diagnostics);
  return { diagnostics, anchorFixes: anchors.fixes };
}
