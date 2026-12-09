// The best-effort fixer is deliberately separate from spec anchor repair and
// workspace validation. Its only transformations are navigation and whitespace.
import {
  createDiagnostic,
  hasDiagnosticErrors,
  sortDiagnostics,
  type Diagnostic,
} from "../dsl/diagnostics.ts";
import { isSpecRepoPath } from "../dsl/spec-contracts.ts";
import { normalizeSpecMarkdown } from "../spec/digest.ts";
import type { TextEdit } from "../spec/edits.ts";
import { repoEntry } from "../spec/filesystem.ts";
import { gitSourcePaths } from "../spec/git-data.ts";
import { pathWithin } from "../spec/paths.ts";
import {
  isDocsMarkdown,
  isManagedIndexPath,
  readIndexDocuments,
  refreshManagedIndex,
  SPEC_MAP,
} from "./auto-index.ts";
import { isDurableSpecPath } from "./graph.ts";
import { loadWriteGuard, readWriteSource, WriteConflict } from "./write-guard.ts";

export type FixKind = "index" | "fmt";
export interface DocWriteSummary {
  readonly path: string;
  readonly actions: readonly (FixKind | "create")[];
}

export interface DocWriteResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  /** Planned edits for dry runs, successfully applied edits otherwise. */
  readonly edits: readonly DocWriteSummary[];
  readonly skipped: readonly Diagnostic[];
  readonly trailerHint?: string;
}

export interface FixOptions {
  readonly only?: readonly FixKind[];
  readonly includeProtected?: boolean;
  readonly paths?: readonly string[];
  readonly dryRun?: boolean;
}

const EDITORIAL_HINT =
  "Vasco-Editorial: Normalize Living Spec whitespace without changing requirements";

function skipped(file: string, error: unknown, failedWrite = false): Diagnostic {
  return createDiagnostic({
    code:
      error instanceof WriteConflict
        ? error.code
        : failedWrite
          ? "DOC_WRITE_ERROR"
          : "DOC_WRITE_SKIPPED",
    severity: failedWrite ? "error" : "warning",
    file,
    message: (error as Error).message,
    fix: "Inspect this file and its Spec Set protection before attempting another edit.",
  });
}

function protectedError(path: string): WriteConflict {
  return new WriteConflict(path, "DOC_WRITE_PROTECTED", "Skipped a protected Spec Set file.");
}

/** All paths are repo-relative; an explicit directory narrows the write set,
 * never the catalog's input. Git discovery excludes ignored/generated pages. */
export async function fixDocuments(
  root: string,
  options: FixOptions = {},
): Promise<DocWriteResult> {
  const selected = new Set(options.only ?? ["index", "fmt"]);
  const guard = await loadWriteGuard(
    root,
    selected.has("fmt") && options.includeProtected === true,
  );
  const discovered = await gitSourcePaths(root);
  const paths = new Set(discovered);
  const skippedFiles: Diagnostic[] = [];
  const selectors: string[] = [];
  for (const raw of options.paths ?? []) {
    const path = raw.replace(/^(?:\.\/)+/, "").replace(/\/$/, "");
    if (raw === "." || (path === "" && /^\.\/(?:\.\/)*$/.test(raw))) {
      selectors.push(".");
      continue;
    }
    try {
      if (!isSpecRepoPath(path))
        throw new WriteConflict(
          raw,
          "DOC_WRITE_PATH",
          "Expected a clean repository-relative file or directory.",
        );
      const entry = repoEntry(root, path);
      if (entry?.isFile()) paths.add(path);
      // Include explicitly selected regular files even if ignored by Git.
      // Deletions are not creations; let an enclosing index drop stale links.
      selectors.push(path);
    } catch (error) {
      skippedFiles.push(skipped(raw, error));
    }
  }
  const scope = (path: string) =>
    options.paths === undefined ||
    options.paths.length === 0 ||
    selectors.some((selector) => selector === "." || pathWithin(path, selector));
  const durable = (path: string) => isDurableSpecPath(path, guard.headConfig, guard.workingConfig);
  const files = selected.has("index")
    ? readIndexDocuments(
        root,
        discovered.filter((path) => isDocsMarkdown(path) || durable(path)),
      )
    : new Map<string, string>();
  const plans: { edit: TextEdit; summary: DocWriteSummary }[] = [];
  for (const path of [...paths].toSorted()) {
    if (!scope(path)) continue;
    const protectedPath = guard.isProtected(path);
    let index = selected.has("index") && isManagedIndexPath(path);
    let fmt = selected.has("fmt") && (protectedPath || isDocsMarkdown(path) || path === SPEC_MAP);
    if (protectedPath) {
      if (index || (fmt && !(options.includeProtected === true && durable(path))))
        skippedFiles.push(skipped(path, protectedError(path)));
      index = false; // even --include-protected never regenerates a Living Spec INDEX
      fmt &&= options.includeProtected === true && durable(path);
    }
    if (!index && !fmt) continue;
    try {
      const before = readWriteSource(root, path);
      if (before === undefined) continue;
      let after = before;
      const actions: FixKind[] = [];
      if (index) {
        try {
          const refreshed = refreshManagedIndex(
            path,
            before,
            files,
            guard.headConfig,
            guard.workingConfig,
          );
          if (refreshed !== undefined && refreshed !== before) {
            after = refreshed;
            actions.push("index");
          }
        } catch (error) {
          skippedFiles.push(skipped(path, error));
        }
      }
      if (fmt) {
        const normalized = normalizeSpecMarkdown(after);
        if (normalized !== after) {
          after = normalized;
          actions.push("fmt");
        }
      }
      if (before !== after)
        plans.push({ edit: { path, before, after }, summary: { path, actions } });
    } catch (error) {
      skippedFiles.push(skipped(path, error));
    }
  }

  // No async gap between an individual guard decision and the write. A
  // refusal cannot abort the other independent file edits.
  await guard.assertCurrent();
  const edits: DocWriteSummary[] = [];
  for (const { edit, summary } of plans) {
    try {
      if (options.dryRun === true) guard.assertSafe([edit]);
      else guard.apply([edit]);
      edits.push(summary);
    } catch (error) {
      // Safety refusals are expected best-effort skips; an actual write or
      // rollback error must not be presented as a successful operation.
      skippedFiles.push(skipped(edit.path, error, !(error instanceof WriteConflict)));
    }
  }
  return {
    ok: !hasDiagnosticErrors(skippedFiles),
    dryRun: options.dryRun === true,
    edits,
    skipped: sortDiagnostics(skippedFiles),
    ...(edits.some((edit) => guard.isProtected(edit.path)) ? { trailerHint: EDITORIAL_HINT } : {}),
  };
}
