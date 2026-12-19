// Read-only reader for historical Vasco-Closed C^1 archives.
// Never enforces per-commit write barriers or approval receipts.
import { createDiagnostic, hasDiagnosticErrors, type Diagnostic } from "../dsl/diagnostics.ts";
import { parseInertTsContract, type AllowedHelperImport } from "../dsl/inert-parser.ts";
import { isPlainObject, type JsonValue } from "../dsl/schema.ts";
import {
  SPEC_CHANGE_ID_PATTERN,
  validateSpecChange,
  validateSpecConfig,
  type SpecChange,
  type SpecConfig,
} from "../dsl/spec-contracts.ts";
import { canonicalSpecDigest } from "./digest.ts";
import { commitParents, readTree, readTreeText, type GitTree } from "./git-data.ts";
import { parseSpecMarkdown } from "./markdown.ts";
import type { ChangePackage } from "./model.ts";
import {
  changeDirectoryId,
  DEFAULT_CONFIG,
  pathWithin,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "./paths.ts";

export interface ArchivedChange {
  readonly id: string;
  readonly closingCommit: string;
  readonly checkpointCommit: string;
  readonly change: ChangePackage;
}

export interface ArchiveResult {
  readonly archive?: ArchivedChange;
  readonly diagnostics: readonly Diagnostic[];
}

function commitIssue(commit: string, code: string, message: string, fix: string): Diagnostic {
  return createDiagnostic({ code, file: `commit:${commit}`, message, fix });
}

function helperImports(helperName: string, depth: number): readonly AllowedHelperImport[] {
  const relative = "../".repeat(depth);
  return [
    { modulePath: "vasco/dsl", helperName },
    ...[".vasco/dsl", "src/dsl", "schema/vasco-dsl"].flatMap((dir) =>
      ["spec-contracts.ts", "index.ts"].map((file) => ({
        modulePath: relative + dir + "/" + file,
        helperName,
      })),
    ),
  ];
}

/** Strip retired historical SpecConfig fields when reading C^1 archive snapshots. */
function stripHistoricalConfig(value: JsonValue): JsonValue {
  if (!isPlainObject(value) || !isPlainObject(value.kinds)) return value;
  const kinds: Record<string, JsonValue> = {};
  for (const [name, entry] of Object.entries(value.kinds)) {
    if (isPlainObject(entry)) {
      const { requireApproval: _ra, requireLivingSpecDelta: _rlsd, ...rest } = entry;
      kinds[name] = rest;
    } else {
      kinds[name] = entry;
    }
  }
  return { ...value, kinds };
}

/** Strip retired historical approval/amendment receipt fields when reading C^1 archive snapshots. */
function stripHistoricalChange(value: JsonValue): JsonValue {
  if (!isPlainObject(value)) return value;
  const { approved: _approved, amendments: _amendments, ...rest } = value;
  return rest;
}

async function historicalConfigAt(
  root: string,
  commit: string,
): Promise<{ readonly config: SpecConfig; readonly diagnostics: readonly Diagnostic[] }> {
  const entry = (await readTree(root, commit, [SPEC_CONFIG_PATH])).get(SPEC_CONFIG_PATH);
  if (entry === undefined) return { config: DEFAULT_CONFIG, diagnostics: [] };
  const source = await readTreeText(root, entry);
  const parsed = parseInertTsContract(source.replace(/^\uFEFF/, ""), {
    file: SPEC_CONFIG_PATH,
    allowedHelpers: helperImports("defineSpecConfig", 1),
  });
  if (!parsed.ok) return { config: DEFAULT_CONFIG, diagnostics: parsed.diagnostics };
  const normalized = stripHistoricalConfig(parsed.value);
  const diagnostics = validateSpecConfig(normalized, SPEC_CONFIG_PATH);
  return {
    config: hasDiagnosticErrors(diagnostics)
      ? DEFAULT_CONFIG
      : (normalized as typeof normalized & SpecConfig),
    diagnostics,
  };
}

export function parseHistoricalChangeSpec(
  dir: string,
  markdown: string,
  metadata: string,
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
          fix: "Verify the historical archive directory name.",
        }),
      ],
    };
  }
  const parsed = parseInertTsContract(metadata.replace(/^\uFEFF/, ""), {
    file: metadataPath,
    allowedHelpers: helperImports("defineSpecChange", 3),
  });
  if (!parsed.ok) return { diagnostics: parsed.diagnostics };
  const normalized = stripHistoricalChange(parsed.value);
  diagnostics.push(...validateSpecChange(normalized, metadataPath, id, config));
  if (hasDiagnosticErrors(diagnostics)) return { diagnostics };
  const meta = normalized as typeof normalized & SpecChange;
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
      state: "Draft",
    },
    diagnostics,
  };
}

