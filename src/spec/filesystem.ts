// Filesystem adapter for the spec engine. No symlinks or external paths.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { isSpecRepoPath, type SpecConfig } from "../dsl/spec-contracts.ts";
import { decodeSpecText } from "./digest.ts";
import {
  changeDirectoryId,
  isLivingSpecPath,
  isSpecScaffoldPlaceholder,
  protectedSpecPaths,
  SPEC_CHANGES_DIR,
  SPEC_CONFIG_PATH,
  SPEC_ROOT,
} from "./paths.ts";
import { parseSpecConfig } from "./pure.ts";

function missing(error: object | string | number | boolean | null | undefined): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** Inspect every component without traversing symlinks. Missing paths are allowed for drafts. */
export function repoEntry(root: string, path: string): ReturnType<typeof lstatSync> | undefined {
  if (!isSpecRepoPath(path)) throw new Error("Invalid repo-relative path.");
  const segments = path.split("/");
  let absolute = root;
  for (const [i, segment] of segments.entries()) {
    absolute = join(absolute, segment);
    let entry;
    try {
      entry = lstatSync(absolute);
    } catch (error) {
      if (missing(error as Error)) return undefined;
      throw error;
    }
    if (entry.isSymbolicLink()) throw new Error(`Symlinks are forbidden for spec files: ${path}.`);
    if (i === segments.length - 1) return entry;
    if (!entry.isDirectory()) throw new Error(`Non-directory ancestor of ${path}.`);
  }
  return undefined;
}

