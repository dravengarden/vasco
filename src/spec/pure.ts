// Pure evaluation entrypoint. Never touches repository paths, starts Git, or
// executes any source supplied in the bundle. The CLI and external readers share this code.
import {
  createDiagnostic,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { parseInertTsContract, type AllowedHelperImport } from "../dsl/inert-parser.ts";
import { isPlainObject } from "../dsl/schema.ts";
import {
  isSpecRepoPath,
  isSpecTimestamp,
  SPEC_BLOB_PATTERN,
  SPEC_CHANGE_ID_PATTERN,
  validateSpecConfig,
  validateSpecChange,
  type SpecConfig,
  type SpecChange,
} from "../dsl/spec-contracts.ts";
import {
  canonicalRequirementHash,
  canonicalSpecDigest,
  decodeSpecText,
  deriveSpecState,
} from "./digest.ts";
import { parseSpecMarkdown } from "./markdown.ts";
import type {
  ChangePackage,
  ChangeStatus,
  EvalBundleResult,
  LivingSpec,
  RangeAreaEvidence,
  ReferenceEvidence,
  SpecBundle,
  SpecIndex,
} from "./model.ts";
import {
  areasForSpec,
  changeDirectoryId,
  DEFAULT_CONFIG,
  isLivingSpecPath,
  isSpecScaffoldPlaceholder,
  pathWithin,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "./paths.ts";
import { requirementsById, validateLivingSpecs, validateSpecIndex } from "./validation.ts";

function helperImports(helperName: string, depth: number): readonly AllowedHelperImport[] {
  const relative = "../".repeat(depth);
  return [
    { modulePath: "vasco/dsl", helperName },
    ...[".vasco/dsl", "src/dsl"].flatMap((dir) =>
      ["spec-contracts.ts", "index.ts"].map((file) => ({
        modulePath: relative + dir + "/" + file,
        helperName,
      })),
    ),
  ];
}

export function parseSpecConfig(source?: string): {
  readonly config: SpecConfig;
  readonly diagnostics: readonly Diagnostic[];
} {
  if (source === undefined) return { config: DEFAULT_CONFIG, diagnostics: [] };
  const parsed = parseInertTsContract(source.replace(/^\uFEFF/, ""), {
    file: SPEC_CONFIG_PATH,
    allowedHelpers: helperImports("defineSpecConfig", 1),
  });
  if (!parsed.ok) return { config: DEFAULT_CONFIG, diagnostics: parsed.diagnostics };
  const diagnostics = validateSpecConfig(parsed.value, SPEC_CONFIG_PATH);
  return {
    config: hasDiagnosticErrors(diagnostics)
      ? DEFAULT_CONFIG
      : (parsed.value as typeof parsed.value & SpecConfig),
    diagnostics,
  };
}

export function parseLivingSpec(
  path: string,
  text: string,
  config: SpecConfig = DEFAULT_CONFIG,
): {
  readonly spec: LivingSpec;
  readonly diagnostics: readonly Diagnostic[];
} {
  const parsed = parseSpecMarkdown(path, text, "living");
  return {
    spec: {
      path,
      title: parsed.title ?? path.split("/").at(-1)?.replace(/\.md$/, "") ?? path,
      areas: areasForSpec(path, config),
      text,
      lineCount: parsed.lineCount,
      requirements: parsed.requirements.map((req) => ({
        ...req,
        hash: canonicalRequirementHash(req.markdown),
      })),
      anchors: parsed.anchors,
    },
    diagnostics: parsed.diagnostics,
  };
}

export function parseChangeSpec(
  dir: string,
  markdown: string | undefined,
  metadata: string | undefined,
  config: SpecConfig = DEFAULT_CONFIG,
): { readonly change?: ChangePackage; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const id = changeDirectoryId(dir);
  const markdownPath = `${dir}/spec.md`;
  const metadataPath = `${dir}/spec.ts`;
  if (id === undefined) {
    return {
      diagnostics: [
        createDiagnostic({
          code: "INVALID_CHANGE_DIR",
          file: dir,
          message:
            "Change directory must be chg-<6 lowercase Crockford Base32 symbols>-<kebab-slug> under specs/changes/.",
          fix: "Rename the directory to match its spec.ts ID and a lowercase slug.",
        }),
      ],
    };
  }
  for (const [path, value] of [
    [markdownPath, markdown],
    [metadataPath, metadata],
  ] as const) {
    if (value === undefined)
      diagnostics.push(
        createDiagnostic({
          code: "MISSING_CHANGE_FILE",
          file: path,
          message: "Change package is incomplete.",
          fix: "Provide both spec.md and spec.ts.",
        }),
      );
  }
  if (markdown === undefined || metadata === undefined) return { diagnostics };
  const parsed = parseInertTsContract(metadata.replace(/^\uFEFF/, ""), {
    file: metadataPath,
    allowedHelpers: helperImports("defineSpecChange", 3),
  });
  if (!parsed.ok) return { diagnostics: [...diagnostics, ...parsed.diagnostics] };
  diagnostics.push(...validateSpecChange(parsed.value, metadataPath, id, config));
  if (hasDiagnosticErrors(diagnostics)) return { diagnostics };
  const meta = parsed.value as typeof parsed.value & SpecChange;
  const parsedMarkdown = parseSpecMarkdown(markdownPath, markdown, "change");
  diagnostics.push(...parsedMarkdown.diagnostics);
  const digest = canonicalSpecDigest(markdown, meta);
  return {
    change: {
      dir,
      markdownPath,
      metadataPath,
      meta,
      text: markdown,
      metadataText: metadata,
      helperImport: parsed.modulePath,
      exportName: parsed.exportName,
      deltas: parsedMarkdown.deltas,
      anchors: parsedMarkdown.anchors,
      digest,
      state: deriveSpecState(meta, digest),
    },
    diagnostics,
  };
}

/** Same digest implementation used by approve, status and the pure reader. */
export const computeDigest = canonicalSpecDigest;

function bundleIssue(diagnostics: Diagnostic[], file: string, message: string): void {
  diagnostics.push(
    createDiagnostic({
      code: "INVALID_SPEC_BUNDLE",
      file,
      message,
      fix: "Supply strictly decoded UTF-8 text keyed by clean repo-relative paths.",
    }),
  );
}

function checkedFiles(
  files: Readonly<Record<string, string>>,
  field: string,
  diagnostics: Diagnostic[],
): Record<string, string> {
  const checked: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!isPlainObject(files)) {
    bundleIssue(diagnostics, "<bundle>", `${field} must be a file map.`);
    return checked;
  }
  for (const [path, text] of Object.entries(files).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (!isSpecRepoPath(path) || typeof text !== "string") {
      bundleIssue(diagnostics, "<bundle>", `Invalid path or non-string file contents in ${field}.`);
      continue;
    }
    try {
      checked[path] = decodeSpecText(text);
    } catch {
      bundleIssue(diagnostics, path, "File is not valid UTF-8 text.");
    }
  }
  return checked;
}

function buildLivingSpecs(
  files: Readonly<Record<string, string>>,
  config: SpecConfig,
  diagnostics: Diagnostic[],
  alternateConfig?: SpecConfig,
): LivingSpec[] {
  const livingSpecs: LivingSpec[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (
      !isLivingSpecPath(path, config) &&
      (alternateConfig === undefined || !isLivingSpecPath(path, alternateConfig))
    )
      continue;
    const parsed = parseLivingSpec(path, text, config);
    diagnostics.push(...parsed.diagnostics);
    livingSpecs.push(parsed.spec);
  }
  return livingSpecs;
}

/** Parse the committed baseline under both the old and current path registrations. */
export function parseHeadSpecs(
  files: Readonly<Record<string, string>>,
  config: SpecConfig,
): {
  readonly specs: readonly LivingSpec[];
  readonly diagnostics: readonly Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const old = parseSpecConfig(files[SPEC_CONFIG_PATH]);
  diagnostics.push(...old.diagnostics);
  const specs = buildLivingSpecs(files, config, diagnostics, old.config);
  return { specs, diagnostics };
}

function buildIndex(
  files: Readonly<Record<string, string>>,
  config: SpecConfig,
  diagnostics: Diagnostic[],
): SpecIndex {
  const livingSpecs = buildLivingSpecs(files, config, diagnostics);
  const directories = new Set<string>();
  for (const path of Object.keys(files)) {
    if (isSpecScaffoldPlaceholder(path)) continue;
    if (pathWithin(path, "specs/archive")) {
      diagnostics.push(
        createDiagnostic({
          code: "SPEC_ARCHIVE_FORBIDDEN",
          file: path,
          message: "Closed changes belong in Git history, not in archive folders.",
          fix: "Preserve checkpoints and structured Vasco-Closed trailers.",
        }),
      );
    }
    if (!path.startsWith(SPEC_CHANGES_DIR + "/")) continue;
    const parts = path.split("/");
    if (parts.length > 3) directories.add(parts.slice(0, 3).join("/"));
    else
      diagnostics.push(
        createDiagnostic({
          code: "INVALID_CHANGE_DIR",
          file: path,
          message: "Only active change package directories belong in specs/changes/.",
          fix: "Move the file into an appropriate chg-<6char>-<slug> package.",
        }),
      );
  }
  const changes: ChangePackage[] = [];
  for (const dir of [...directories].toSorted()) {
    const parsed = parseChangeSpec(dir, files[dir + "/spec.md"], files[dir + "/spec.ts"], config);
    diagnostics.push(...parsed.diagnostics);
    if (parsed.change !== undefined) changes.push(parsed.change);
  }
  return { config, livingSpecs, changes };
}

/** Fast parsing/index path for live context/query, without optional source or Git evidence. */
export function indexBundle(files: Readonly<Record<string, string>>): {
  readonly index: SpecIndex;
  readonly diagnostics: readonly Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const checked = checkedFiles(files, "files", diagnostics);
  const parsed = parseSpecConfig(checked[SPEC_CONFIG_PATH]);
  diagnostics.push(...parsed.diagnostics);
  const index = buildIndex(checked, parsed.config, diagnostics);
  diagnostics.push(...validateLivingSpecs(index, requirementsById(index.livingSpecs)));
  return { index, diagnostics: sortDiagnostics(diagnostics) };
}

function changeStatus(
  change: ChangePackage,
  bundle: SpecBundle,
  refs?: ReferenceEvidence,
): ChangeStatus {
  const refStates = (change.meta.refs ?? []).flatMap((ref) => {
    const observation = refs?.observations.get(ref);
    return observation === undefined ? [] : [observation];
  });
  const blob = bundle.blobOids?.[change.markdownPath];
  return {
    id: change.meta.id,
    title: change.meta.title,
    kind: change.meta.kind,
    areas: change.meta.areas,
    targets: change.meta.targets,
    dir: change.dir,
    path: change.markdownPath,
    state: change.state,
    digest: change.digest,
    ...(blob !== undefined && SPEC_BLOB_PATTERN.test(blob) ? { blobOid: blob } : {}),
    ...(refStates.length ? { refStates } : {}),
    touched: bundle.touchedPaths?.some((path) => pathWithin(path, change.dir)) ?? false,
  };
}

function checkedStringList(
  value: readonly string[] | undefined,
  field: string,
  diagnostics: Diagnostic[],
  valid: (text: string) => boolean,
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !valid(entry))) {
    bundleIssue(diagnostics, "<bundle>", `${field} must be an array of valid strings.`);
    return [];
  }
  return value;
}

