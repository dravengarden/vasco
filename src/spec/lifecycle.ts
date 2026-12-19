// Explicit SDD mutations and read-only lifecycle inspection: scaffold, optional
// proposal draft, non-shipped drop, historical archive lookup, and hygiene audit.
// Never commits automatically.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "../core/git.ts";
import { isMarkdownPath, isSpecSetPath } from "../doc/graph.ts";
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
  type SpecChange,
  type SpecConfig,
} from "../dsl/spec-contracts.ts";
import { evaluateLoaded, gitIssue, loadSpecBundle, type LoadSpecOptions } from "./bundle.ts";
import { createRepoText, ensureRepoDir, repoEntry } from "./filesystem.ts";
import { closedChangeTrailers, droppedChangeTrailers, gitText, headCommit } from "./git-data.ts";
import { readClosedArchive, type ArchivedChange } from "./history.ts";
import { indexSpecs } from "./indexer.ts";
import type { ChangePackage, EvalBundleResult, Requirement } from "./model.ts";
import {
  changeDirectoryId,
  DEFAULT_PROTECTED_PATHS,
  isLivingSpecPath,
  matchSpecGlob,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "./paths.ts";
import { parseChangeSpec, parseSpecConfig } from "./pure.ts";
import { loadSpecTemplate, SPEC_README } from "./templates.ts";
import { auditBloat } from "./validation.ts";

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

export async function specStatus(
  root: string,
  options: LoadSpecOptions = {},
): Promise<EvalBundleResult> {
  return evaluateLoaded(await loadSpecBundle(root, { ...options, includeStatus: true }));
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

/** Read a historical Vasco-Closed C^1 archive selected by its structured trailer. */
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
      "Historical archive lookup requires a unique Vasco-Closed trailer in local Git history.",
    );
  const result = await readClosedArchive(root, entry.commit, id);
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
