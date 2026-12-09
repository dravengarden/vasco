// Commit-by-commit Living Spec write barrier. Structured trailers are the only
// authorization markers; commit-message prose and squash commits cannot stand
// in for an archived first-parent checkpoint.
import { createDiagnostic, hasDiagnosticErrors, type Diagnostic } from "../dsl/diagnostics.ts";
import {
  isSpecChangePath,
  SPEC_CHANGE_ID_PATTERN,
  SPEC_REQUIREMENT_ID_PATTERN,
  type SpecConfig,
} from "../dsl/spec-contracts.ts";
import { gitIssue, uniqueDiagnostics } from "./bundle.ts";
import {
  changedCommitPaths,
  commitParents,
  denseMergeChangesPath,
  gitText,
  readSpecTrailers,
  readTree,
  readTreeText,
  resolveCommit,
  type GitTree,
} from "./git-data.ts";
import type { ChangePackage } from "./model.ts";
import {
  changeDirectoryId,
  isSpecScaffoldPlaceholder,
  pathWithin,
  protectedSpecPaths,
  requireApproval,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
} from "./paths.ts";
import { parseChangeSpec, parseSpecConfig } from "./pure.ts";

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

async function configAt(root: string, commit: string): Promise<ReturnType<typeof parseSpecConfig>> {
  const entry = (await readTree(root, commit, [SPEC_CONFIG_PATH])).get(SPEC_CONFIG_PATH);
  return parseSpecConfig(entry === undefined ? undefined : await readTreeText(root, entry));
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

/** Verify a Closed trailer's retained C^1 snapshot and that C actually deletes it. */
export async function verifyClosedArchive(
  root: string,
  commit: string,
  id: string,
): Promise<ArchiveResult> {
  const diagnostics: Diagnostic[] = [];
  const issue = (code: string, message: string, fix: string) =>
    commitIssue(commit, code, message, fix);
  if (!SPEC_CHANGE_ID_PATTERN.test(id))
    return {
      diagnostics: [
        issue(
          "INVALID_SPEC_TRAILER",
          "Vasco-Closed must contain exactly one change ID per trailer.",
          "Use Vasco-Closed: chg-<6char>.",
        ),
      ],
    };
  try {
    const parent = (await commitParents(root, commit))[0];
    if (parent === undefined)
      return {
        diagnostics: [
          issue(
            "CLOSURE_ARCHIVE_MISSING",
            `${id} has no retained first-parent checkpoint.`,
            "Commit the change package before closing; do not squash the checkpoint and close commits.",
          ),
        ],
      };
    const before = await readTree(root, parent, [SPEC_CHANGES_DIR]);
    const dirs = matchingDirs(before, id);
    const dir = dirs.length === 1 ? dirs[0] : undefined;
    const markdown = dir === undefined ? undefined : before.get(dir + "/spec.md");
    const metadata = dir === undefined ? undefined : before.get(dir + "/spec.ts");
    if (dir === undefined || markdown === undefined || metadata === undefined)
      return {
        diagnostics: [
          issue(
            "CLOSURE_ARCHIVE_MISSING",
            `${id} has no unique complete spec.md/spec.ts package in C^1.`,
            "Preserve the pre-close checkpoint commit, including both files, in first-parent history.",
          ),
        ],
      };
    const parsedConfig = await configAt(root, parent);
    diagnostics.push(...parsedConfig.diagnostics);
    const parsed = parseChangeSpec(
      dir,
      await readTreeText(root, markdown),
      await readTreeText(root, metadata),
      parsedConfig.config,
    );
    diagnostics.push(...parsed.diagnostics);
    if (parsed.change === undefined) return { diagnostics };
    const change = parsed.change;
    if (
      (requireApproval(parsedConfig.config, change.meta.kind) ||
        change.meta.approved !== undefined) &&
      change.state !== "Approved"
    ) {
      diagnostics.push(
        issue(
          "CLOSURE_APPROVAL_INVALID",
          `${id} checkpoint does not contain a current matching approval.`,
          "Obtain user approval of the exact digest and commit the receipt before closing.",
        ),
      );
    }
    const after = await readTree(root, commit, [SPEC_CHANGES_DIR]);
    if (
      [...after.keys()].some((path) => pathWithin(path, dir)) ||
      matchingDirs(after, id).length > 0
    ) {
      diagnostics.push(
        issue(
          "CLOSURE_NOT_DELETED",
          `${id} still has an active package in the closure commit.`,
          "Delete the complete package with git rm in the Vasco-Closed commit.",
        ),
      );
    }
    return {
      archive: { id, closingCommit: commit, checkpointCommit: parent, change },
      diagnostics,
    };
  } catch (error) {
    diagnostics.push(
      issue(
        "CLOSURE_ARCHIVE_INVALID",
        (error as Error).message,
        "Restore a valid regular-file checkpoint and preserve it in first-parent history.",
      ),
    );
    return { diagnostics };
  }
}

export interface CheckDiffResult {
  readonly ok: boolean;
  readonly checkedCommits: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

function validSync(value: string): boolean {
  const ids = value.split(",").map((id) => id.trim());
  return ids.length > 0 && ids.every((id) => SPEC_REQUIREMENT_ID_PATTERN.test(id));
}

function splitRange(range: string): readonly [string, string] {
  const refs = range.split("..");
  if (refs.length !== 2 || !refs[0] || !refs[1] || refs[1].startsWith(".")) {
    throw new Error("check-diff requires a two-dot range <base>..HEAD.");
  }
  return [refs[0], refs[1]];
}

/**
 * Inspect every non-merge commit's own diff, then dense combined merge diffs.
 * Protection is resolved from each commit and its parents, including the old
 * config when a commit removes or changes protected path registrations.
 */
export async function checkDiff(root: string, range: string): Promise<CheckDiffResult> {
  const diagnostics: Diagnostic[] = [];
  const checkedCommits: string[] = [];
  try {
    const [baseRef, tipRef] = splitRange(range);
    const [base, tip] = await Promise.all([
      resolveCommit(root, baseRef),
      resolveCommit(root, tipRef),
    ]);
    const revisions = `${base}..${tip}`;
    const [normal, merges] = await Promise.all([
      gitText(root, ["rev-list", "--no-merges", revisions, "--"]),
      gitText(root, ["rev-list", "--merges", revisions, "--"]),
    ]);
    const configs = new Map<string, SpecConfig>();
    const getConfig = async (commit: string): Promise<SpecConfig> => {
      const cached = configs.get(commit);
      if (cached !== undefined) return cached;
      const parsed = await configAt(root, commit);
      diagnostics.push(...parsed.diagnostics);
      configs.set(commit, parsed.config);
      return parsed.config;
    };
    for (const [list, merge] of [
      [normal, false],
      [merges, true],
    ] as const) {
      for (const commit of list.trim().split("\n").filter(Boolean)) {
        checkedCommits.push(commit);
        const parents = await commitParents(root, commit);
        const protectedPaths = new Set<string>();
        for (const ref of [commit, ...parents]) {
          for (const path of protectedSpecPaths(await getConfig(ref))) protectedPaths.add(path);
        }
        const paths = (await changedCommitPaths(root, commit, merge)).filter(
          (path) =>
            path !== "specs/README.md" &&
            !isSpecChangePath(path) &&
            !isSpecScaffoldPlaceholder(path) &&
            [...protectedPaths].some((prefix) => pathWithin(path, prefix)),
        );
        const trailers = await readSpecTrailers(root, commit);
        let qualifying = false;
        for (const id of trailers["Vasco-Closed"]) {
          const result = await verifyClosedArchive(root, commit, id);
          diagnostics.push(...result.diagnostics);
          qualifying ||= result.archive !== undefined && !hasDiagnosticErrors(result.diagnostics);
        }
        for (const value of trailers["Vasco-Sync"]) {
          if (validSync(value)) qualifying = true;
          else
            diagnostics.push(
              commitIssue(
                commit,
                "INVALID_SPEC_TRAILER",
                "Vasco-Sync must contain comma-separated req- IDs.",
                "Use Vasco-Sync: req-<6char>[, req-<6char>].",
              ),
            );
        }
        for (const value of trailers["Vasco-Editorial"]) {
          if (value !== "") qualifying = true;
          else
            diagnostics.push(
              commitIssue(
                commit,
                "INVALID_SPEC_TRAILER",
                "Vasco-Editorial needs a reason.",
                "Supply a non-empty editorial reason.",
              ),
            );
        }
        const protectedChanges: string[] = [];
        for (const path of paths) {
          if (!merge || (await denseMergeChangesPath(root, commit, path)))
            protectedChanges.push(path);
        }
        if (protectedChanges.length > 0 && !qualifying)
          diagnostics.push(
            commitIssue(
              commit,
              "SPEC_WRITE_BARRIER",
              `Protected Living Spec changes lack a qualifying structured trailer: ${protectedChanges.join(", ")}.`,
              "Use Vasco-Closed with a retained checkpoint, Vasco-Sync with req- IDs, or Vasco-Editorial with a reason.",
            ),
          );
      }
    }
  } catch (error) {
    diagnostics.push(gitIssue(error as Error));
  }
  return {
    ok: !hasDiagnosticErrors(diagnostics),
    checkedCommits,
    diagnostics: uniqueDiagnostics(diagnostics),
  };
}
