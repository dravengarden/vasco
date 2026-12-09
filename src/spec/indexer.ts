// Fast on-demand, in-memory index; no committed index or generated state.
import type { Diagnostic } from "../dsl/diagnostics.ts";
import { uniqueDiagnostics } from "./bundle.ts";
import { readSpecFiles } from "./filesystem.ts";
import type { Anchor, ChangePackage, LivingSpec, SpecIndex } from "./model.ts";
import { matchSpecGlob, pathWithin } from "./paths.ts";
import { indexBundle } from "./pure.ts";

export interface SpecIndexResult {
  readonly index: SpecIndex;
  readonly diagnostics: readonly Diagnostic[];
}

export function indexSpecs(root: string): SpecIndexResult {
  const source = readSpecFiles(root);
  const parsed = indexBundle(source.files);
  return {
    ...parsed,
    diagnostics: uniqueDiagnostics([...source.diagnostics, ...parsed.diagnostics]),
  };
}

export interface SpecContextResult {
  readonly areas: readonly string[];
  readonly livingSpecs: readonly LivingSpec[];
  readonly changes: readonly ChangePackage[];
  readonly diagnostics: readonly Diagnostic[];
}

function intersects(a: string, b: string): boolean {
  return pathWithin(a, b) || pathWithin(b, a);
}

export function contextForIndex(
  index: SpecIndex,
  paths: readonly string[],
  diagnostics: readonly Diagnostic[] = [],
): SpecContextResult {
  const areas = new Set<string>();
  for (const [name, area] of Object.entries(index.config.areas ?? {})) {
    if (
      paths.some(
        (path) =>
          area.paths.some((glob) => matchSpecGlob(path, glob)) ||
          area.specs.some((spec) => intersects(path, spec)),
      )
    )
      areas.add(name);
  }
  if (Object.keys(index.config.areas ?? {}).length === 0) {
    for (const area of new Set([
      ...index.livingSpecs.flatMap((spec) => spec.areas),
      ...index.changes.flatMap((change) => change.meta.areas),
    ])) {
      if (paths.some((path) => path.split("/").includes(area))) areas.add(area);
    }
  }
  // Only direct path matches can establish areas. A shared architecture spec
  // or a change targeting it may be relevant without making its other areas
  // relevant too.
  const directSpecs = index.livingSpecs.filter((spec) =>
    paths.some((path) => intersects(path, spec.path)),
  );
  const directChanges = new Set(
    index.changes.filter((change) =>
      paths.some(
        (path) =>
          intersects(path, change.dir) ||
          change.meta.targets.some((target) => intersects(path, target)),
      ),
    ),
  );
  for (const spec of directSpecs) for (const area of spec.areas) areas.add(area);
  for (const change of directChanges) for (const area of change.meta.areas) areas.add(area);

  const relevantSpecs = new Set([
    ...directSpecs,
    ...index.livingSpecs.filter((spec) => spec.areas.some((area) => areas.has(area))),
  ]);
  const relevantTargets = new Set([...relevantSpecs].map((spec) => spec.path));
  const changes = index.changes.filter(
    (change) =>
      directChanges.has(change) ||
      change.meta.areas.some((area) => areas.has(area)) ||
      change.meta.targets.some((target) => relevantTargets.has(target)),
  );
  for (const change of changes) {
    for (const spec of index.livingSpecs) {
      if (change.meta.targets.includes(spec.path)) relevantSpecs.add(spec);
    }
  }
  const livingSpecs = index.livingSpecs.filter((spec) => relevantSpecs.has(spec));
  const relevantPaths = new Set([
    ...livingSpecs.map((spec) => spec.path),
    ...changes.flatMap((change) => [change.metadataPath, change.markdownPath]),
  ]);
  return {
    areas: [...areas].toSorted(),
    livingSpecs,
    changes,
    diagnostics: diagnostics.filter(
      (diagnostic) => diagnostic.severity === "error" || relevantPaths.has(diagnostic.file),
    ),
  };
}

export function context(root: string, paths: readonly string[]): SpecContextResult {
  const result = indexSpecs(root);
  return contextForIndex(result.index, paths, result.diagnostics);
}

export interface SpecQueryMatch {
  readonly kind: "living-spec" | "requirement" | "change" | "delta";
  readonly id?: string;
  readonly legacyAlias?: string;
  readonly title: string;
  readonly path: string;
  readonly line?: number;
  readonly areas: readonly string[];
  readonly anchors: readonly Anchor[];
  readonly changeId?: string;
}

export interface SpecQueryResult {
  readonly matches: readonly SpecQueryMatch[];
  readonly diagnostics: readonly Diagnostic[];
}

function anchorText(anchors: readonly Anchor[]): readonly string[] {
  return anchors.map((anchor) => `${anchor.kind}:${anchor.value}`);
}

export function queryIndex(index: SpecIndex, term: string): readonly SpecQueryMatch[] {
  const needle = term.trim().toLowerCase();
  if (needle === "") return [];
  const matches: SpecQueryMatch[] = [];
  const contains = (values: readonly (string | undefined)[]) =>
    values.some((value) => value?.toLowerCase().includes(needle) === true);

  for (const spec of index.livingSpecs) {
    if (contains([spec.path, spec.title, ...spec.areas, ...anchorText(spec.anchors)]))
      matches.push({
        kind: "living-spec",
        title: spec.title,
        path: spec.path,
        areas: spec.areas,
        anchors: spec.anchors,
      });
    for (const req of spec.requirements) {
      if (contains([req.id, req.legacyAlias, req.title, ...spec.areas, ...anchorText(req.anchors)]))
        matches.push({
          kind: "requirement",
          id: req.id,
          ...(req.legacyAlias !== undefined ? { legacyAlias: req.legacyAlias } : {}),
          title: req.title,
          path: req.path,
          line: req.line,
          areas: spec.areas,
          anchors: req.anchors,
        });
    }
  }
  for (const change of index.changes) {
    if (
      contains([
        change.meta.id,
        change.meta.title,
        change.meta.kind,
        ...change.meta.areas,
        ...change.meta.targets,
        ...anchorText(change.anchors),
      ])
    )
      matches.push({
        kind: "change",
        id: change.meta.id,
        title: change.meta.title,
        path: change.markdownPath,
        areas: change.meta.areas,
        anchors: change.anchors,
      });
    for (const delta of change.deltas) {
      if (
        contains([
          delta.id,
          delta.legacyAlias,
          delta.title,
          ...change.meta.areas,
          ...anchorText(delta.anchors),
        ])
      )
        matches.push({
          kind: "delta",
          id: delta.id,
          ...(delta.legacyAlias !== undefined ? { legacyAlias: delta.legacyAlias } : {}),
          title: delta.title,
          path: delta.path,
          line: delta.line,
          areas: change.meta.areas,
          anchors: delta.anchors,
          changeId: change.meta.id,
        });
    }
  }
  return matches;
}

export function query(root: string, term: string): SpecQueryResult {
  const result = indexSpecs(root);
  return { matches: queryIndex(result.index, term), diagnostics: result.diagnostics };
}
