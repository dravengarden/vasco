// Project the live close plan without applying edits, staging, or creating a checkout.
import { runReadOnlyGitBytes } from "../core/git.ts";
import {
  buildDocGraph,
  checkDocLinks,
  checkDocuments,
  docTextReader,
  loadDocSnapshot,
  type DocSnapshot,
} from "../doc/index.ts";
import { sortDiagnostics, type Diagnostic } from "../dsl/diagnostics.ts";
import { uniqueDiagnostics, type LoadedSpecBundle } from "./bundle.ts";
import { decodeSpecText } from "./digest.ts";
import { assertSnapshots, type TextEdit } from "./edits.ts";
import { repoEntry } from "./filesystem.ts";
import type {
  ChangePackage,
  DeltaEntry,
  EvalBundleResult,
  LivingSpec,
  RequirementBlock,
} from "./model.ts";
import { evalBundle } from "./pure.ts";
import { auditBloat, deltaIntegrated, requirementsById } from "./validation.ts";

export type CloseLocation = Pick<RequirementBlock, "path" | "line" | "endLine">;

interface Mapping {
  readonly reqId: string;
  readonly operation: DeltaEntry["operation"];
  readonly source: CloseLocation;
  readonly destination: CloseLocation;
  readonly integrated: boolean;
}

interface Patch {
  readonly path: string;
  readonly action: "modify" | "delete";
  readonly diff: string;
}

export interface ClosePreview {
  readonly id: string;
  readonly checkpointCommit: string;
  readonly ok: boolean;
  readonly mappings: readonly Mapping[];
  readonly files: readonly Patch[];
  readonly preExisting: readonly Diagnostic[];
  readonly resulting: readonly Diagnostic[];
  readonly blockers: readonly Diagnostic[];
}

interface PreparedClose {
  readonly loaded: LoadedSpecBundle;
  readonly change: ChangePackage;
  readonly checkpointCommit: string;
  readonly edits: readonly TextEdit[];
  readonly evaluated: EvalBundleResult;
  readonly integrated: EvalBundleResult;
  readonly headSpecs: readonly LivingSpec[];
  readonly blockers: readonly Diagnostic[];
}

function location({ path, line, endLine }: RequirementBlock): CloseLocation {
  return { path, line, endLine };
}

function mappings({ evaluated, integrated, headSpecs, change }: PreparedClose): Mapping[] {
  const before = requirementsById(evaluated.index.livingSpecs);
  const after = requirementsById(integrated.index.livingSpecs);
  const baseline = requirementsById(headSpecs);
  return change.deltas.map((delta) => {
    const prior = baseline.get(delta.id)?.[0];
    const destination = delta.operation === "REMOVED" ? prior : after.get(delta.id)?.[0];
    if (!destination) throw new Error(`Cannot locate projected requirement ${delta.id}.`);
    return {
      reqId: delta.id,
      operation: delta.operation,
      source: location(delta),
      destination: location(destination),
      integrated: deltaIntegrated(change, delta, before.get(delta.id) ?? [], prior),
    };
  });
}

// Git reads one regular working file and compares it to stdin or /dev/null.
// No temporary files, object writes, index updates or external diff drivers.
async function patch(root: string, path: string, after?: string): Promise<Patch> {
  if (!repoEntry(root, path)?.isFile()) throw new Error(`Cannot preview non-regular file ${path}.`);
  const deletion = after === undefined;
  const result = await runReadOnlyGitBytes(
    [
      "diff",
      "--no-index",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--unified=3",
      ...(deletion ? [] : ["--text"]),
      "--",
      path,
      deletion ? "/dev/null" : "-",
    ],
    { cwd: root, ...(deletion ? {} : { stdin: new TextEncoder().encode(after) }) },
  );
  if (result.exitCode !== 1 || result.timedOut || result.stdoutTruncated)
    throw new Error(`Could not generate a complete patch for ${path}: ${result.stderr.trim()}`);
  const diff = decodeSpecText(result.stdout);
  if (deletion) return { path, action: "delete", diff };
  // Stdin has no filename, mode or blob ID. Keep the real source header
  // (including Git path quoting) and hunks, and give both sides the same path.
  const header = /^--- ("?a\/[^\n]+)\n\+\+\+ b\/-\n/m.exec(diff);
  if (!header?.[1]) throw new Error(`Missing unified diff header for ${path}.`);
  const source = header[1];
  const target = source.replace(/^("?)a\//, "$1b/");
  return {
    path,
    action: "modify",
    diff: `--- ${source}\n+++ ${target}\n${diff.slice(header.index + header[0].length)}`,
  };
}

function findings(root: string, evaluation: EvalBundleResult, snapshot: DocSnapshot): Diagnostic[] {
  const { index, diagnostics } = evaluation;
  const anchors = diagnostics.filter((d) => d.code.endsWith("_ANCHOR"));
  const bloat = diagnostics.filter((d) => d.code === "SPEC_L1_BLOAT");
  for (const file of index.livingSpecs) {
    const warning = auditBloat(file, index.config);
    if (warning) bloat.push(warning);
  }
  const links = checkDocLinks(snapshot.graph, docTextReader(root, snapshot));
  const broken = checkDocuments(snapshot.graph, links).diagnostics.filter(
    (d) => d.code === "DOC_BROKEN_LINK" || d.code === "DOC_BROKEN_ANCHOR",
  );
  return [...anchors, ...sortDiagnostics(bloat), ...uniqueDiagnostics(broken)];
}

export async function buildClosePreview(plan: PreparedClose): Promise<ClosePreview> {
  const { loaded, change, edits, checkpointCommit, evaluated, blockers } = plan;
  const { root, bundle } = loaded;
  const before = await loadDocSnapshot(root);
  if (before.diagnostics.length)
    throw new Error(before.diagnostics.map((d) => `${d.file}: ${d.message}`).join("\n"));
  const removed = [...loaded.headTree.keys()].filter((path) => path.startsWith(change.dir + "/"));
  // The map guard can validate an already-current index. Like applyTextEdits,
  // keep it in the snapshot checks but omit it from the patch.
  const changes = new Map<string, string | undefined>();
  for (const { path, before: original, after } of edits)
    if (original !== after) changes.set(path, after);
  for (const path of removed) changes.set(path, undefined);
  const files: Patch[] = [];
  const docs = { ...before.files };
  const paths = new Set(before.graph.paths);
  const sources = { ...bundle.files };
  for (const path of [...changes.keys()].toSorted()) {
    const after = changes.get(path);
    files.push(await patch(root, path, after));
    if (after === undefined) {
      delete docs[path];
      delete sources[path];
      paths.delete(path);
    } else {
      docs[path] = after;
      sources[path] = after;
      paths.add(path);
    }
  }
  assertSnapshots(root, edits);
  // Evaluate the post-deletion snapshot separately from the integrated
  // (package still present) validation that decides whether close can run.
  const projected = evalBundle({ ...bundle, files: sources }, undefined, loaded.references);
  const graph = buildDocGraph({
    files: docs,
    paths: [...paths],
    headConfig: before.graph.headConfig,
  });
  return {
    id: change.meta.id,
    checkpointCommit,
    ok: blockers.length === 0,
    mappings: mappings(plan),
    files,
    preExisting: findings(root, evaluated, before),
    resulting: findings(root, projected, { graph, files: docs, diagnostics: [] }),
    blockers,
  };
}