function checkedWorkspaceRefs(
  value: SpecBundle["workspaceRefs"],
  diagnostics: Diagnostic[],
): SpecBundle["workspaceRefs"] {
  if (value === undefined) return undefined;
  const refs: Record<string, readonly string[]> = Object.create(null) as Record<
    string,
    readonly string[]
  >;
  if (!isPlainObject(value)) {
    bundleIssue(diagnostics, "<bundle>", "workspaceRefs must be a project reference map.");
    return refs;
  }
  for (const [project, ids] of Object.entries(value)) {
    const checked = checkedStringList(
      ids,
      "workspaceRefs",
      diagnostics,
      (id) => SPEC_CHANGE_ID_PATTERN.test(id) || /^adr-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id),
    );
    if (checked !== undefined) refs[project] = checked;
  }
  return refs;
}

/** Parse, index and validate an entirely pre-read JSON bundle, with stable diagnostic ordering. */
export function evalBundle(
  input: SpecBundle,
  rangeEvidence?: RangeAreaEvidence,
  refs?: ReferenceEvidence,
): EvalBundleResult {
  const diagnostics: Diagnostic[] = [];
  if (!isPlainObject(input)) {
    bundleIssue(diagnostics, "<bundle>", "Expected a JSON bundle object.");
    input = { files: {} };
  }
  const files = checkedFiles(input.files, "files", diagnostics);
  const headFiles =
    input.headFiles === undefined
      ? undefined
      : checkedFiles(input.headFiles, "headFiles", diagnostics);
  const { config, diagnostics: configDiagnostics } = parseSpecConfig(files[SPEC_CONFIG_PATH]);
  diagnostics.push(...configDiagnostics);
  const index = buildIndex(files, config, diagnostics);
  let headSpecs: readonly LivingSpec[] = [];
  if (headFiles !== undefined) {
    const parsed = parseHeadSpecs(headFiles, config);
    diagnostics.push(...parsed.diagnostics);
    headSpecs = parsed.specs;
  }
  const closedChanges = checkedStringList(input.closedChanges, "closedChanges", diagnostics, (id) =>
    SPEC_CHANGE_ID_PATTERN.test(id),
  );
  const droppedChanges = checkedStringList(
    input.droppedChanges,
    "droppedChanges",
    diagnostics,
    (id) => SPEC_CHANGE_ID_PATTERN.test(id),
  );
  const touchedPaths = checkedStringList(input.touchedPaths, "touchedPaths", diagnostics, (path) =>
    isSpecRepoPath(path),
  );
  const workspaceRefs = checkedWorkspaceRefs(input.workspaceRefs, diagnostics);
  const checkTargets = checkedStringList(
    input.checkTargets,
    "checkTargets",
    diagnostics,
    (name) => name.trim() !== "" && !name.includes("\0"),
  );
  const blobOids =
    input.blobOids === undefined
      ? undefined
      : checkedFiles(input.blobOids, "blobOids", diagnostics);
  if (
    blobOids !== undefined &&
    Object.values(blobOids).some((oid) => !SPEC_BLOB_PATTERN.test(oid))
  ) {
    bundleIssue(diagnostics, "<bundle>", "blobOids values must be Git blob OIDs.");
  }
  const now = input.now !== undefined && isSpecTimestamp(input.now) ? input.now : undefined;
  if (input.now !== undefined && now === undefined)
    bundleIssue(diagnostics, "<bundle>", "now must be an RFC 3339 UTC timestamp.");
  const bundle: SpecBundle = {
    files,
    ...(headFiles !== undefined ? { headFiles } : {}),
    ...(closedChanges !== undefined ? { closedChanges } : {}),
    ...(droppedChanges !== undefined ? { droppedChanges } : {}),
    ...(touchedPaths !== undefined ? { touchedPaths } : {}),
    ...(workspaceRefs !== undefined ? { workspaceRefs } : {}),
    ...(checkTargets !== undefined ? { checkTargets } : {}),
    ...(blobOids !== undefined ? { blobOids } : {}),
    ...(now !== undefined ? { now } : {}),
  };
  const checked = validateSpecIndex(index, headSpecs, bundle, rangeEvidence, refs);
  diagnostics.push(...checked.diagnostics);
  return {
    index,
    status: index.changes.map((change) => changeStatus(change, bundle, refs)),
    diagnostics: sortDiagnostics(diagnostics),
    digests: Object.fromEntries(index.changes.map((change) => [change.meta.id, change.digest])),
    anchorFixes: checked.anchorFixes,
  };
}
