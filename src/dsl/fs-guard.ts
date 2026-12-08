// Repository-safe filesystem invariants for `lattice/dsl`:
// - Reject path traversal (`..`), backslashes, symlink registry roots,
//   external symlinks, and bounce-back symlink chains via hop-by-hop resolution.
// - Enforce 1:1 disk-manifest to index-registry parity.

import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { createDiagnostic, type Diagnostic } from "./diagnostics.ts";

const MAX_SYMLINK_HOPS = 40;

/** Reports whether `realTarget` lies inside (or equals) `realRoot`. */
export function isWithinRoot(realRoot: string, realTarget: string): boolean {
  const rel = relative(realRoot, realTarget);
  return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel));
}

/** Result of hop-by-hop symlink containment verification. */
export type SafePathResult =
  | { readonly ok: true; readonly realPath: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Resolve `startPath` hop-by-hop via `readlinkSync`, enforcing that EVERY
 * intermediate symlink hop stays strictly inside `realRoot`. Prevents
 * bounce-back symlink chains (`/repo/a -> /etc -> /repo/b`).
 */
export function resolveInRepoNoBounce(
  realRoot: string,
  startPath: string,
  options?: { readonly allowNixStoreResultLink?: boolean },
): SafePathResult {
  let current = resolve(startPath);
  let hops = 0;

  while (true) {
    const relFromRoot = relative(realRoot, current);
    if (relFromRoot.startsWith("../") || relFromRoot === ".." || isAbsolute(relFromRoot)) {
      return { ok: false, reason: "path resolves outside repository root" };
    }

    const segments = relFromRoot === "" ? [] : relFromRoot.split("/");
    let prefix = realRoot;
    let followed = false;

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment === undefined || segment === "") continue;
      prefix = resolve(prefix, segment);

      let st;
      try {
        st = lstatSync(prefix);
      } catch {
        return { ok: false, reason: "path does not exist" };
      }

      if (st.isSymbolicLink()) {
        if (
          options?.allowNixStoreResultLink === true &&
          i === segments.length - 1 &&
          (segment === "result" || segment.startsWith("result-"))
        ) {
          try {
            const resolved = realpathSync(prefix);
            if (resolved.startsWith("/nix/store/")) {
              return { ok: true, realPath: resolved };
            }
          } catch {
            // Fall through to standard rejection.
          }
        }

        hops++;
        if (hops > MAX_SYMLINK_HOPS) {
          return { ok: false, reason: `exceeded ${MAX_SYMLINK_HOPS} symlink hops` };
        }

        let linkTarget: string;
        try {
          linkTarget = readlinkSync(prefix);
        } catch {
          return { ok: false, reason: "unreadable symlink" };
        }

        const resolvedLink = isAbsolute(linkTarget)
          ? resolve(linkTarget)
          : resolve(dirname(prefix), linkTarget);
        if (!isWithinRoot(realRoot, resolvedLink)) {
          return { ok: false, reason: "symlink target escapes repository root" };
        }

        const rest = segments.slice(i + 1);
        current = rest.length > 0 ? resolve(resolvedLink, ...rest) : resolvedLink;
        followed = true;
        break;
      }
    }

    if (!followed) {
      return { ok: true, realPath: prefix };
    }
  }
}

/**
 * Verify that `candidatePath` exists, is not a symlink itself, and has no
 * symlink ancestor escaping `realRoot`.
 */
