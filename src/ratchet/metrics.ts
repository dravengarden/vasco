// Deterministic metric evaluation over tree-addressed snapshots.
// Built-in metrics read only regular tracked blobs from the snapshot; external metrics
// read tree-bound JSON files from the worktree with strict containment checks.

import { closeSync, constants, openSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { checkDocLinks } from "../doc/check.ts";
import { buildDocGraph, isDocSpecMetadata, isMarkdownPath, localLink } from "../doc/graph.ts";
import { createDiagnostic, hasDiagnosticErrors, type Diagnostic } from "../dsl/diagnostics.ts";
import { assertContainedRegularFile } from "../dsl/fs-guard.ts";
import {
  validateExternalRatchetResult,
  type RatchetConfig,
  type RatchetDefinition,
  type RatchetExternalResultFile,
} from "../dsl/ratchet-contracts.ts";
import type { JsonValue } from "../dsl/schema.ts";
import { decodeSpecText } from "../spec/digest.ts";
import { isLivingSpecPath, matchSpecGlob, SPEC_CONFIG_PATH } from "../spec/paths.ts";
import { indexBundle, parseSpecConfig } from "../spec/pure.ts";
import type { RatchetSnapshot, SnapshotBlobReader } from "./snapshot.ts";

export interface MetricEvaluationResult {
  readonly values: ReadonlyMap<string, number>;
  readonly diagnostics: readonly Diagnostic[];
}

export function countTextLines(text: string): number {
  const lines = text.split(/\r\n?|\n/);
  return lines.length - (lines.at(-1) === "" ? 1 : 0);
}

interface SpecMetricSummary {
  readonly unverifiedRequirements: number;
  readonly bloatFindings: number;
  readonly maxLines: number;
}

async function computeSpecMetrics(reader: SnapshotBlobReader): Promise<SpecMetricSummary> {
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  const configEntry = reader.entry(SPEC_CONFIG_PATH);
  let configText: string | undefined;
  if (configEntry !== undefined) {
    configText = await reader.readText(SPEC_CONFIG_PATH);
    files[SPEC_CONFIG_PATH] = configText;
  }
  const config = parseSpecConfig(configText).config;
  for (const path of reader.regularPaths()) {
    if (isLivingSpecPath(path, config)) {
      files[path] = await reader.readText(path);
    }
  }
  const { index, diagnostics } = indexBundle(files);
  let unverifiedRequirements = 0;
  let maxLines = 0;
  for (const spec of index.livingSpecs) {
    if (spec.lineCount > maxLines) maxLines = spec.lineCount;
    for (const req of spec.requirements) {
      if (req.anchors.length === 0) unverifiedRequirements++;
    }
  }
  const bloatFindings = diagnostics.filter((d) => d.code === "SPEC_L1_BLOAT").length;
  return { unverifiedRequirements, bloatFindings, maxLines };
}

async function computeDocBrokenLinks(reader: SnapshotBlobReader): Promise<number> {
  const paths = reader.regularPaths();
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const path of paths) {
    if (isMarkdownPath(path) || isDocSpecMetadata(path)) {
      files[path] = await reader.readText(path);
    }
  }
  const graph = buildDocGraph({ files, paths });
  // Preload any non-Markdown regular snapshot blobs referenced by fragments (#L... or .html#id).
  const extraTexts = new Map<string, string | undefined>();
  for (const doc of graph.documents.values()) {
    for (const link of doc.ast.links) {
      const ref = localLink(doc, link);
      if (ref === undefined || ref.fragment === undefined) continue;
      if (graph.documents.has(ref.targetFile) || extraTexts.has(ref.targetFile)) continue;
      if (!graph.paths.has(ref.targetFile)) continue;
      try {
        extraTexts.set(ref.targetFile, await reader.readText(ref.targetFile));
      } catch {
        extraTexts.set(ref.targetFile, undefined);
      }
    }
  }
  const links = checkDocLinks(
    graph,
    (path) => graph.documents.get(path)?.source ?? extraTexts.get(path),
  );
  return links.filter((entry) => entry.problem === "path" || entry.problem === "anchor").length;
}