function matchingDirs(tree: GitTree, id: string): string[] {
  const dirs = new Set<string>();
  for (const path of tree.keys()) {
    if (!path.startsWith(SPEC_CHANGES_DIR + "/")) continue;
    const dir = path.split("/").slice(0, 3).join("/");
    if (changeDirectoryId(dir) === id) dirs.add(dir);
  }
  return [...dirs].toSorted();
}

/** Read a historical Vasco-Closed trailer's C^1 snapshot and verify C deleted the package. */
export async function readClosedArchive(
  root: string,
  commit: string,
  id: string,
): Promise<ArchiveResult> {
  const diagnostics: Diagnostic[] = [];
  const issue = (code: string, message: string, fix: string) =>
    commitIssue(commit, code, message, fix);
  if (!SPEC_CHANGE_ID_PATTERN.test(id)) {
    return {
      diagnostics: [
        issue(
          "INVALID_SPEC_TRAILER",
          "Vasco-Closed must contain exactly one change ID per trailer.",
          "Use Vasco-Closed: chg-<6char>.",
        ),
      ],
    };
  }
  try {
    const parent = (await commitParents(root, commit))[0];
    if (parent === undefined) {
      return {
        diagnostics: [
          issue(
            "CLOSURE_ARCHIVE_MISSING",
            `${id} has no retained first-parent checkpoint.`,
            "Verify the historical Vasco-Closed commit has a first parent containing the package.",
          ),
        ],
      };
    }
    const before = await readTree(root, parent, [SPEC_CHANGES_DIR]);
    const dirs = matchingDirs(before, id);
    const dir = dirs.length === 1 ? dirs[0] : undefined;
    const markdown = dir === undefined ? undefined : before.get(dir + "/spec.md");
    const metadata = dir === undefined ? undefined : before.get(dir + "/spec.ts");
    if (dir === undefined || markdown === undefined || metadata === undefined) {
      return {
        diagnostics: [
          issue(
            "CLOSURE_ARCHIVE_MISSING",
            `${id} has no unique complete spec.md/spec.ts package in C^1.`,
            "Verify the historical pre-close checkpoint commit includes both files.",
          ),
        ],
      };
    }
    const parsedConfig = await historicalConfigAt(root, parent);
    diagnostics.push(...parsedConfig.diagnostics);
    const parsed = parseHistoricalChangeSpec(
      dir,
      await readTreeText(root, markdown),
      await readTreeText(root, metadata),
      parsedConfig.config,
    );
    diagnostics.push(...parsed.diagnostics);
    if (parsed.change === undefined) return { diagnostics };
    const after = await readTree(root, commit, [SPEC_CHANGES_DIR]);
    if (
      [...after.keys()].some((path) => pathWithin(path, dir)) ||
      matchingDirs(after, id).length > 0
    ) {
      diagnostics.push(
        issue(
          "CLOSURE_NOT_DELETED",
          `${id} still has an active package in the closure commit.`,
          "Verify the closure commit removed the historical change directory.",
        ),
      );
    }
    return {
      archive: { id, closingCommit: commit, checkpointCommit: parent, change: parsed.change },
      diagnostics,
    };
  } catch (error) {
    diagnostics.push(
      issue(
        "CLOSURE_ARCHIVE_INVALID",
        (error as Error).message,
        "Inspect the historical C^1 archive commit for unreadable or invalid package files.",
      ),
    );
    return { diagnostics };
  }
}