export function readRepoText(root: string, path: string): string | undefined {
  const entry = repoEntry(root, path);
  if (entry === undefined) return undefined;
  if (!entry.isFile()) throw new Error(`Expected a regular file at ${path}.`);
  const fd = openSync(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return decodeSpecText(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

export function ensureRepoDir(root: string, dir: string): void {
  const existing = repoEntry(root, dir);
  if (existing !== undefined && !existing.isDirectory())
    throw new Error(`Expected a directory at ${dir}.`);
  if (existing === undefined) mkdirSync(join(root, dir), { recursive: true, mode: 0o755 });
}

export function createRepoText(root: string, path: string, text: string): void {
  if (repoEntry(root, path) !== undefined) throw new Error(`File already exists: ${path}.`);
  const parent = dirname(path);
  if (parent !== ".") ensureRepoDir(root, parent);
  writeFileSync(join(root, path), text, { encoding: "utf8", flag: "wx", mode: 0o644 });
}

/** Replace a previously read regular file atomically; do not clobber intervening edits. */
export function replaceRepoText(root: string, path: string, expected: string, text: string): void {
  if (readRepoText(root, path) !== expected)
    throw new Error(`Spec file changed since inspection: ${path}.`);
  const entry = repoEntry(root, path);
  if (entry === undefined || !entry.isFile()) throw new Error(`Missing regular file: ${path}.`);
  const full = join(root, path);
  const temp = join(dirname(full), `.vasco-spec-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, text, { encoding: "utf8", flag: "wx", mode: entry.mode & 0o777 });
    if (readRepoText(root, path) !== expected)
      throw new Error(`Spec file changed since inspection: ${path}.`);
    renameSync(temp, full);
  } finally {
    rmSync(temp, { force: true });
  }
}

export interface SpecFiles {
  readonly files: Record<string, string>;
  readonly config: SpecConfig;
  readonly diagnostics: readonly Diagnostic[];
}

export function fileIssue(path: string, error: Error): Diagnostic {
  return createDiagnostic({
    code: "SPEC_FILE_ERROR",
    file: path,
    message: error.message,
    fix: "Use an accessible regular UTF-8 file or directory inside the repository.",
  });
}

/** Fast spec-only snapshot, excluding evidence and custom template contents. */
export function readSpecFiles(
  root: string,
  options: { requireReadable?: boolean } = {},
): SpecFiles {
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  const diagnostics: Diagnostic[] = [];
  const read = (path: string): string | undefined => {
    try {
      const entry = options.requireReadable ? repoEntry(root, path) : undefined;
      if (entry && (entry.mode & 0o444) === 0) throw new Error("Unreadable spec file.");
      const text = readRepoText(root, path);
      if (text !== undefined) files[path] = text;
      return text;
    } catch (error) {
      diagnostics.push(fileIssue(path, error as Error));
      return undefined;
    }
  };
  const parsed = parseSpecConfig(read(SPEC_CONFIG_PATH));
  diagnostics.push(...parsed.diagnostics);
  const config = parsed.config;
  const visited = new Set<string>();

  const walk = (path: string): void => {
    if (visited.has(path) || path === SPEC_CHANGES_DIR || path === "specs/archive") return;
    visited.add(path);
    try {
      const entry = repoEntry(root, path);
      if (entry === undefined) return;
      if (entry.isDirectory()) {
        if (options.requireReadable && ((entry.mode & 0o444) === 0 || (entry.mode & 0o111) === 0))
          throw new Error("Unreadable spec directory.");
        for (const child of readdirSync(join(root, path), { withFileTypes: true }).toSorted(
          (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
        )) {
          if (child.name === ".git") continue;
          const next = `${path}/${child.name}`;
          // Only traverse directories and read candidate Living Specs.
          if (child.isDirectory() || child.isSymbolicLink() || isLivingSpecPath(next, config))
            walk(next);
        }
      } else if (isLivingSpecPath(path, config)) read(path);
    } catch (error) {
      diagnostics.push(fileIssue(path, error as Error));
    }
  };
  walk(SPEC_ROOT);
  for (const prefix of protectedSpecPaths(config)) walk(prefix);
  // README is a map, not a Living Spec; include it for context consumers.
  read("specs/README.md");

  try {
    if (repoEntry(root, "specs/archive") !== undefined) {
      diagnostics.push(
        createDiagnostic({
          code: "SPEC_ARCHIVE_FORBIDDEN",
          file: "specs/archive",
          message: "Closed change packages belong in Git history, not the working tree.",
          fix: "Preserve archive checkpoints and use Vasco-Closed trailers; remove obsolete archive directories.",
        }),
      );
    }
    const changes = repoEntry(root, SPEC_CHANGES_DIR);
    if (changes !== undefined) {
      if (!changes.isDirectory()) throw new Error("specs/changes must be a directory.");
      if (options.requireReadable && ((changes.mode & 0o444) === 0 || (changes.mode & 0o111) === 0))
        throw new Error("Unreadable changes directory.");
      for (const child of readdirSync(join(root, SPEC_CHANGES_DIR), { withFileTypes: true })) {
        const dir = `${SPEC_CHANGES_DIR}/${child.name}`;
        if (child.isFile() && isSpecScaffoldPlaceholder(dir)) continue;
        if (!child.isDirectory() || changeDirectoryId(dir) === undefined) {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_CHANGE_DIR",
              file: dir,
              message: "Only active chg-<6char>-<slug> directories belong in specs/changes/.",
              fix: "Use a correctly named active change package.",
            }),
          );
          continue;
        }
        if (options.requireReadable) {
          const entry = repoEntry(root, dir);
          if (entry && ((entry.mode & 0o444) === 0 || (entry.mode & 0o111) === 0)) {
            diagnostics.push(fileIssue(dir, new Error("Unreadable change directory.")));
            continue;
          }
        }
        const markdown = read(dir + "/spec.md");
        const meta = read(dir + "/spec.ts");
        if (markdown === undefined && meta === undefined)
          diagnostics.push(
            createDiagnostic({
              code: "MISSING_CHANGE_FILE",
              file: dir,
              message: "Change package is missing spec.md and spec.ts.",
              fix: "Provide both change package files.",
            }),
          );
      }
    }
  } catch (error) {
    diagnostics.push(fileIssue(SPEC_CHANGES_DIR, error as Error));
  }
  return { files, config, diagnostics };
}