async function computeFileLines(
  reader: SnapshotBlobReader,
  globs: readonly string[],
  ratchetId: string,
  diagnostics: Diagnostic[],
): Promise<number | undefined> {
  let total = 0;
  for (const path of reader.regularPaths()) {
    if (!globs.some((glob) => matchSpecGlob(path, glob))) continue;
    try {
      const text = await reader.readText(path);
      total += countTextLines(text);
    } catch {
      diagnostics.push(
        createDiagnostic({
          code: "RATCHET_NON_UTF8_FILE",
          file: path,
          field: `ratchets.${ratchetId}`,
          message: `Matched file ${path} is not valid UTF-8 text for file.lines measurement.`,
          fix: "Exclude binary or non-UTF-8 files from `source.paths`, or fix the file encoding.",
        }),
      );
      return undefined;
    }
  }
  return total;
}

type LoadedExternalFile =
  | { readonly ok: true; readonly data: RatchetExternalResultFile }
  | { readonly ok: false; readonly diagnostic: Diagnostic };

function readExternalResultFile(
  realRoot: string,
  relPath: string,
  expectedTreeOid: string,
): LoadedExternalFile {
  const containment = assertContainedRegularFile(realRoot, relPath, relPath);
  if (containment.length > 0) {
    const first = containment[0];
    const isMissing = first?.code === "MISSING_FILE";
    return {
      ok: false,
      diagnostic: createDiagnostic({
        code: isMissing ? "RATCHET_RESULT_MISSING" : "RATCHET_RESULT_INVALID",
        file: relPath,
        message: isMissing
          ? `External ratchet result file ${relPath} does not exist.`
          : `External ratchet result file ${relPath} failed containment check: ${first?.message ?? "invalid file"}`,
        fix: isMissing
          ? `Run the project gate that produces ${relPath} bound to tree ${expectedTreeOid}.`
          : `Write ${relPath} as a regular file inside the repository without symlinks.`,
      }),
    };
  }

  let rawText: string;
  try {
    const fullPath = resolve(realRoot, relPath);
    const fd = openSync(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      rawText = decodeSpecText(readFileSync(fd));
    } finally {
      closeSync(fd);
    }
  } catch {
    return {
      ok: false,
      diagnostic: createDiagnostic({
        code: "RATCHET_RESULT_INVALID",
        file: relPath,
        message: `External ratchet result file ${relPath} is unreadable or not valid UTF-8.`,
        fix: `Emit valid UTF-8 JSON to ${relPath}.`,
      }),
    };
  }

  let parsed: JsonValue;
  try {
    parsed = JSON.parse(rawText) as JsonValue;
  } catch {
    return {
      ok: false,
      diagnostic: createDiagnostic({
        code: "RATCHET_RESULT_INVALID",
        file: relPath,
        message: `External ratchet result file ${relPath} contains malformed JSON.`,
        fix: `Emit strict JSON { version: 1, tree, metrics } to ${relPath}.`,
      }),
    };
  }

  const schemaDiagnostics = validateExternalRatchetResult(parsed, relPath);
  if (hasDiagnosticErrors(schemaDiagnostics)) {
    const first = schemaDiagnostics[0];
    return {
      ok: false,
      diagnostic: createDiagnostic({
        code: "RATCHET_RESULT_INVALID",
        file: relPath,
        ...(first?.field !== undefined ? { field: first.field } : {}),
        message: `External ratchet result file ${relPath} failed schema validation: ${first?.message ?? "invalid schema"}`,
        fix: `Emit { "version": 1, "tree": "${expectedTreeOid}", "metrics": { ... } } to ${relPath}.`,
      }),
    };
  }

  const result = parsed as typeof parsed & RatchetExternalResultFile;
  if (result.tree !== expectedTreeOid) {
    return {
      ok: false,
      diagnostic: createDiagnostic({
        code: "RATCHET_RESULT_TREE_MISMATCH",
        file: relPath,
        field: "tree",
        message: `External ratchet result file ${relPath} was produced for a different Git tree snapshot.`,
        got: result.tree,
        expected: expectedTreeOid,
        fix: `Regenerate ${relPath} against the current snapshot tree ${expectedTreeOid} (from \`vasco ratchet snapshot\`).`,
      }),
    };
  }

  return { ok: true, data: result };
}

