// Allowlisted atomic artifact emitter & pure read-only `--check` for `lattice/dsl`.
// Guarantees:
// 1. Only exact declared repo-relative POSIX paths may be written or checked.
// 2. `.git/`, `..`, backslashes, symlinks, and duplicate destinations are refused.
// 3. Every artifact is validated in memory before any write occurs.
// 4. `--check` is strictly read-only (zero temp files or directory mutations).
// 5. Writes stage to sibling temp files, fsync, and rename atomically.

import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { createDiagnostic, type Diagnostic } from "./diagnostics.ts";
import { isWithinRoot, resolveInRepoNoBounce } from "./fs-guard.ts";
import { isRelativePosixPath } from "./schema.ts";

/** One rendered file to emit or check. */
export interface EmittedArtifact {
  /** Exact repo-relative POSIX path, e.g. `"project-defs/index.ts"`. */
  readonly path: string;
  /** Exact deterministic UTF-8 content (must end with `\n`). */
  readonly content: string;
}

/** Options for {@link emitArtifacts}. */
export interface EmitArtifactsOptions {
  /** Repository root directory. */
  readonly root: string;
  /** Exact set of repo-relative POSIX paths this emitter is authorized to touch. */
  readonly allowlist: readonly string[];
  /** Rendered artifacts to publish or check. */
  readonly artifacts: readonly EmittedArtifact[];
  /** Pure read-only check mode (never writes temp files or modifies disk). */
  readonly check: boolean;
  /** Command hint printed in `ARTIFACT_DRIFT` fix instructions. */
  readonly repairCommand: string;
}

/** Outcome of {@link emitArtifacts}. */
export interface EmitArtifactsResult {
  readonly ok: boolean;
  readonly written: readonly string[];
  readonly unchanged: readonly string[];
  readonly drifted: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

function validateDestinationPath(
  realRoot: string,
  relPath: string,
  allowSet: ReadonlySet<string>,
): readonly Diagnostic[] {
  if (!isRelativePosixPath(relPath)) {
    return [
      createDiagnostic({
        code: "EMIT_INVALID_PATH",
        file: relPath,
        message: "Emitter destination must be a clean repo-relative POSIX path.",
        fix: "Use a clean forward-slash relative path inside the repository.",
      }),
    ];
  }
  const segments = relPath.split("/");
  if (segments[0] === ".git" || segments.includes(".git")) {
    return [
      createDiagnostic({
        code: "EMIT_GIT_DIR_FORBIDDEN",
        file: relPath,
        message: "Refusing to emit generated artifacts into `.git` metadata.",
        fix: "Remove `.git` paths from the emitter allowlist.",
      }),
    ];
  }
  if (!allowSet.has(relPath)) {
    return [
      createDiagnostic({
        code: "EMIT_PATH_NOT_ALLOWLISTED",
        file: relPath,
        message: "Emitter attempted to write a destination outside its declared allowlist.",
        expected: `one of [${[...allowSet].toSorted().join(", ")}]`,
        fix: "Emit only destinations explicitly declared in the emitter allowlist.",
      }),
    ];
  }

  // Walk every existing ancestor component and refuse symlinks or root escape.
  let cursor = realRoot;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === undefined) continue;
    cursor = resolve(cursor, seg);
    if (!isWithinRoot(realRoot, cursor)) {
      return [
        createDiagnostic({
          code: "EMIT_PATH_ESCAPE",
          file: relPath,
          message: "Emitter destination escapes the canonical repository root.",
          fix: "Ensure every ancestor directory stays inside the repository.",
        }),
      ];
    }
    let st;
    try {
      st = lstatSync(cursor);
    } catch {
      // Non-existent suffix is allowed when creating parent directories on write.
      break;
    }
    if (st.isSymbolicLink()) {
      return [
        createDiagnostic({
          code: "EMIT_SYMLINK_FORBIDDEN",
          file: relPath,
          message: "Refusing to traverse or overwrite a symlink at emitter destination.",
          fix: `Remove the symlink at ${relPath} before running the emitter.`,
        }),
      ];
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !st.isDirectory()) {
      return [
        createDiagnostic({
          code: "EMIT_ANCESTOR_NOT_DIR",
          file: relPath,
          message: "An ancestor component of the emitter destination is not a directory.",
          fix: `Ensure parent directories of ${relPath} are ordinary directories.`,
        }),
      ];
    }
    if (isLast && !st.isFile()) {
      return [
        createDiagnostic({
          code: "EMIT_TARGET_NOT_FILE",
          file: relPath,
          message: "Emitter destination exists and is not a regular file.",
          fix: `Remove the non-file entry at ${relPath} before emitting.`,
        }),
      ];
    }
  }

  const fullDest = resolve(realRoot, relPath);
  try {
    lstatSync(fullDest);
    const check = resolveInRepoNoBounce(realRoot, fullDest);
    if (!check.ok) {
      return [
        createDiagnostic({
          code: "EMIT_PATH_ESCAPE",
          file: relPath,
          message: `Destination containment check failed: ${check.reason}.`,
          fix: "Replace any escaping symlinks along the destination path.",
        }),
      ];
    }
  } catch {
    // Destination does not exist yet; ancestors already checked above.
  }

  return [];
}