export function assertContainedRegularFile(
  realRoot: string,
  relPosixPath: string,
  diagnosticFile: string,
  field?: string,
): readonly Diagnostic[] {
  if (
    relPosixPath.length === 0 ||
    relPosixPath.startsWith("/") ||
    relPosixPath.includes("\\") ||
    relPosixPath.includes("\0") ||
    relPosixPath.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    return [
      createDiagnostic({
        code: "INVALID_REPO_PATH",
        file: diagnosticFile,
        ...(field !== undefined ? { field } : {}),
        message: "Path must be a clean repo-relative POSIX path without `..` or backslashes.",
        got: relPosixPath,
        expected: "clean relative POSIX path (e.g. `docs/README.md`)",
        fix: "Use a clean repo-relative forward-slash path inside the repository.",
      }),
    ];
  }

  const fullPath = resolve(realRoot, relPosixPath);
  let st;
  try {
    st = lstatSync(fullPath);
  } catch {
    return [
      createDiagnostic({
        code: "MISSING_FILE",
        file: diagnosticFile,
        ...(field !== undefined ? { field } : {}),
        message: "Referenced file does not exist.",
        got: relPosixPath,
        fix: `Create ${relPosixPath} or update the path to an existing file.`,
      }),
    ];
  }

  if (st.isSymbolicLink()) {
    return [
      createDiagnostic({
        code: "SYMLINK_FORBIDDEN",
        file: diagnosticFile,
        ...(field !== undefined ? { field } : {}),
        message: "Symlinks are forbidden for contract manifests and documentation references.",
        got: relPosixPath,
        fix: "Replace the symlink with a regular file inside the repository.",
      }),
    ];
  }

  if (!st.isFile()) {
    return [
      createDiagnostic({
        code: "EXPECTED_REGULAR_FILE",
        file: diagnosticFile,
        ...(field !== undefined ? { field } : {}),
        message: "Referenced path must be a regular file, not a directory.",
        got: relPosixPath,
        fix: "Point to a regular file path.",
      }),
    ];
  }

  const check = resolveInRepoNoBounce(realRoot, fullPath);
  if (!check.ok) {
    return [
      createDiagnostic({
        code: "PATH_ESCAPE",
        file: diagnosticFile,
        ...(field !== undefined ? { field } : {}),
        message: `Path containment check failed: ${check.reason}.`,
        got: relPosixPath,
        fix: "Ensure every directory component stays inside the repository without external symlinks.",
      }),
    ];
  }

  return [];
}

/**
 * Verify 1:1 parity between manifests discovered on disk and keys registered
 * in an index map (with `===` identity check when values are supplied).
 */
export function verifyRegistryParity<T>(
  diskKeys: readonly string[],
  registered: Readonly<Record<string, T>>,
  indexFile: string,
  manifestPathForKey: (key: string) => string,
  expectedByKey?: ReadonlyMap<string, T>,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const diskSet = new Set(diskKeys);
  const regKeys = Object.keys(registered);
  const regSet = new Set(regKeys);

  for (const key of diskKeys) {
    if (!regSet.has(key)) {
      diagnostics.push(
        createDiagnostic({
          code: "MISSING_REGISTRATION",
          file: manifestPathForKey(key),
          message: `Manifest ${JSON.stringify(key)} exists on disk but is not registered in ${indexFile}.`,
          fix: `Register ${JSON.stringify(key)} in ${indexFile} (or run the index generator).`,
        }),
      );
    }
  }

  for (const key of regKeys) {
    if (!diskSet.has(key)) {
      diagnostics.push(
        createDiagnostic({
          code: "ORPHAN_REGISTRATION",
          file: indexFile,
          field: key,
          message: `Registered entry ${JSON.stringify(key)} has no matching manifest on disk.`,
          fix: `Remove ${JSON.stringify(key)} from ${indexFile} or create ${manifestPathForKey(key)}.`,
        }),
      );
    } else if (expectedByKey !== undefined) {
      const diskVal = expectedByKey.get(key);
      if (diskVal !== undefined && registered[key] !== diskVal) {
        diagnostics.push(
          createDiagnostic({
            code: "IDENTITY_MISMATCH",
            file: indexFile,
            field: key,
            message: `Registered object for ${JSON.stringify(key)} is not identical (===) to the module export at ${manifestPathForKey(key)}.`,
            fix: `Import the exported manifest directly from ${manifestPathForKey(key)} without cloning or mutating it.`,
          }),
        );
      }
    }
  }

  return diagnostics;
}