/** Measure all declared ratchets in `config` over `snapshot`. */
export async function evaluateRatchetMetrics(
  root: string,
  snapshot: RatchetSnapshot,
  reader: SnapshotBlobReader,
  config: RatchetConfig,
  onlyIds?: ReadonlySet<string>,
): Promise<MetricEvaluationResult> {
  const values = new Map<string, number>();
  const diagnostics: Diagnostic[] = [];
  const realRoot = realpathSync(root);

  const ids = Object.keys(config.ratchets)
    .filter((id) => onlyIds === undefined || onlyIds.has(id))
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  let specSummary: SpecMetricSummary | undefined;
  let docBrokenLinks: number | undefined;
  const externalCache = new Map<string, LoadedExternalFile>();
  const emittedExternalErrors = new Set<string>();

  const loadSpecSummary = async (): Promise<SpecMetricSummary> => {
    if (specSummary === undefined) {
      specSummary = await computeSpecMetrics(reader);
    }
    return specSummary;
  };

  const loadDocBrokenLinks = async (): Promise<number> => {
    if (docBrokenLinks === undefined) {
      docBrokenLinks = await computeDocBrokenLinks(reader);
    }
    return docBrokenLinks;
  };

  for (const id of ids) {
    const def: RatchetDefinition | undefined = config.ratchets[id];
    if (def === undefined) continue;
    const source = def.source;
    if (source.kind === "builtin") {
      try {
        switch (source.metric) {
          case "spec.unverified_requirements":
            values.set(id, (await loadSpecSummary()).unverifiedRequirements);
            break;
          case "spec.bloat_findings":
            values.set(id, (await loadSpecSummary()).bloatFindings);
            break;
          case "spec.max_lines":
            values.set(id, (await loadSpecSummary()).maxLines);
            break;
          case "doc.broken_links":
            values.set(id, await loadDocBrokenLinks());
            break;
          case "file.lines": {
            const total = await computeFileLines(reader, source.paths, id, diagnostics);
            if (total !== undefined) values.set(id, total);
            break;
          }
        }
      } catch (error) {
        diagnostics.push(
          createDiagnostic({
            code: "RATCHET_METRIC_ERROR",
            file: "vasco.ratchets.ts",
            field: `ratchets.${id}`,
            message: `Could not evaluate built-in metric ${source.metric}: ${error instanceof Error ? error.message : String(error)}`,
            fix: "Ensure tracked files in the snapshot are valid UTF-8 and intact.",
          }),
        );
      }
      continue;
    }

    let loaded = externalCache.get(source.resultFile);
    if (loaded === undefined) {
      loaded = readExternalResultFile(realRoot, source.resultFile, snapshot.treeOid);
      externalCache.set(source.resultFile, loaded);
    }
    if (!loaded.ok) {
      if (!emittedExternalErrors.has(source.resultFile)) {
        emittedExternalErrors.add(source.resultFile);
        diagnostics.push(loaded.diagnostic);
      }
      continue;
    }
    if (!Object.hasOwn(loaded.data.metrics, source.metric)) {
      diagnostics.push(
        createDiagnostic({
          code: "RATCHET_RESULT_INVALID",
          file: source.resultFile,
          field: `metrics.${source.metric}`,
          message: `External result file ${source.resultFile} is missing metric key ${JSON.stringify(source.metric)} required by ratchet ${JSON.stringify(id)}.`,
          fix: `Emit numeric key ${JSON.stringify(source.metric)} inside \`metrics\` in ${source.resultFile}.`,
        }),
      );
      continue;
    }
    const raw = loaded.data.metrics[source.metric];
    if (raw === undefined) continue;
    values.set(id, Object.is(raw, -0) ? 0 : raw);
  }

  return { values, diagnostics };
}
