// Explicit mutations only: scaffold, draft, digest-bound human approval,
// amendment intent, and checkpoint-verified close. Never commits automatically.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gitReadOut, runGit } from "../core/git.ts";
import {
  hasManagedIndex,
  readIndexDocuments,
  refreshManagedIndex,
  SPEC_MAP,
} from "../doc/auto-index.ts";
import { isDurableSpecPath, isMarkdownPath, isSpecSetPath } from "../doc/graph.ts";
import { loadWriteGuard } from "../doc/write-guard.ts";
import {
  createDiagnostic,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { isProjectName, type JsonValue } from "../dsl/schema.ts";
import {
  isSpecTimestamp,
  SPEC_CHANGE_ID_PATTERN,
  SPEC_DIGEST_PATTERN,
  SPEC_REQUIREMENT_ID_PATTERN,
  type SpecChange,
  type SpecConfig,
} from "../dsl/spec-contracts.ts";
import { buildClosePreview, type ClosePreview } from "./close-preview.ts";
import { evaluateLoaded, gitIssue, loadSpecBundle, type LoadSpecOptions } from "./bundle.ts";
import {
  createRepoText,
  ensureRepoDir,
  readRepoText,
  repoEntry,
  replaceRepoText,
} from "./filesystem.ts";
import {
  appendDeltaBlocks,
  applyTextEdits,
  assertSnapshots,
  editMarkdown,
  rollbackEdits,
  type LineEdit,
  type TextEdit,
} from "./edits.ts";
import { normalizeSpecMarkdown } from "./digest.ts";
import {
  closedChangeTrailers,
  droppedChangeTrailers,
  gitMarkdownBlob,
  gitSourcePaths,
  gitText,
  headCommit,
  readTreeText,
  worktreePaths,
} from "./git-data.ts";
import { indexSpecs } from "./indexer.ts";
import { markdownLines } from "./markdown.ts";
import type {
  ChangePackage,
  EvalBundleResult,
  LivingSpec,
  Requirement,
  SpecIndex,
} from "./model.ts";
import {
  changeDirectoryId,
  DEFAULT_PROTECTED_PATHS,
  isLivingSpecPath,
  matchSpecGlob,
  pathWithin,
  requireApproval,
  requireLivingSpecDelta,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "./paths.ts";
import { evalBundle, parseChangeSpec, parseHeadSpecs, parseSpecConfig } from "./pure.ts";
import { loadSpecTemplate, SPEC_README } from "./templates.ts";
import {
  auditBloat,
  deltaIntegrated,
  deltaLivingMarkdown,
  requirementsById,
  sameRequirement,
} from "./validation.ts";
import { verifyClosedArchive, type ArchivedChange } from "./write-barrier.ts";

export class SpecOperationError extends Error {
  readonly diagnostics: readonly Diagnostic[];

  constructor(diagnostics: readonly Diagnostic[]) {
    super(diagnostics.map((diagnostic) => `[${diagnostic.code}] ${diagnostic.message}`).join("\n"));
    this.name = "SpecOperationError";
    this.diagnostics = diagnostics;
  }
}

function fail(code: string, file: string, message: string, fix: string): never {
  throw new SpecOperationError([createDiagnostic({ code, file, message, fix })]);
}

function requireClean(diagnostics: readonly Diagnostic[]): void {
  if (hasDiagnosticErrors(diagnostics)) throw new SpecOperationError(diagnostics);
}

function changeById(index: SpecIndex, id: string): ChangePackage {
  const matches = SPEC_CHANGE_ID_PATTERN.test(id)
    ? index.changes.filter((change) => change.meta.id === id)
    : [];
  if (matches.length !== 1 || matches[0] === undefined)
    fail(
      "CHANGE_NOT_FOUND",
      "specs/changes",
      `Expected one active change with ID ${id}.`,
      "Use a unique chg-<6char> from vasco spec index.",
    );
  return matches[0];
}

/**
 * Exclude package-scoped diagnostics belonging to unrelated sibling change
 * packages so a broken or drifted proposal never blocks operations on another
 * change. Direct conflicts with the target change ID or its delta IDs remain.
 */
function isolateChangeDiagnostics(
  diagnostics: readonly Diagnostic[],
  change: Pick<ChangePackage, "dir" | "meta" | "deltas">,
): readonly Diagnostic[] {
  const deltaIds = change.deltas.map((delta) => delta.id);
  return diagnostics.filter((diagnostic) => {
    if (
      !diagnostic.file.startsWith(SPEC_CHANGES_DIR + "/") ||
      pathWithin(diagnostic.file, change.dir)
    )
      return true;
    if (diagnostic.code === "DUPLICATE_CHANGE_ID" && diagnostic.message.includes(change.meta.id))
      return true;
    if (
      (diagnostic.code === "CONCURRENT_DELTA_CONFLICT" ||
        diagnostic.code === "DUPLICATE_REQUIREMENT_ID") &&
      deltaIds.some((reqId) => diagnostic.message.includes(reqId))
    )
      return true;
    return false;
  });
}

function activeChange(
  root: string,
  id: string,
): { readonly change: ChangePackage; readonly config: SpecConfig } {
  const result = indexSpecs(root);
  const change = changeById(result.index, id);
  requireClean(isolateChangeDiagnostics(result.diagnostics, change));
  return { change, config: result.index.config };
}

function timestamp(now?: string): string {
  const result = now ?? new Date().toISOString();
  if (!isSpecTimestamp(result)) throw new Error("Expected an RFC 3339 UTC timestamp.");
  return result;
}

function helperImport(root: string): string {
  for (const dir of [".vasco/dsl", "src/dsl"]) {
    if (repoEntry(root, dir + "/spec-contracts.ts")?.isFile() === true)
      return `../../../${dir}/spec-contracts.ts`;
  }
  // The contract is inert even in zero-config repos without a local TS SDK.
  return "vasco/dsl";
}

// Render JSON-compatible literals in the same ASCII identifier grammar the
// inert parser accepts. Keep string values quoted and escaped by JSON itself.
function renderTsLiteral(value: JsonValue, indent = "", column = 0): string {
  const inner = indent + "  ";
  if (Array.isArray(value)) {
    const items = value.map((entry) => renderTsLiteral(entry, inner, inner.length));
    const inline = `[${items.join(", ")}]`;
    if (items.length === 0 || (!inline.includes("\n") && column + inline.length + 1 <= 100))
      return inline;
    return `[\n${items.map((item) => `${inner}${item},`).join("\n")}\n${indent}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const lines = entries.map(([key, entry]) => {
      const property = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
      const prefix = `${inner}${property}: `;
      return `${prefix}${renderTsLiteral(entry as JsonValue, inner, prefix.length)},`;
    });
    return `{\n${lines.join("\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

/** Emit only the allowed one-import, one-literal-export contract shape. */
export function renderSpecChange(
  meta: SpecChange,
  modulePath = "vasco/dsl",
  exportName = "default",
): string {
  const declaration = exportName === "default" ? "export default" : `export const ${exportName} =`;
  const { refs, ...withoutRefs } = meta;
  const data = JSON.parse(JSON.stringify(refs?.length ? meta : withoutRefs)) as JsonValue;
  return `import { defineSpecChange } from ${JSON.stringify(modulePath)};\n\n${declaration} defineSpecChange(${renderTsLiteral(data)});\n`;
}

function checkedChange(
  dir: string,
  text: string,
  metadata: string,
  config: SpecConfig,
): ChangePackage {
  const parsed = parseChangeSpec(dir, text, metadata, config);
  requireClean(parsed.diagnostics);
  if (parsed.change === undefined) throw new Error("Invalid spec change.");
  return parsed.change;
}

function renderUpdated(change: ChangePackage, meta: SpecChange): string {
  return renderSpecChange(meta, change.helperImport, change.exportName);
}

const SPEC_CONFIG_TEMPLATE = `import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "private",
  areas: {},
  bloatLimits: {
    maxLines: 300,
    maxReqs: 25,
  },
});
`;

/** Scaffold the layout without overwriting an existing map, config or spec. */
export function initSpecs(root: string): { readonly created: readonly string[] } {
  const created: string[] = [];
  for (const dir of [...DEFAULT_PROTECTED_PATHS, SPEC_CHANGES_DIR]) {
    if (repoEntry(root, dir) === undefined) created.push(dir);
    ensureRepoDir(root, dir);
    if (readdirSync(join(root, dir)).length === 0) {
      const placeholder = `${dir}/.gitkeep`;
      createRepoText(root, placeholder, "");
      created.push(placeholder);
    }
  }
  if (repoEntry(root, "specs/README.md") === undefined) {
    createRepoText(root, "specs/README.md", SPEC_README);
    created.push("specs/README.md");
  } else if (repoEntry(root, "specs/README.md")?.isFile() !== true)
    throw new Error("specs/README.md must be a regular file.");
  if (repoEntry(root, SPEC_CONFIG_PATH) === undefined) {
    createRepoText(root, SPEC_CONFIG_PATH, SPEC_CONFIG_TEMPLATE);
    created.push(SPEC_CONFIG_PATH);
  } else if (repoEntry(root, SPEC_CONFIG_PATH)?.isFile() !== true)
    throw new Error(`${SPEC_CONFIG_PATH} must be a regular file.`);
  return { created };
}

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

function mintChangeId(used: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    let bits = Number.parseInt(randomUUID().slice(0, 8), 16) & 0x3fffffff;
    let id = "";
    for (let i = 0; i < 6; i++) {
      id = (CROCKFORD[bits & 31] ?? "") + id;
      bits >>>= 5;
    }
    const candidate = "chg-" + id;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error("Could not mint a unique change ID.");
}

export interface NewSpecOptions {
  readonly kind: string;
  readonly title?: string;
  readonly areas?: readonly string[];
  readonly targets?: readonly string[];
  readonly refs?: readonly string[];
  readonly now?: string;
}

export async function newSpec(
  root: string,
  slug: string,
  options: NewSpecOptions,
): Promise<ChangePackage> {
  if (!isProjectName(slug))
    fail(
      "INVALID_CHANGE_SLUG",
      "specs/changes",
      "Change slug must be lowercase kebab-case.",
      "Use a descriptive lowercase slug.",
    );
  const { index, diagnostics } = indexSpecs(root);
  requireClean(diagnostics.filter((d) => !d.file.startsWith(SPEC_CHANGES_DIR + "/")));
  const head = await headCommit(root);
  const used = new Set(index.changes.map((change) => change.meta.id));
  if (head !== undefined) {
    for (const entry of await closedChangeTrailers(root, head)) used.add(entry.id);
    for (const entry of await droppedChangeTrailers(root, head)) used.add(entry.id);
  }
  const id = mintChangeId(used);
  const dir = `${SPEC_CHANGES_DIR}/${id}-${slug}`;
  const meta: SpecChange = {
    version: 1,
    id,
    title: options.title ?? slug.replace(/-/g, " "),
    kind: options.kind,
    areas: options.areas ?? [],
    targets: options.targets ?? [],
    created: timestamp(options.now),
    ...(options.refs?.length ? { refs: options.refs } : {}),
  };
  const paths = meta.refs?.filter((ref) => /[\\/]|\.[^:]+$/.test(ref));
  if (paths?.length)
    fail(
      "INVALID_SPEC_FIELD",
      dir,
      `--ref takes change or ADR IDs. Received paths: ${paths.join(", ")}.`,
      "Use --target for a Living Spec path or link the document from spec.md.",
    );
  for (const target of meta.targets) {
    if (!isLivingSpecPath(target, index.config))
      fail(
        "INVALID_SPEC_TARGET",
        dir,
        `Not a Living Spec target: ${target}.`,
        "Use a Markdown path under specs/ or configured transitional path.",
      );
  }
  const text = loadSpecTemplate(root, index.config, {
    id,
    slug,
    kind: options.kind,
    title: meta.title,
  });
  const metadata = renderSpecChange(meta, helperImport(root));
  const change = checkedChange(dir, text, metadata, index.config);
  ensureRepoDir(root, SPEC_CHANGES_DIR);
  // Non-recursive mkdir reserves the package; never overwrite another session.
  mkdirSync(join(root, dir), { mode: 0o755 });
  try {
    createRepoText(root, change.markdownPath, text);
    createRepoText(root, change.metadataPath, metadata);
  } catch (error) {
    rmSync(join(root, dir), { recursive: true, force: true });
    throw error;
  }
  return change;
}

export interface DeltaInitOptions extends LoadSpecOptions {
  readonly operation?: "MODIFIED" | "REMOVED";
}

/** Initialize committed HEAD baselines, never silently refresh an existing delta. */
export async function deltaInit(
  root: string,
  id: string,
  reqIds: readonly string[],
  options: DeltaInitOptions = {},
): Promise<ChangePackage> {
  if (
    reqIds.length === 0 ||
    new Set(reqIds).size !== reqIds.length ||
    reqIds.some((req) => !SPEC_REQUIREMENT_ID_PATTERN.test(req))
  ) {
    fail(
      "INVALID_DELTA_REQUEST",
      "specs/changes",
      "delta-init needs unique req- IDs.",
      "Pass each committed requirement ID once.",
    );
  }
  const loaded = await loadSpecBundle(root, options);
  const indexed = indexSpecs(root);
  const change = changeById(indexed.index, id);
  requireClean(isolateChangeDiagnostics(loaded.diagnostics, change));
  requireClean(isolateChangeDiagnostics(indexed.diagnostics, change));
  if (loaded.head === undefined || loaded.bundle.headFiles === undefined)
    fail(
      "MISSING_BASELINE",
      change.markdownPath,
      "No committed HEAD Living Specs are available.",
      "Commit the Living Spec baseline first.",
    );
  const parsed = parseHeadSpecs(loaded.bundle.headFiles, indexed.index.config);
  requireClean(parsed.diagnostics);
  const requirements = requirementsById(parsed.specs);
  const targets = new Set(change.meta.targets);
  const blocks: string[] = [];
  for (const reqId of reqIds) {
    if (change.deltas.some((delta) => delta.id === reqId))
      fail(
        "DELTA_EXISTS",
        change.markdownPath,
        `Delta for ${reqId} already exists.`,
        "Reconcile an existing delta explicitly rather than silently refreshing its baseline.",
      );
    const matches = requirements.get(reqId) ?? [];
    const prior = matches.length === 1 ? matches[0] : undefined;
    if (prior === undefined)
      fail(
        "MISSING_BASELINE",
        change.markdownPath,
        `No unique HEAD requirement ${reqId}.`,
        "Use a committed req- ID.",
      );
    targets.add(prior.path);
    const operation = options.operation ?? "MODIFIED";
    const alias = prior.legacyAlias === undefined ? "" : ` (${prior.legacyAlias})`;
    blocks.push(
      `### ${operation} ${prior.id}${alias} @ sha256:${prior.hash}: ${prior.title}\n${operation === "MODIFIED" ? prior.body : ""}`,
    );
  }
  const text = appendDeltaBlocks(change.text, blocks);
  const metadata = renderUpdated(change, { ...change.meta, targets: [...targets] });
  const updated = checkedChange(change.dir, text, metadata, indexed.index.config);
  if ((await headCommit(root)) !== loaded.head)
    throw new Error("HEAD changed during delta initialization.");
  applyTextEdits(root, [
    { path: change.markdownPath, before: change.text, after: text },
    { path: change.metadataPath, before: change.metadataText, after: metadata },
  ]);
  return updated;
}

export async function specStatus(
  root: string,
  options: LoadSpecOptions = {},
): Promise<EvalBundleResult> {
  return evaluateLoaded(await loadSpecBundle(root, { ...options, includeStatus: true }));
}

export interface ApproveSpecOptions {
  /** Required digest from the human's reviewed snapshot; no default or auto-approval. */
  readonly digest: string;
  readonly by?: string;
  readonly now?: string;
}

async function approvalIdentity(root: string, by?: string): Promise<string> {
  if (by !== undefined) return by;
  const [name, email] = await Promise.all([
    gitReadOut(root, ["config", "--get", "user.name"]),
    gitReadOut(root, ["config", "--get", "user.email"]),
  ]);
  if (!name || !email)
    throw new Error("Configure a Git user identity or supply the human approver's identity.");
  return `${name} <${email}>`;
}

/** Bind the receipt to exactly the supplied reviewed digest and raw Markdown blob. */
export async function approveSpec(
  root: string,
  id: string,
  options: ApproveSpecOptions,
): Promise<ChangePackage> {
  const { change, config } = activeChange(root, id);
  if (!SPEC_DIGEST_PATTERN.test(options.digest) || options.digest !== change.digest)
    fail(
      "APPROVAL_DIGEST_MISMATCH",
      change.markdownPath,
      "The supplied approval digest does not match the current spec snapshot.",
      "Present the new snapshot for human review and supply its explicitly approved digest.",
    );
  const by = await approvalIdentity(root, options.by);
  const now = Date.parse(timestamp(options.now));
  const lastAmendment = Math.max(
    -Infinity,
    ...(change.meta.amendments ?? []).map((entry) => Date.parse(entry.at)),
  );
  const at = new Date(Math.max(now, lastAmendment + 1)).toISOString();
  if (
    readRepoText(root, change.markdownPath) !== change.text ||
    readRepoText(root, change.metadataPath) !== change.metadataText
  ) {
    throw new Error("Spec changed during approval; review the latest snapshot.");
  }
  const blob = await gitMarkdownBlob(root, change.text, true);
  const meta: SpecChange = { ...change.meta, approved: { digest: options.digest, blob, at, by } };
  const metadata = renderUpdated(change, meta);
  const updated = checkedChange(change.dir, change.text, metadata, config);
  if (readRepoText(root, change.markdownPath) !== change.text)
    throw new Error("Spec changed during approval; review the latest snapshot.");
  replaceRepoText(root, change.metadataPath, change.metadataText, metadata);
  return updated;
}

export interface AmendSpecOptions {
  readonly reason: string;
  readonly now?: string;
}

/** Log amendment intent without changing the approval receipt or digest. */
export function amendSpec(root: string, id: string, options: AmendSpecOptions): ChangePackage {
  const { change, config } = activeChange(root, id);
  if (change.meta.approved === undefined)
    fail(
      "AMEND_DRAFT",
      change.metadataPath,
      "A Draft has no approved snapshot to amend.",
      "Edit a Draft directly; amend records post-approval intent.",
    );
  const prior = change.meta.approved;
  const at = new Date(
    Math.max(
      Date.parse(timestamp(options.now)),
      Date.parse(prior.at),
      ...(change.meta.amendments ?? []).map((entry) => Date.parse(entry.at)),
    ),
  ).toISOString();
  const meta: SpecChange = {
    ...change.meta,
    amendments: [
      ...(change.meta.amendments ?? []),
      { reason: options.reason, at, priorDigest: prior.digest },
    ],
  };
  const metadata = renderUpdated(change, meta);
  const updated = checkedChange(change.dir, change.text, metadata, config);
  replaceRepoText(root, change.metadataPath, change.metadataText, metadata);
  return updated;
}

export interface CloseSpecOptions extends LoadSpecOptions {
  readonly apply?: boolean;
  readonly allowOpenRefs?: boolean;
}

export interface CloseSpecResult {
  readonly id: string;
  readonly trailer: string;
  readonly checkpointCommit: string;
  readonly appliedPaths: readonly string[];
}

interface ClosePlan {
  readonly edits: readonly TextEdit[];
  readonly targets: readonly TextEdit[];
}

function planIntegration(
  change: ChangePackage,
  index: SpecIndex,
  headSpecs: readonly LivingSpec[],
  apply: boolean,
): ClosePlan {
  const live = requirementsById(index.livingSpecs);
  const head = requirementsById(headSpecs);
  const targets = new Map(
    index.livingSpecs
      .filter((spec) => change.meta.targets.includes(spec.path))
      .map((spec) => [spec.path, spec]),
  );
  for (const target of change.meta.targets) {
    if (!targets.has(target))
      fail(
        "MISSING_SPEC_TARGET",
        change.metadataPath,
        `Close target does not exist: ${target}.`,
        "Create every declared Living Spec target before closing.",
      );
  }
  if (requireLivingSpecDelta(index.config, change.meta.kind) && change.deltas.length === 0)
    fail(
      "LIVING_SPEC_DELTA_REQUIRED",
      change.markdownPath,
      "This change kind requires a Living Spec delta.",
      "Add a normative delta or use a registered kind that permits no delta.",
    );
  const perPath = new Map<string, LineEdit[]>();
  const appended = new Map<string, string[]>();
  let meaningfulDelta = false;
  for (const delta of change.deltas) {
    const current = live.get(delta.id) ?? [];
    const committed = head.get(delta.id) ?? [];
    const prior = committed[0];
    if (delta.operation !== "MODIFIED" || !deltaIntegrated(change, delta, committed, prior))
      meaningfulDelta = true;
    if (deltaIntegrated(change, delta, current, prior)) continue;
    if (!apply)
      fail(
        "DELTA_NOT_INTEGRATED",
        change.markdownPath,
        `${delta.id} is not integrated in the working-tree Living Spec.`,
        "Integrate the delta explicitly or close with --apply.",
      );
    if (delta.operation === "ADDED") {
      const target = change.meta.targets.length === 1 ? change.meta.targets[0] : undefined;
      if (target === undefined || current.length !== 0)
        fail(
          "AMBIGUOUS_DELTA_TARGET",
          change.markdownPath,
          `Cannot mechanically place ADDED ${delta.id} in a unique target.`,
          "Integrate the addition manually into one declared target.",
        );
      const blocks = appended.get(target) ?? [];
      blocks.push(deltaLivingMarkdown(delta));
      appended.set(target, blocks);
    } else {
      const req = current.length === 1 ? current[0] : undefined;
      if (req === undefined || prior === undefined || !sameRequirement(req, prior))
        fail(
          "DELTA_INTEGRATION_CONFLICT",
          change.markdownPath,
          `Cannot safely apply ${delta.id} to unrelated local edits.`,
          "Reconcile the delta with the current Living Spec first.",
        );
      const edits = perPath.get(req.path) ?? [];
      edits.push({
        start: req.line - 1,
        end: req.endLine,
        replacement: delta.operation === "REMOVED" ? "" : deltaLivingMarkdown(delta, prior),
      });
      perPath.set(req.path, edits);
    }
  }
  if (requireLivingSpecDelta(index.config, change.meta.kind) && !meaningfulDelta)
    fail(
      "LIVING_SPEC_DELTA_REQUIRED",
      change.markdownPath,
      "This change has no effective Living Spec delta.",
      "Declare a substantive addition, modification or removal.",
    );
  const snapshots: TextEdit[] = [];
  for (const [path, spec] of targets) {
    const edits = cleanRemovalEdits(spec.text, perPath.get(path) ?? []);
    const blocks = appended.get(path);
    if (blocks !== undefined)
      edits.push({
        start: spec.lineCount,
        end: spec.lineCount,
        replacement: "\n" + blocks.map((block) => block.replace(/\n*$/, "\n")).join("\n"),
      });
    snapshots.push({ path, before: spec.text, after: editMarkdown(spec.text, edits) });
  }
  return { edits: snapshots.filter((edit) => edit.before !== edit.after), targets: snapshots };
}

function isBlankLine(line: string | undefined): boolean {
  return line !== undefined && /^[ \t]*$/.test(line);
}

/** Drop separating blank lines owned by removed blocks without touching other lines. */
function cleanRemovalEdits(text: string, edits: readonly LineEdit[]): LineEdit[] {
  const sorted = [...edits].toSorted((a, b) => a.start - b.start || a.end - b.end);
  if (!sorted.some((edit) => edit.replacement === "")) return sorted;
  const lines = markdownLines(text);
  const adjusted: LineEdit[] = [];
  let prevEnd = 0;
  let removedFromStart = true;
  for (let i = 0; i < sorted.length; i++) {
    const edit = sorted[i];
    if (edit === undefined) continue;
    if (edit.replacement !== "") {
      adjusted.push(edit);
      prevEnd = edit.end;
      removedFromStart = false;
      continue;
    }
    let from = edit.start;
    let to = edit.end;
    while (from > prevEnd && isBlankLine(lines[from - 1])) from--;
    const atStart: boolean = from === 0 || (removedFromStart && from === prevEnd);
    const maxEnd = sorted[i + 1]?.start ?? lines.length;
    if (atStart) while (to < maxEnd && isBlankLine(lines[to])) to++;
    adjusted.push({ start: from, end: to, replacement: "" });
    prevEnd = to;
    removedFromStart = atStart;
  }
  return adjusted;
}

async function verifyCheckpoint(
  root: string,
  loaded: Awaited<ReturnType<typeof loadSpecBundle>>,
  change: ChangePackage,
  config: SpecConfig,
): Promise<string> {
  if (loaded.head === undefined)
    fail(
      "UNCHECKPOINTED_CHANGE",
      change.metadataPath,
      "All change kinds require a committed HEAD checkpoint.",
      "Commit spec.md and spec.ts before closing.",
    );
  for (const [path, text] of [
    [change.markdownPath, change.text],
    [change.metadataPath, change.metadataText],
  ] as const) {
    const entry = loaded.headTree.get(path);
    if (entry === undefined || (await readTreeText(root, entry)) !== text)
      fail(
        "UNCHECKPOINTED_CHANGE",
        path,
        "Working-tree change package does not match the committed HEAD checkpoint.",
        "Commit the exact package (including approval receipt if required) before closing.",
      );
  }
  // Optional kinds can close without approval, but if an approval is recorded
  // it must be current as the write barrier verifies every archived receipt.
  const headConfig = parseSpecConfig(loaded.bundle.headFiles?.[SPEC_CONFIG_PATH]);
  requireClean(headConfig.diagnostics);
  checkedChange(change.dir, change.text, change.metadataText, headConfig.config);
  if (
    (requireApproval(config, change.meta.kind) ||
      requireApproval(headConfig.config, change.meta.kind) ||
      change.meta.approved !== undefined) &&
    change.state !== "Approved"
  ) {
    fail(
      "APPROVAL_REQUIRED",
      change.metadataPath,
      "The checkpoint has no current user approval.",
      "Obtain a fresh digest-bound user approval and commit the checkpoint.",
    );
  }
  if ((await worktreePaths(root, [change.dir], true)).length > 0)
    fail(
      "UNCHECKPOINTED_CHANGE",
      change.dir,
      "Change package contains staged, modified, ignored or untracked content.",
      "Commit all package evidence with the checkpoint or remove unintended local files before closing.",
    );
  return loaded.head;
}

// Only the real close caller can cross the write boundary. For a preview,
// keep a computed plan when integrated validation would reject the write.
async function prepareClose(root: string, id: string, options: CloseSpecOptions, preview: boolean) {
  const loaded = await loadSpecBundle(root, options);
  const evaluated = evaluateLoaded(loaded);
  const change = changeById(evaluated.index, id);
  requireClean(isolateChangeDiagnostics(loaded.diagnostics, change));
  // On --apply, a removed/replaced requirement can have obsolete anchors in
  // the pre-integration tree. Validate them again on the complete planned tree.
  const obsoleteAnchorCodes = new Set([
    "MISSING_TEST_ANCHOR",
    "AMBIGUOUS_TEST_ANCHOR",
    "MISSING_STORY_ANCHOR",
    "MISSING_CHECK_ANCHOR",
  ]);
  requireClean(
    isolateChangeDiagnostics(evaluated.diagnostics, change).filter(
      (diagnostic) =>
        !(
          options.apply === true &&
          change.meta.targets.includes(diagnostic.file) &&
          obsoleteAnchorCodes.has(diagnostic.code)
        ),
    ),
  );
  const checkpointCommit = await verifyCheckpoint(root, loaded, change, evaluated.index.config);
  if (!options.allowOpenRefs) {
    const open = (change.meta.refs ?? []).filter((ref) => {
      const [prefix, refId] = ref.split(":");
      if (!refId?.startsWith("chg-") || prefix === loaded.references?.workspaceBacklink)
        return false;
      const observation = loaded.references?.observations.get(ref);
      return (
        !observation || ["active", "unavailable_locally", "unchecked"].includes(observation.state)
      );
    });
    if (open.length) {
      // Diagnostic text has a bounded length. Chunk only when necessary so
      // every declared open reference remains visible.
      const messages: string[] = [];
      let message = "Open cross-repo refs: ";
      for (const ref of open) {
        const observation = loaded.references?.observations.get(ref);
        const entry =
          ref +
          " (" +
          (observation?.state ?? "unchecked") +
          (observation?.state === "active" ? ": " + observation.changeState : "") +
          ")";
        if (message.length + entry.length + 2 > 300) {
          messages.push(message);
          message = "Open cross-repo refs: ";
        }
        if (message !== "Open cross-repo refs: ") message += ", ";
        message += entry;
      }
      messages.push(message);
      throw new SpecOperationError(
        messages.map((chunk) =>
          createDiagnostic({
            code: "OPEN_CROSS_REPO_REFS",
            file: change.metadataPath,
            message: chunk,
            fix: "Close child changes first, select --workspace, or explicitly pass --allow-open-refs.",
          }),
        ),
      );
    }
  }
  const head = parseHeadSpecs(loaded.bundle.headFiles ?? {}, evaluated.index.config);
  requireClean(head.diagnostics);
  const plan = planIntegration(change, evaluated.index, head.specs, options.apply === true);
  const plannedFiles = { ...loaded.bundle.files };
  for (const edit of plan.edits) plannedFiles[edit.path] = edit.after;
  const integrated = evalBundle(
    { ...loaded.bundle, files: plannedFiles },
    undefined,
    loaded.references,
  );
  const blockers: Diagnostic[] = [];
  try {
    requireClean(isolateChangeDiagnostics(integrated.diagnostics, change));
    const living = requirementsById(integrated.index.livingSpecs);
    const baselines = requirementsById(head.specs);
    for (const delta of change.deltas) {
      if (
        !deltaIntegrated(change, delta, living.get(delta.id) ?? [], baselines.get(delta.id)?.[0])
      ) {
        fail(
          "DELTA_NOT_INTEGRATED",
          change.markdownPath,
          `${delta.id} was not integrated by the proposed edit.`,
          "Resolve the target document and integrate the delta manually.",
        );
      }
    }
    if (
      requireLivingSpecDelta(evaluated.index.config, change.meta.kind) &&
      !plan.targets.some(
        (target) =>
          normalizeSpecMarkdown(target.after) !==
          normalizeSpecMarkdown(loaded.bundle.headFiles?.[target.path] ?? ""),
      )
    ) {
      fail(
        "LIVING_SPEC_DELTA_REQUIRED",
        change.markdownPath,
        "No target Living Spec differs from HEAD.",
        "Integrate the required delta before closing.",
      );
    }
  } catch (error) {
    if (!preview || !(error instanceof SpecOperationError)) throw error;
    blockers.push(...error.diagnostics.filter((d) => d.severity === "error"));
  }

  // Navigation is not part of the normative integration. Only refresh a
  // marker-enabled map when a declared durable target differs from HEAD
  // (including manually integrated/new targets), using its planned content.
  // Never pass the delta edits or package removal through the doc write guard.
  const mapBefore = loaded.bundle.files[SPEC_MAP];
  let mapEdit: TextEdit | undefined;
  if (
    mapBefore !== undefined &&
    hasManagedIndex(mapBefore) &&
    plan.targets.some((target) => target.after !== loaded.bundle.headFiles?.[target.path])
  ) {
    const guard = await loadWriteGuard(root);
    const paths = new Set([
      ...(await gitSourcePaths(root)),
      ...integrated.index.livingSpecs.map((spec) => spec.path),
    ]);
    const files = readIndexDocuments(
      root,
      [...paths].filter((path) => isDurableSpecPath(path, guard.headConfig, guard.workingConfig)),
    );
    for (const target of plan.targets) files.set(target.path, target.after);
    const after = refreshManagedIndex(
      SPEC_MAP,
      mapBefore,
      files,
      guard.headConfig,
      guard.workingConfig,
    );
    if (after !== undefined) {
      mapEdit = { path: SPEC_MAP, before: mapBefore, after };
      await guard.assertCurrent();
      guard.assertSafe([mapEdit]);
    }
  }

  if ((await headCommit(root)) !== checkpointCommit)
    throw new Error("HEAD changed during close; re-run check.");
  if (readRepoText(root, SPEC_CONFIG_PATH) !== loaded.bundle.files[SPEC_CONFIG_PATH])
    throw new Error("Spec configuration changed during close; re-run check.");
  const mapEdits = mapEdit === undefined ? [] : [mapEdit];
  assertSnapshots(root, [
    ...plan.targets,
    ...mapEdits,
    { path: change.markdownPath, before: change.text, after: change.text },
    { path: change.metadataPath, before: change.metadataText, after: change.metadataText },
  ]);
  return {
    loaded,
    change,
    checkpointCommit,
    edits: [...plan.edits, ...mapEdits],
    evaluated,
    integrated,
    headSpecs: head.specs,
    blockers,
  };
}

export async function previewClose(
  root: string,
  id: string,
  options: Omit<CloseSpecOptions, "apply"> = {},
): Promise<ClosePreview> {
  const prepared = await prepareClose(root, id, { ...options, apply: true }, true);
  return buildClosePreview(prepared);
}

/** Stage only the package deletion. The caller commits with the returned trailer. */
export async function closeSpec(
  root: string,
  id: string,
  options: CloseSpecOptions = {},
): Promise<CloseSpecResult> {
  const { change, checkpointCommit, edits } = await prepareClose(root, id, options, false);
  const applied = applyTextEdits(root, edits);
  try {
    const result = await runGit(
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hookspath=/dev/null",
        "--literal-pathspecs",
        "rm",
        "-r",
        "--",
        change.dir,
      ],
      { cwd: root },
    );
    if (result.exitCode !== 0 || result.timedOut || result.stdoutTruncated)
      throw new Error(`git rm failed: ${result.stderr.trim()}`);
  } catch (error) {
    rollbackEdits(root, applied);
    throw error;
  }
  return {
    id,
    trailer: `Vasco-Closed: ${id}`,
    checkpointCommit,
    appliedPaths: applied.map((edit) => edit.path),
  };
}

export interface DropSpecOptions {
  readonly reason?: string;
}

export interface DropSpecResult {
  readonly id: string;
  readonly dir: string;
  readonly trailer: string;
  readonly removedPaths: readonly string[];
  readonly inboundRefs: readonly string[];
  readonly reason?: string;
}

function collectFilesRecursive(absDir: string, relDir: string, out: string[]): void {
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    const abs = join(absDir, entry.name);
    if (entry.isDirectory()) collectFilesRecursive(abs, rel, out);
    else out.push(rel);
  }
}

/**
 * Remove an active change package without requiring approval, checkpoint, or
 * baseline alignment (including malformed/broken packages). Never commits
 * automatically; emits `Vasco-Dropped: <chg-id>` so history and cross-repo
 * refs distinguish dropped proposals from delivered closures.
 */
export async function dropSpec(
  root: string,
  id: string,
  options: DropSpecOptions = {},
): Promise<DropSpecResult> {
  if (!SPEC_CHANGE_ID_PATTERN.test(id))
    fail("INVALID_SPEC_ID", SPEC_CHANGES_DIR, "Invalid change ID.", "Use chg-<6char>.");
  if (options.reason !== undefined && options.reason.trim().length === 0)
    fail(
      "INVALID_SPEC_FIELD",
      SPEC_CHANGES_DIR,
      "Drop reason must be non-empty when supplied.",
      "Provide a short non-empty --reason or omit the flag.",
    );
  const changesDirEntry = repoEntry(root, SPEC_CHANGES_DIR);
  const matchingDirs: string[] = [];
  if (changesDirEntry?.isDirectory()) {
    for (const entry of readdirSync(join(root, SPEC_CHANGES_DIR), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const rel = `${SPEC_CHANGES_DIR}/${entry.name}`;
      if (changeDirectoryId(rel) === id) matchingDirs.push(rel);
    }
  }
  if (matchingDirs.length !== 1 || matchingDirs[0] === undefined)
    fail(
      "CHANGE_NOT_FOUND",
      SPEC_CHANGES_DIR,
      `Expected one active change directory with ID ${id}.`,
      "Use a unique chg-<6char> under specs/changes/.",
    );
  const dir = matchingDirs[0];
  const removedPaths: string[] = [];
  collectFilesRecursive(join(root, dir), dir, removedPaths);
  removedPaths.sort();

  // Best-effort scan for local active changes referencing the dropped ID.
  const inbound = new Set<string>();
  const indexed = indexSpecs(root);
  for (const other of indexed.index.changes) {
    if (other.meta.id === id) continue;
    if ((other.meta.refs ?? []).includes(id)) inbound.add(other.meta.id);
  }

  const tracked = (await gitText(root, ["ls-files", "-z", "--", dir])).split("\0").filter(Boolean);
  if (tracked.length > 0) {
    const result = await runGit(
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hookspath=/dev/null",
        "--literal-pathspecs",
        "rm",
        "-rf",
        "--",
        dir,
      ],
      { cwd: root },
    );
    if (result.exitCode !== 0 || result.timedOut || result.stdoutTruncated)
      throw new Error(`git rm failed: ${result.stderr.trim()}`);
  }
  if (repoEntry(root, dir) !== undefined) {
    rmSync(join(root, dir), { recursive: true, force: true });
  }
  return {
    id,
    dir,
    trailer: `Vasco-Dropped: ${id}`,
    removedPaths,
    inboundRefs: [...inbound].toSorted(),
    ...(options.reason !== undefined ? { reason: options.reason.trim() } : {}),
  };
}

/** Read the verified immutable C^1 archive selected by an exact structured trailer. */
export async function specHistory(root: string, id: string): Promise<ArchivedChange> {
  if (!SPEC_CHANGE_ID_PATTERN.test(id))
    fail("INVALID_SPEC_ID", "specs/changes", "Invalid change ID.", "Use chg-<6char>.");
  const head = await headCommit(root);
  const matches =
    head === undefined
      ? []
      : (await closedChangeTrailers(root, head)).filter((entry) => entry.id === id);
  const entry = matches.length === 1 ? matches[0] : undefined;
  if (entry === undefined)
    fail(
      "CLOSED_CHANGE_NOT_FOUND",
      "specs/changes",
      `No unique Vasco-Closed history record for ${id}.`,
      "Preserve the closure trailer and checkpoint commit in local Git history.",
    );
  const result = await verifyClosedArchive(root, entry.commit, id);
  requireClean(result.diagnostics);
  if (result.archive === undefined) throw new Error("Invalid closed change archive.");
  return result.archive;
}

export interface AuditSpecOptions extends LoadSpecOptions {
  /** Optional pre-read test runner identities; audit itself never runs repo test code. */
  readonly runnerTests?: readonly string[];
}

/** Audit stale changes, manual/unverified requirements, runner inventories and L2 bloat. */
export async function auditSpecs(
  root: string,
  options: AuditSpecOptions = {},
): Promise<{
  readonly evaluation: EvalBundleResult;
  readonly diagnostics: readonly Diagnostic[];
  readonly overlappingFiles?: readonly { file: string; areas: readonly string[] }[];
  readonly uncoveredAreas?: readonly { directory: string; fileCount: number }[];
  readonly uncoveredSummary?: { totalFiles: number; totalDirectories: number };
}> {
  const loaded = await loadSpecBundle(root, options);
  const evaluation = evaluateLoaded(loaded);
  const diagnostics: Diagnostic[] = [...evaluation.diagnostics];
  const warn = (code: string, file: string, message: string, fix: string, line?: number) =>
    diagnostics.push(
      createDiagnostic({
        code,
        severity: "warning",
        file,
        ...(line !== undefined ? { field: `line ${line}` } : {}),
        message,
        fix,
      }),
    );
  const inspectReq = (req: Pick<Requirement, "anchors" | "id" | "path" | "line">): void => {
    if (req.anchors.length === 0)
      warn(
        "AUDIT_UNVERIFIED_REQUIREMENT",
        req.path,
        `${req.id} has no verification anchor.`,
        "Attach real test, story, check or explicit manual verification.",
        req.line,
      );
  };
  for (const spec of evaluation.index.livingSpecs) {
    const bloat = auditBloat(spec, evaluation.index.config);
    if (bloat) diagnostics.push(bloat);
    for (const req of spec.requirements) inspectReq(req);
  }
  for (const change of evaluation.index.changes) {
    for (const delta of change.deltas) if (delta.operation !== "REMOVED") inspectReq(delta);
  }
  const anchors = [
    ...evaluation.index.livingSpecs.flatMap((spec) => spec.anchors),
    ...evaluation.index.changes.flatMap((change) => change.anchors),
  ];
  const runnerTests = options.runnerTests === undefined ? undefined : new Set(options.runnerTests);
  for (const anchor of anchors) {
    if (anchor.kind === "manual")
      warn(
        "AUDIT_MANUAL_ANCHOR",
        anchor.path,
        `Manual verification: ${anchor.value}.`,
        "Confirm the manual receipt during review.",
        anchor.line,
      );
    if (
      anchor.kind === "test" &&
      runnerTests !== undefined &&
      !runnerTests.has(anchor.value) &&
      !runnerTests.has("test:" + anchor.value)
    ) {
      warn(
        "AUDIT_TEST_NOT_IN_INVENTORY",
        anchor.path,
        `Test anchor is not in the supplied runner inventory: ${anchor.value}.`,
        "Confirm the test is enabled in the relevant runner configuration.",
        anchor.line,
      );
    }
  }
  const areas = Object.entries(evaluation.index.config.areas ?? {}).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const overlappingFiles: { file: string; areas: string[] }[] = [];
  const uncovered = new Map<string, number>();
  if (areas.length) {
    const oldConfig = parseSpecConfig(loaded.bundle.headFiles?.[SPEC_CONFIG_PATH]).config;
    try {
      const paths = await gitText(loaded.root, ["ls-files", "-z", "--cached"]);
      for (const file of [...new Set(paths.split("\0").filter(Boolean))].toSorted()) {
        if (
          file.startsWith("specs/") ||
          file.startsWith("docs/") ||
          isMarkdownPath(file) ||
          isSpecSetPath(file, oldConfig, evaluation.index.config)
        )
          continue;
        try {
          if (!repoEntry(loaded.root, file)?.isFile()) continue;
        } catch {
          continue; // Exclude non-regular paths, including symlink ancestors.
        }
        const matches = areas
          .filter(([, area]) => area.paths.some((glob) => matchSpecGlob(file, glob)))
          .map(([name]) => name);
        if (matches.length > 1 && overlappingFiles.length < 100)
          overlappingFiles.push({ file, areas: matches });
        if (matches.length === 0) {
          const directory = file.includes("/") ? file.split("/")[0]! : ".";
          uncovered.set(directory, (uncovered.get(directory) ?? 0) + 1);
        }
      }
    } catch (error) {
      diagnostics.push(gitIssue(error as Error));
    }
  }
  return {
    evaluation,
    diagnostics: sortDiagnostics(diagnostics),
    ...(overlappingFiles.length ? { overlappingFiles } : {}),
    ...(uncovered.size
      ? {
          uncoveredAreas: [...uncovered]
            .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .slice(0, 100)
            .map(([directory, fileCount]) => ({ directory, fileCount })),
          uncoveredSummary: {
            totalFiles: [...uncovered.values()].reduce((a, b) => a + b, 0),
            totalDirectories: uncovered.size,
          },
        }
      : {}),
  };
}