/**
 * Validate and either verify (`check: true`) or atomically write (`check: false`)
 * a bundle of deterministic generated artifacts.
 */
export function emitArtifacts(options: EmitArtifactsOptions): EmitArtifactsResult {
  const diagnostics: Diagnostic[] = [];
  const written: string[] = [];
  const unchanged: string[] = [];
  const drifted: string[] = [];

  let realRoot: string;
  try {
    realRoot = realpathSync(options.root);
  } catch {
    return {
      ok: false,
      written,
      unchanged,
      drifted,
      diagnostics: [
        createDiagnostic({
          code: "EMIT_ROOT_MISSING",
          file: options.root,
          message: "Repository root does not exist.",
          fix: "Run inside a valid repository checkout.",
        }),
      ],
    };
  }

  const allowSet = new Set(options.allowlist);
  const seenPaths = new Set<string>();

  // Phase 1: validate EVERY destination in memory before touching disk.
  for (const artifact of options.artifacts) {
    if (seenPaths.has(artifact.path)) {
      diagnostics.push(
        createDiagnostic({
          code: "EMIT_DUPLICATE_DESTINATION",
          file: artifact.path,
          message: "Multiple artifacts targeted the same destination path.",
          fix: "Deduplicate emitter outputs so each destination is rendered once.",
        }),
      );
      continue;
    }
    seenPaths.add(artifact.path);
    diagnostics.push(...validateDestinationPath(realRoot, artifact.path, allowSet));
  }

  if (diagnostics.length > 0) {
    return { ok: false, written, unchanged, drifted, diagnostics };
  }

  // Phase 2: compare or publish atomically.
  const ordered = options.artifacts.toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );

  for (const artifact of ordered) {
    const fullDest = resolve(realRoot, artifact.path);
    let existing: string | undefined;
    try {
      existing = readFileSync(fullDest, "utf8");
    } catch {
      existing = undefined;
    }

    if (existing === artifact.content) {
      unchanged.push(artifact.path);
      continue;
    }

    if (options.check) {
      drifted.push(artifact.path);
      diagnostics.push(
        createDiagnostic({
          code: "ARTIFACT_DRIFT",
          file: artifact.path,
          message:
            existing === undefined
              ? "Generated artifact is missing from disk."
              : "Generated artifact on disk is out of sync with its source contract.",
          fix: `Run \`${options.repairCommand}\` and commit the updated file.`,
        }),
      );
      continue;
    }

    // Re-check destination ancestry right before staging & atomic rename.
    const preWriteErrs = validateDestinationPath(realRoot, artifact.path, allowSet);
    if (preWriteErrs.length > 0) {
      diagnostics.push(...preWriteErrs);
      return { ok: false, written, unchanged, drifted, diagnostics };
    }

    const parentDir = dirname(fullDest);
    mkdirSync(parentDir, { recursive: true });
    const tmpPath = resolve(parentDir, `.lattice-emit-${randomUUID()}.tmp`);

    let fd: number | undefined;
    try {
      const flags =
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
      fd = openSync(tmpPath, flags, 0o644);
      writeFileSync(fd, artifact.content, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tmpPath, fullDest);
      written.push(artifact.path);
    } catch (err) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // ignore close error
        }
      }
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      diagnostics.push(
        createDiagnostic({
          code: "EMIT_WRITE_FAILED",
          file: artifact.path,
          message: `Failed to atomically publish generated artifact (${err instanceof Error ? err.message : "I/O error"}).`,
          fix: `Check directory permissions for ${artifact.path} and re-run \`${options.repairCommand}\`.`,
        }),
      );
      return { ok: false, written, unchanged, drifted, diagnostics };
    }
  }

  return {
    ok: diagnostics.length === 0,
    written,
    unchanged,
    drifted,
    diagnostics,
  };
}
