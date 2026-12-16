// State-free task-worktree lifecycle helpers & conservative garbage collection.
// Git is the only source of truth: no task registry or deletion authority
// inside project manifests.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { decodeStrictUtf8, gitOut, gitRefExists, runGit, streamGitNulRecords } from "./git.ts";
import { envValue, rejectRetiredEnv } from "./root.ts";

export const WORKTREE_ROOT_ENV = "VASCO_WORKTREE_ROOT";
export const SESSION_ROOT_ENV = "VASCO_SESSION_WORKTREE_ROOT";
/** Retired worktree-root variables; each maps to {@link WORKTREE_ROOT_ENV}. */
export const RETIRED_WORKTREE_ROOT_ENVS = [
  "LATTICE_WORKTREE_ROOT",
  "LASSO_WORKTREE_ROOT",
  "COLUMBUS_WORKTREE_ROOT",
] as const;
/** Retired session-root variables; each maps to {@link SESSION_ROOT_ENV}. */
export const RETIRED_SESSION_ROOT_ENVS = [
  "LATTICE_SESSION_WORKTREE_ROOT",
  "LASSO_SESSION_WORKTREE_ROOT",
] as const;

const DEFAULT_ROOT_NAME = "worktrees";
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const BRANCH_RE = /^[a-z0-9][a-z0-9._/-]{0,127}$/;
const NIX_OUT_LINK_RE = /^result(-[A-Za-z0-9._+-]+)?$/;

export const REGENERABLE_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "target",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".rumdl_cache",
  ".turbo",
  ".next",
  ".wrangler",
  ".worker-tools",
  "site-dist",
]);

const IN_PROGRESS_OP_MARKERS = [
  "MERGE_HEAD",
  "REBASE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
] as const;

export type WorktreeKind = "task" | "stable" | "session" | "legacy";

export interface WorktreeEntry {
  readonly project: string;
  readonly name: string;
  readonly kind: WorktreeKind;
  readonly path: string;
  readonly repo: string;
  readonly branch: string;
  readonly head: string;
  readonly dirty: boolean;
  readonly merged: boolean;
  readonly age_days: number;
  readonly default_branch: string;
  readonly locked: boolean;
  readonly missing?: boolean;
}

export interface WorktreeRepo {
  readonly project: string;
  readonly repo: string;
  readonly stable: string;
  readonly defaultBranch: string;
}

export interface CreateWorktreeOptions {
  readonly branch?: string;
  readonly from: string;
  readonly fetch: boolean;
}

export interface RemoveWorktreeOptions {
  readonly force: boolean;
  readonly deleteBranch: boolean;
}

export class WorktreeUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorktreeUsageError";
  }
}

export interface GCOptions {
  /** Minimum idle duration in milliseconds (0 disables minimum age). */
  readonly minAgeMs: number;
  readonly deleteBranch: boolean;
  readonly pruneRegenerable: boolean;
  readonly pruneIgnored: readonly string[];
  /** Minimum idle duration in milliseconds when declared `pruneIgnored` content is present. */
  readonly pruneIgnoredMinAgeMs: number;
  /** Optional opt-in root directories whose nested `legacy` worktrees may be evaluated. */
  readonly legacyRoots?: readonly string[];
}

export interface GCIdentityProof {
  readonly dev: number;
  readonly ino: number;
  readonly commonGitDir: string;
  readonly worktreeAdminDir: string;
  readonly headOid: string;
  readonly targetRef: string;
  readonly targetOid: string;
  readonly requiredMinAgeMs: number;
  /** Canonical `--legacy-root` that authorized a `legacy` removal candidate. */
  readonly legacyRootCanonical?: string;
}

export interface GCAction {
  readonly entry: WorktreeEntry;
  readonly action: "remove" | "skip";
  readonly reason: string;
  readonly proof?: GCIdentityProof;
}

/** Parse Go-style duration strings (`168h`, `7d`, `30m`, `60s`, `0`) into milliseconds. */
export function parseDurationMs(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "0" || trimmed === "") return 0;
  let total = 0;
  let pos = 0;
  const re = /(\d+)(d|h|m|s)/g;
  while (pos < trimmed.length) {
    re.lastIndex = pos;
    const m = re.exec(trimmed);
    if (m === null || m.index !== pos) {
      throw new Error(`invalid duration ${JSON.stringify(raw)} (expected e.g. 168h, 7d, 30m)`);
    }
    const n = Number.parseInt(m[1] ?? "0", 10);
    const unit = m[2];
    if (unit === "d") total += n * 24 * 3600 * 1000;
    else if (unit === "h") total += n * 3600 * 1000;
    else if (unit === "m") total += n * 60 * 1000;
    else if (unit === "s") total += n * 1000;
    pos = re.lastIndex;
  }
  return total;
}

/**
 * Resolve the canonical task worktree root (`VASCO_WORKTREE_ROOT`, else
 * `$HOME/worktrees`). A retired variable fails closed when the current one is unset.
 */
export function resolveWorktreeRoot(): string {
  rejectRetiredEnv(WORKTREE_ROOT_ENV, RETIRED_WORKTREE_ROOT_ENVS);
  const envVasco = envValue(WORKTREE_ROOT_ENV);
  if (envVasco !== undefined) return resolve(envVasco);
  return resolve(homedir(), DEFAULT_ROOT_NAME);
}

/** Return extra task roots (keeps `$HOME/worktrees` visible when env points elsewhere). */
function allTaskRoots(primaryRoot: string): readonly string[] {
  const roots = [resolve(primaryRoot)];
  const defRoot = resolve(homedir(), DEFAULT_ROOT_NAME);
  if (!samePath(roots[0] ?? "", defRoot)) {
    roots.push(defRoot);
  }
  return roots;
}

/**
 * Resolve session worktree roots from `VASCO_SESSION_WORKTREE_ROOT`. A retired
 * variable fails closed when the current one is unset.
 */
export function resolveSessionRoots(): readonly string[] {
  rejectRetiredEnv(SESSION_ROOT_ENV, RETIRED_SESSION_ROOT_ENVS);
  const raw = envValue(SESSION_ROOT_ENV) ?? "";
  if (raw.length === 0) return [];
  const out: string[] = [];
  for (const part of raw.split(delimiter)) {
    const trimmed = part.trim();
    if (trimmed.length > 0) out.push(resolve(trimmed));
  }
  return out;
}

function canonicalPath(p: string): string {
  const cleaned = resolve(p);
  try {
    return realpathSync(cleaned);
  } catch {
    return cleaned;
  }
}

function samePath(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return resolve(a) === resolve(b) || canonicalPath(a) === canonicalPath(b);
}

function relWithin(base: string, target: string): string | null {
  for (const [b, t] of [
    [resolve(base), resolve(target)],
    [canonicalPath(base), canonicalPath(target)],
  ] as const) {
    if (isStrictlyWithinPath(b, t)) return relative(b, t);
  }
  return null;
}

function isStrictlyWithinPath(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function sameOrWithinPath(base: string, target: string): boolean {
  return base === target || isStrictlyWithinPath(base, target);
}

function resolveCanonicalForContainment(p: string, allowMissingTail: boolean): string | null {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch (err) {
    if (
      !allowMissingTail ||
      typeof err !== "object" ||
      err === null ||
      !("code" in err) ||
      err.code !== "ENOENT"
    ) {
      return null;
    }
  }
  // A dangling symlink must not be treated as residing at its parent directory.
  try {
    lstatSync(abs);
    return null;
  } catch {
    // Path genuinely does not exist; walk up to the deepest existing ancestor.
  }
  const tail: string[] = [];
  let cur = abs;
  while (true) {
    const parent = dirname(cur);
    if (parent === cur) return null;
    tail.push(basename(cur));
    cur = parent;
    try {
      const base = realpathSync(cur);
      return join(base, ...tail.toReversed());
    } catch (err) {
      if (typeof err !== "object" || err === null || !("code" in err) || err.code !== "ENOENT") {
        return null;
      }
      try {
        lstatSync(cur);
        return null;
      } catch {
        // continue walking up
      }
    }
  }
}

function homeDirectories(): readonly string[] {
  const dirs: string[] = [];
  const add = (p: string | undefined): void => {
    if (p === undefined || p.length === 0 || !isAbsolute(p)) return;
    const abs = resolve(p);
    if (!dirs.includes(abs)) dirs.push(abs);
    const canon = canonicalPath(abs);
    if (!dirs.includes(canon)) dirs.push(canon);
  };
  add(homedir());
  add(envValue("HOME"));
  return dirs;
}

/** Validate `--prune-ignored-path` arguments strictly (legacy Go CLI parity). */
export function validatePruneIgnoredPaths(paths: readonly string[]): void {
  for (const p of paths) {
    const normalized = normalize(p).replace(/\\/g, "/");
    let bad =
      p.length === 0 ||
      normalized !== p ||
      normalized === "." ||
      isAbsolute(p) ||
      /[\\*?[\0\n]/.test(p);
    for (const part of normalized.split("/")) {
      if (part === ".." || part === ".git" || REGENERABLE_DIRS.has(part)) {
        bad = true;
      }
    }
    if (bad) {
      throw new WorktreeUsageError(
        `invalid --prune-ignored-path ${JSON.stringify(p)}: need a clean repository-relative directory path outside cache directories`,
      );
    }
  }
}

/**
 * Validate `--legacy-root` arguments strictly before planning and return their
 * deduplicated canonical paths.
 */
export function validateLegacyRoots(
  roots: readonly string[],
  repos: readonly WorktreeRepo[],
  sessionRoots: readonly string[],
): readonly string[] {
  const homes = homeDirectories();
  const out: string[] = [];

  for (const raw of roots) {
    if (raw.length === 0 || /[\0\n]/.test(raw) || !isAbsolute(raw) || resolve(raw) !== raw) {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: must be an absolute, normalized existing directory`,
      );
    }
    if (raw === "/") {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: must not be the filesystem root`,
      );
    }

    let st;
    try {
      st = statSync(raw);
    } catch {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: directory does not exist`,
      );
    }
    if (!st.isDirectory()) {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: path is not a directory`,
      );
    }

    let canon: string;
    try {
      canon = realpathSync(raw);
    } catch {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: unable to resolve canonical path`,
      );
    }
    if (canon === "/") {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: must not resolve to the filesystem root`,
      );
    }
    if (homes.includes(raw) || homes.includes(canon)) {
      throw new WorktreeUsageError(
        `invalid --legacy-root ${JSON.stringify(raw)}: must not be the home directory`,
      );
    }

    for (const repo of repos) {
      if (repo.stable.length === 0) continue;
      const stableAbs = resolve(repo.stable);
      const stableCanon = canonicalPath(stableAbs);
      if (sameOrWithinPath(stableAbs, raw) || sameOrWithinPath(stableCanon, canon)) {
        throw new WorktreeUsageError(
          `invalid --legacy-root ${JSON.stringify(raw)}: must not be a stable checkout or inside one (${repo.stable})`,
        );
      }
    }

    for (const sRoot of sessionRoots) {
      if (sRoot.length === 0) continue;
      const sAbs = resolve(sRoot);
      const sCanon = canonicalPath(sAbs);
      if (sameOrWithinPath(sAbs, raw) || sameOrWithinPath(sCanon, canon)) {
        throw new WorktreeUsageError(
          `invalid --legacy-root ${JSON.stringify(raw)}: must not be equal to or inside a session root (${sRoot})`,
        );
      }
    }

    if (!out.includes(canon)) {
      out.push(canon);
    }
  }

  return out;
}

function matchCanonicalLegacyRoot(
  wtPath: string,
  canonicalLegacyRoots: readonly string[],
  allowMissingTail: boolean,
): string | null {
  if (canonicalLegacyRoots.length === 0) return null;
  const wtCanon = resolveCanonicalForContainment(wtPath, allowMissingTail);
  if (wtCanon === null) return null;
  for (const root of canonicalLegacyRoots) {
    if (isStrictlyWithinPath(root, wtCanon)) {
      return root;
    }
  }
  return null;
}

function resolveCurrentLegacyRoots(roots: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const raw of roots) {
    try {
      const st = statSync(raw);
      if (!st.isDirectory()) continue;
      const canon = realpathSync(raw);
      if (canon !== "/" && !out.includes(canon)) {
        out.push(canon);
      }
    } catch {
      // missing or unreadable root during revalidation
    }
  }
  return out;
}

interface WorktreePathInfo {
  readonly abs: string;
  readonly canon: string | null;
}

function toWorktreePathInfo(p: string): WorktreePathInfo {
  return {
    abs: resolve(p),
    canon: resolveCanonicalForContainment(p, true),
  };
}

function containsNestedWorktree(wtPath: string, inventory: readonly WorktreePathInfo[]): boolean {
  const outerAbs = resolve(wtPath);
  const outerCanon = resolveCanonicalForContainment(wtPath, true);
  for (const other of inventory) {
    if (isStrictlyWithinPath(outerAbs, other.abs)) {
      return true;
    }
    if (
      outerCanon !== null &&
      other.canon !== null &&
      isStrictlyWithinPath(outerCanon, other.canon)
    ) {
      return true;
    }
  }
  return false;
}

interface RawWorktreeRow {
  readonly path: string;
  readonly head: string;
  readonly branch: string;
  readonly locked: boolean;
  readonly prunable: boolean;
  readonly bare: boolean;
}

/** `complete` is false when registrations may be missing from `rows`. */
async function parseWorktreePorcelain(
  repo: string,
): Promise<{ readonly rows: readonly RawWorktreeRow[]; readonly complete: boolean }> {
  const rows: RawWorktreeRow[] = [];
  let complete = true;
  let currentPath = "";
  let currentHead = "";
  let currentBranch = "";
  let currentLocked = false;
  let currentPrunable = false;
  let currentBare = false;

  const flush = (): void => {
    if (currentPath.length > 0 && !currentBare) {
      rows.push({
        path: currentPath,
        head: currentHead,
        branch: currentBranch,
        locked: currentLocked,
        prunable: currentPrunable,
        bare: currentBare,
      });
    }
    currentPath = "";
    currentHead = "";
    currentBranch = "";
    currentLocked = false;
    currentPrunable = false;
    currentBare = false;
  };

  const res = await streamGitNulRecords(
    ["worktree", "list", "--porcelain", "-z"],
    (rec) => {
      const line = decodeStrictUtf8(rec);
      if (line === null) {
        complete = false;
        return true;
      }
      if (line.length === 0) {
        flush();
        return true;
      }
      if (line.startsWith("worktree ")) {
        if (currentPath.length > 0) flush();
        currentPath = line.slice("worktree ".length);
      } else if (line.startsWith("HEAD ")) {
        currentHead = line.slice("HEAD ".length);
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length);
        currentBranch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "locked" || line.startsWith("locked ")) {
        currentLocked = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        currentPrunable = true;
      } else if (line === "bare") {
        currentBare = true;
      }
      return true;
    },
    { cwd: repo },
  );

  flush();
  if (res.exitCode !== 0 || res.timedOut || res.overflowed) {
    return { rows: [], complete: false };
  }
  return { rows, complete };
}

function classifyWorktree(
  wtPath: string,
  repo: WorktreeRepo,
  taskRoots: readonly string[],
  sessionRoots: readonly string[],
): { readonly kind: WorktreeKind; readonly name: string } {
  if (repo.stable.length > 0 && samePath(wtPath, repo.stable)) {
    return { kind: "stable", name: basename(wtPath) };
  }
  for (const sRoot of sessionRoots) {
    const rel = relWithin(sRoot, wtPath);
    if (rel !== null) {
      return { kind: "session", name: basename(wtPath) };
    }
  }
  for (const tRoot of taskRoots) {
    const rel = relWithin(join(tRoot, repo.project), wtPath);
    if (rel !== null && !rel.includes(sep) && !rel.includes("/")) {
      return { kind: "task", name: rel };
    }
  }
  return { kind: "legacy", name: basename(wtPath) };
}

/** Collect live process cwd and open-FD paths via Linux `/proc` (empty on non-Linux). */
export function collectLiveProcessPaths(): readonly string[] {
  let entries: readonly string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  const paths: string[] = [];
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    const base = `/proc/${pid}`;
    try {
      paths.push(readlinkSync(`${base}/cwd`));
    } catch {
      // unreadable process
    }
    let fds: readonly string[];
    try {
      fds = readdirSync(`${base}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const target = readlinkSync(`${base}/fd/${fd}`);
        if (target.startsWith("/")) {
          paths.push(target.endsWith(" (deleted)") ? target.slice(0, -10) : target);
        }
      } catch {
        // closed fd
      }
    }
  }
  return paths;
}

function isPathInUse(livePaths: readonly string[], wtPath: string): boolean {
  const roots = [resolve(wtPath)];
  const canon = canonicalPath(wtPath);
  if (canon !== roots[0]) roots.push(canon);
  for (const candidate of livePaths) {
    for (const r of roots) {
      if (candidate === r || candidate.startsWith(`${r}/`)) {
        return true;
      }
    }
  }
  return false;
}

/** Parse Linux `/proc/self/mountinfo` to detect any nested or bind mountpoints. */
function collectMountPoints(): readonly string[] {
  let raw: string;
  try {
    raw = readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return [];
  }
  const mounts: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.length === 0) continue;
    const fields = line.split(" ");
    const mp = fields[4];
    if (mp !== undefined && mp.startsWith("/")) {
      mounts.push(
        mp.replace(/\\([0-7]{3})/g, (_, oct: string) =>
          String.fromCharCode(Number.parseInt(oct, 8)),
        ),
      );
    }
  }
  return mounts;
}

function hasNestedMount(mountPoints: readonly string[], wtPath: string): boolean {
  const roots = [resolve(wtPath)];
  const canon = canonicalPath(wtPath);
  if (canon !== roots[0]) roots.push(canon);
  for (const mp of mountPoints) {
    for (const r of roots) {
      if (mp === r || mp.startsWith(`${r}/`)) {
        return true;
      }
    }
  }
  return false;
}

async function resolveWorktreeAdminDir(wtPath: string): Promise<{
  readonly gitDir: string;
  readonly commonDir: string;
} | null> {
  const gitDir = await gitOut(wtPath, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const commonDir = await gitOut(wtPath, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (gitDir === null || commonDir === null) return null;
  return { gitDir, commonDir };
}

/** Check for worktree-private `refs/worktree/*` or in-progress Git operations (`MERGE_HEAD`, `REBASE_HEAD`, etc.). */
function hasPendingOpsOrPrivateRefs(worktreeAdminDir: string): boolean {
  for (const marker of IN_PROGRESS_OP_MARKERS) {
    if (existsSync(join(worktreeAdminDir, marker))) {
      return true;
    }
  }
  const wtRefsDir = join(worktreeAdminDir, "refs", "worktree");
  if (existsSync(wtRefsDir)) {
    try {
      const entries = readdirSync(wtRefsDir);
      if (entries.length > 0) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** Check tracked/untracked cleanliness (`-z -uall`), index hints (`assume-unchanged`/`skip-worktree`), sparse checkout, and mode-160000 gitlinks. */
async function inspectWorktreeSafety(wtPath: string): Promise<{
  readonly ok: boolean;
  readonly dirty: boolean;
  readonly hasSubmodulesOrGitlinks: boolean;
  readonly hasIndexHintsOrSparse: boolean;
  readonly nonUtf8: boolean;
  readonly reason?: string;
}> {
  let dirty = false;
  const statusRes = await streamGitNulRecords(
    ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    (rec) => {
      if (rec.length > 0) {
        dirty = true;
        return false;
      }
      return true;
    },
    { cwd: wtPath },
  );
  if (statusRes.nonUtf8) {
    return {
      ok: false,
      dirty: true,
      hasSubmodulesOrGitlinks: false,
      hasIndexHintsOrSparse: false,
      nonUtf8: true,
      reason: "non-utf8 path",
    };
  }
  if ((statusRes.exitCode !== 0 && !dirty) || statusRes.timedOut || statusRes.overflowed) {
    return {
      ok: false,
      dirty: true,
      hasSubmodulesOrGitlinks: false,
      hasIndexHintsOrSparse: false,
      nonUtf8: false,
      reason: "status failed",
    };
  }

  const sparse = await gitOut(wtPath, ["config", "--bool", "--get", "core.sparseCheckout"]);
  if (sparse === "true") {
    return {
      ok: true,
      dirty,
      hasSubmodulesOrGitlinks: false,
      hasIndexHintsOrSparse: true,
      nonUtf8: false,
      reason: "sparse checkout",
    };
  }

  let hasGitlinks = existsSync(join(wtPath, ".gitmodules"));
  let hasIndexHints = false;

  const lsRes = await streamGitNulRecords(
    ["ls-files", "-v", "--stage", "-z"],
    (rec) => {
      const line = decodeStrictUtf8(rec);
      if (line === null) return false;
      if (line.length === 0) return true;
      const flag = line[0] ?? "";
      if (flag === "S" || (flag >= "a" && flag <= "z")) {
        hasIndexHints = true;
        return false;
      }
      const rest = line.slice(2);
      if (rest.startsWith("160000 ")) {
        hasGitlinks = true;
        return false;
      }
      return true;
    },
    { cwd: wtPath },
  );
  if (lsRes.nonUtf8) {
    return {
      ok: false,
      dirty: true,
      hasSubmodulesOrGitlinks: hasGitlinks,
      hasIndexHintsOrSparse: hasIndexHints,
      nonUtf8: true,
      reason: "non-utf8 path",
    };
  }
  if (
    (lsRes.exitCode !== 0 && !hasIndexHints && !hasGitlinks) ||
    lsRes.timedOut ||
    lsRes.overflowed
  ) {
    return {
      ok: false,
      dirty: true,
      hasSubmodulesOrGitlinks: hasGitlinks,
      hasIndexHintsOrSparse: hasIndexHints,
      nonUtf8: false,
      reason: "ls-files failed",
    };
  }

  return {
    ok: true,
    dirty,
    hasSubmodulesOrGitlinks: hasGitlinks,
    hasIndexHintsOrSparse: hasIndexHints,
    nonUtf8: false,
  };
}

/**
 * Prove whether `headOid` is already merged into `origin/<defaultBranch>`:
 * 1. Direct ancestor (`git merge-base --is-ancestor <headOid> <targetOid>`), OR
 * 2. Squash/rebase merge proof: `headOid` has real changes relative to merge-base
 *    AND `git merge-tree --write-tree <targetOid> <headOid>` exits 0 with a
 *    resulting tree OID identical to `<targetOid>^{tree}`.
 */
async function proveMerged(
  repo: string,
  headOid: string,
  defaultBranch: string,
): Promise<{ readonly merged: boolean; readonly targetRef: string; readonly targetOid: string }> {
  if (defaultBranch.length === 0 || headOid.length === 0) {
    return { merged: false, targetRef: "", targetOid: "" };
  }
  const targetRef = `refs/remotes/origin/${defaultBranch}`;
  const targetOid = await gitOut(repo, ["rev-parse", "--verify", `${targetRef}^{commit}`]);
  if (targetOid === null) {
    return { merged: false, targetRef, targetOid: "" };
  }

  const anc = await runGit(["merge-base", "--is-ancestor", headOid, targetOid], { cwd: repo });
  if (anc.exitCode === 0 && !anc.timedOut) {
    return { merged: true, targetRef, targetOid };
  }

  const base = await gitOut(repo, ["merge-base", headOid, targetOid]);
  if (base === null) return { merged: false, targetRef, targetOid };

  const headTree = await gitOut(repo, ["rev-parse", "--verify", `${headOid}^{tree}`]);
  const baseTree = await gitOut(repo, ["rev-parse", "--verify", `${base}^{tree}`]);
  const targetTree = await gitOut(repo, ["rev-parse", "--verify", `${targetOid}^{tree}`]);
  if (headTree === null || baseTree === null || targetTree === null) {
    return { merged: false, targetRef, targetOid };
  }
  if (headTree === baseTree) {
    return { merged: false, targetRef, targetOid };
  }

  const mt = await runGit(["merge-tree", "--write-tree", "--no-messages", targetOid, headOid], {
    cwd: repo,
  });
  if (mt.exitCode !== 0 || mt.timedOut) {
    return { merged: false, targetRef, targetOid };
  }
  const mergedTree = mt.stdout.trim().split("\n")[0]?.trim() ?? "";
  return {
    merged: mergedTree.length > 0 && mergedTree === targetTree,
    targetRef,
    targetOid,
  };
}

function isNixOutLink(fullPath: string): boolean {
  if (!NIX_OUT_LINK_RE.test(basename(fullPath))) return false;
  try {
    const st = lstatSync(fullPath);
    if (!st.isSymbolicLink()) return false;
    return realpathSync(fullPath).startsWith("/nix/store/");
  } catch {
    return false;
  }
}

/** Uninspectable paths count as regular files, so a cache name never excuses them. */
function isRegularFile(fullPath: string): boolean {
  try {
    return lstatSync(fullPath).isFile();
  } catch {
    return true;
  }
}

async function inspectIgnoredContent(
  wtPath: string,
  opts: GCOptions,
): Promise<{
  readonly allowed: boolean;
  readonly usedDeclaredIgnored: readonly string[];
  readonly reason?: string;
}> {
  const entries: string[] = [];
  let nonUtf8 = false;
  const res = await streamGitNulRecords(
    ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
    (rec) => {
      const s = decodeStrictUtf8(rec);
      if (s === null) {
        nonUtf8 = true;
        return false;
      }
      if (s.length > 0) entries.push(s);
      return true;
    },
    { cwd: wtPath },
  );
  if (nonUtf8) return { allowed: false, usedDeclaredIgnored: [], reason: "non-utf8 path" };
  if (res.exitCode !== 0 || res.timedOut || res.overflowed) {
    return { allowed: false, usedDeclaredIgnored: [], reason: "ignored-content scan failed" };
  }
  if (entries.length === 0) {
    return { allowed: true, usedDeclaredIgnored: [] };
  }

  const declaredSet = new Set(opts.pruneIgnored);
  const usedDeclared = new Set<string>();

  for (const rawEntry of entries) {
    const isDir = rawEntry.endsWith("/");
    const rel = isDir ? rawEntry.slice(0, -1) : rawEntry;
    const full = join(wtPath, rel);

    if (opts.pruneRegenerable && isNixOutLink(full)) {
      continue;
    }
    const parts = rel.split("/");
    const cacheDepth = parts.findIndex((p) => REGENERABLE_DIRS.has(p));
    if (
      opts.pruneRegenerable &&
      cacheDepth >= 0 &&
      (isDir || cacheDepth < parts.length - 1 || !isRegularFile(full))
    ) {
      continue;
    }

    let matchedDeclared = false;
    for (const decl of declaredSet) {
      if (rel === decl || rel.startsWith(`${decl}/`)) {
        try {
          const declFull = join(wtPath, decl);
          const st = lstatSync(declFull);
          if (st.isDirectory() && !st.isSymbolicLink()) {
            matchedDeclared = true;
            usedDeclared.add(decl);
            break;
          }
        } catch {
          // not a valid directory
        }
      }
    }
    if (matchedDeclared) {
      continue;
    }

    return { allowed: false, usedDeclaredIgnored: [...usedDeclared], reason: "ignored content" };
  }

  return { allowed: true, usedDeclaredIgnored: [...usedDeclared] };
}

/**
 * Time of the last reflog entry. `git gc` rewrites every worktree's reflog, so
 * its mtime is not activity; unparsable content falls back to the mtime. An
 * absent or empty reflog (all entries expired) carries no activity, while an
 * unreadable one counts as active now.
 */
function lastReflogActivityMs(path: string): number {
  try {
    const last = readFileSync(path, "utf8").trimEnd().split("\n").at(-1) ?? "";
    if (last.length === 0) return 0;
    const seconds = /^[0-9a-f]+ [0-9a-f]+ [^\t]*> (\d+) [+-]\d{4}(?:\t|$)/.exec(last)?.[1];
    return seconds === undefined ? statSync(path).mtimeMs : Number(seconds) * 1000;
  } catch (err) {
    return isNotFound(err) ? 0 : Date.now();
  }
}

/** Newest file mtime below `dir`; directories are skipped because cleanup alone changes them. */
function newestFileMtimeMs(dir: string): number {
  let newest = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const mtime = entry.isDirectory() ? newestFileMtimeMs(full) : lstatSync(full).mtimeMs;
      if (mtime > newest) newest = mtime;
    }
  } catch (err) {
    if (!isNotFound(err)) return Date.now();
  }
  return newest;
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

async function computeIdleAgeMs(
  wtPath: string,
  adminDir: string,
  declaredIgnored: readonly string[] = [],
): Promise<number> {
  let newest = 0;
  const bump = (p: string): void => {
    try {
      const st = statSync(p);
      if (st.mtimeMs > newest) newest = st.mtimeMs;
    } catch {
      // missing
    }
  };

  bump(wtPath);
  bump(join(adminDir, "index"));
  bump(join(adminDir, "HEAD"));
  newest = Math.max(newest, lastReflogActivityMs(join(adminDir, "logs", "HEAD")));
  for (const dir of declaredIgnored) {
    newest = Math.max(newest, newestFileMtimeMs(join(wtPath, dir)));
  }

  await streamGitNulRecords(
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    (rec) => {
      const rel = decodeStrictUtf8(rec);
      if (rel !== null && rel.length > 0) {
        bump(join(wtPath, rel));
      }
      return true;
    },
    { cwd: wtPath },
  );

  if (newest === 0) return 0;
  return Math.max(0, Date.now() - newest);
}

/** Create a canonical task worktree under `<wtRoot>/<project>/<name>`. */
export async function createWorktree(
  repo: WorktreeRepo,
  wtRoot: string,
  name: string,
  opts: CreateWorktreeOptions,
): Promise<{ readonly path: string; readonly branch: string }> {
  if (!NAME_RE.test(name)) {
    throw new Error(`invalid worktree name ${JSON.stringify(name)} (must match ${NAME_RE.source})`);
  }
  const branch =
    opts.branch !== undefined && opts.branch.trim().length > 0
      ? opts.branch.trim()
      : `codex/${name}`;
  if (!BRANCH_RE.test(branch)) {
    throw new Error(
      `invalid branch name ${JSON.stringify(branch)} (must match ${BRANCH_RE.source})`,
    );
  }
  if (opts.from.trim().length === 0) {
    throw new Error("--from ref is required");
  }

  const dest = join(resolve(wtRoot), repo.project, name);
  if (existsSync(dest)) {
    throw new Error(`worktree path already exists: ${dest}`);
  }

  if (opts.fetch) {
    const fetchRes = await runGit(["fetch", "--prune", "origin"], { cwd: repo.repo });
    if (fetchRes.exitCode !== 0 || fetchRes.timedOut) {
      throw new Error(
        `git fetch failed in ${repo.repo}: ${fetchRes.stderr.trim() || `exit ${fetchRes.exitCode}`}`,
      );
    }
  }

  mkdirSync(dirname(dest), { recursive: true, mode: 0o755 });
  const branchExists = await gitRefExists(repo.repo, `refs/heads/${branch}`);
  const addArgs = branchExists
    ? ["worktree", "add", dest, branch]
    : ["worktree", "add", "-b", branch, dest, opts.from];
  const addRes = await runGit(addArgs, { cwd: repo.repo });
  if (addRes.exitCode !== 0 || addRes.timedOut) {
    throw new Error(
      `git worktree add failed: ${addRes.stderr.trim() || `exit ${addRes.exitCode}`}`,
    );
  }

  return { path: dest, branch };
}

/** List worktrees across `repos`, sorted by project then name. */
export async function listWorktrees(
  wtRoot: string,
  repos: readonly WorktreeRepo[],
  projectFilter?: string,
): Promise<readonly WorktreeEntry[]> {
  const taskRoots = allTaskRoots(wtRoot);
  const sessionRoots = resolveSessionRoots();
  const entries: WorktreeEntry[] = [];

  for (const repo of repos) {
    if (projectFilter !== undefined && projectFilter.length > 0 && repo.project !== projectFilter) {
      continue;
    }
    const { rows } = await parseWorktreePorcelain(repo.repo);
    for (const row of rows) {
      const { kind, name } = classifyWorktree(row.path, repo, taskRoots, sessionRoots);
      const missing = row.prunable || !existsSync(row.path);
      let dirty = false;
      let ageDays = 0;
      if (!missing) {
        const safety = await inspectWorktreeSafety(row.path);
        dirty = safety.dirty || !safety.ok;
        const admin = await resolveWorktreeAdminDir(row.path);
        if (admin !== null) {
          const idleMs = await computeIdleAgeMs(row.path, admin.gitDir);
          ageDays = Math.floor(idleMs / (24 * 3600 * 1000));
        }
      }
      const mergeProof = await proveMerged(repo.repo, row.head, repo.defaultBranch);
      entries.push({
        project: repo.project,
        name,
        kind,
        path: row.path,
        repo: repo.repo,
        branch: row.branch,
        head: row.head,
        dirty,
        merged: mergeProof.merged,
        age_days: ageDays,
        default_branch: repo.defaultBranch,
        locked: row.locked,
        ...(missing ? { missing: true } : {}),
      });
    }
  }

  entries.sort((a, b) => {
    if (a.project !== b.project) return a.project < b.project ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return entries;
}

/** Remove a single verified worktree by exact path (never calls repo-wide `git worktree prune`). */
export async function removeWorktree(
  entry: WorktreeEntry,
  opts: RemoveWorktreeOptions,
): Promise<void> {
  if (!opts.force) {
    if (entry.kind === "stable") {
      throw new Error(`refusing to remove stable checkout ${entry.path}`);
    }
    if (entry.dirty) {
      throw new Error(
        `worktree ${entry.project}/${entry.name} is dirty (pass --force to override)`,
      );
    }
    if (!entry.merged) {
      throw new Error(
        `worktree ${entry.project}/${entry.name} is not merged into origin/${entry.default_branch} (pass --force to override)`,
      );
    }
  }

  const rmArgs = opts.force
    ? ["worktree", "remove", "--force", entry.path]
    : ["worktree", "remove", entry.path];
  const rmRes = await runGit(rmArgs, { cwd: entry.repo });
  if (rmRes.exitCode !== 0 || rmRes.timedOut) {
    throw new Error(
      `git worktree remove failed: ${rmRes.stderr.trim() || `exit ${rmRes.exitCode}`}`,
    );
  }

  if (opts.deleteBranch && entry.branch.length > 0 && entry.branch !== entry.default_branch) {
    const flag = opts.force ? "-D" : "-d";
    const brRes = await runGit(["branch", flag, entry.branch], { cwd: entry.repo });
    if (brRes.exitCode !== 0) {
      throw new Error(`git branch ${flag} ${entry.branch} failed: ${brRes.stderr.trim()}`);
    }
  }
}

async function runBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<readonly R[]> {
  const results: R[] = [];
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      const item = items[idx];
      if (item === undefined) return;
      results[idx] = await worker(item);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Lazily plan conservative garbage collection across all `repos`. */
export async function planGC(
  wtRoot: string,
  repos: readonly WorktreeRepo[],
  opts: GCOptions,
): Promise<readonly GCAction[]> {
  validatePruneIgnoredPaths(opts.pruneIgnored);
  const taskRoots = allTaskRoots(wtRoot);
  const sessionRoots = resolveSessionRoots();
  const canonicalLegacyRoots = validateLegacyRoots(opts.legacyRoots ?? [], repos, sessionRoots);
  const livePaths = collectLiveProcessPaths();
  const mountPoints = collectMountPoints();

  interface Candidate {
    readonly repo: WorktreeRepo;
    readonly row: RawWorktreeRow;
    readonly kind: WorktreeKind;
    readonly name: string;
  }

  const candidates: Candidate[] = [];
  let inventoryComplete = true;
  for (const repo of repos) {
    const { rows, complete } = await parseWorktreePorcelain(repo.repo);
    if (!complete) inventoryComplete = false;
    for (const row of rows) {
      const { kind, name } = classifyWorktree(row.path, repo, taskRoots, sessionRoots);
      candidates.push({ repo, row, kind, name });
    }
  }

  const inventoryPaths: WorktreePathInfo[] = candidates.map((c) => toWorktreePathInfo(c.row.path));
  for (const repo of repos) {
    if (repo.stable.length > 0) {
      inventoryPaths.push(toWorktreePathInfo(repo.stable));
    }
  }

  const evaluate = async (c: Candidate): Promise<GCAction> => {
    const baseEntry = (overrides?: Partial<WorktreeEntry>): WorktreeEntry => ({
      project: c.repo.project,
      name: c.name,
      kind: c.kind,
      path: c.row.path,
      repo: c.repo.repo,
      branch: c.row.branch,
      head: c.row.head,
      dirty: false,
      merged: false,
      age_days: 0,
      default_branch: c.repo.defaultBranch,
      locked: c.row.locked,
      ...overrides,
    });

    let matchedLegacyRoot: string | null = null;
    if (c.kind === "legacy") {
      matchedLegacyRoot = matchCanonicalLegacyRoot(c.row.path, canonicalLegacyRoots, true);
      if (matchedLegacyRoot === null) {
        return { entry: baseEntry(), action: "skip", reason: `kind: ${c.kind}` };
      }
    } else if (c.kind !== "task") {
      return { entry: baseEntry(), action: "skip", reason: `kind: ${c.kind}` };
    }
    if (c.row.locked) {
      return { entry: baseEntry(), action: "skip", reason: "locked" };
    }
    if (c.row.prunable || !existsSync(c.row.path)) {
      return { entry: baseEntry({ missing: true }), action: "skip", reason: "missing path" };
    }
    if (c.repo.defaultBranch.length === 0) {
      return { entry: baseEntry(), action: "skip", reason: "unknown default branch" };
    }
    if (isPathInUse(livePaths, c.row.path)) {
      return { entry: baseEntry(), action: "skip", reason: "in use" };
    }
    if (hasNestedMount(mountPoints, c.row.path)) {
      return { entry: baseEntry(), action: "skip", reason: "nested mount" };
    }
    if (containsNestedWorktree(c.row.path, inventoryPaths)) {
      return { entry: baseEntry(), action: "skip", reason: "contains nested worktree" };
    }
    if (!inventoryComplete) {
      return { entry: baseEntry(), action: "skip", reason: "incomplete worktree inventory" };
    }

    let rootStat;
    try {
      rootStat = lstatSync(c.row.path);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        return { entry: baseEntry(), action: "skip", reason: "unsupported path" };
      }
    } catch {
      return { entry: baseEntry({ missing: true }), action: "skip", reason: "missing path" };
    }

    const admin = await resolveWorktreeAdminDir(c.row.path);
    if (admin === null || admin.gitDir === admin.commonDir) {
      return { entry: baseEntry(), action: "skip", reason: "unsupported path" };
    }
    if (hasPendingOpsOrPrivateRefs(admin.gitDir)) {
      return {
        entry: baseEntry(),
        action: "skip",
        reason: "pending git operation or worktree ref",
      };
    }

    const safety = await inspectWorktreeSafety(c.row.path);
    if (safety.nonUtf8) {
      return { entry: baseEntry({ dirty: true }), action: "skip", reason: "non-utf8 path" };
    }
    if (safety.hasSubmodulesOrGitlinks) {
      return { entry: baseEntry(), action: "skip", reason: "submodules" };
    }
    if (safety.hasIndexHintsOrSparse) {
      return {
        entry: baseEntry({ dirty: true }),
        action: "skip",
        reason: "index hints or sparse checkout",
      };
    }
    if (!safety.ok || safety.dirty) {
      return { entry: baseEntry({ dirty: true }), action: "skip", reason: "dirty" };
    }

    const ignored = await inspectIgnoredContent(c.row.path, opts);
    if (!ignored.allowed) {
      return { entry: baseEntry(), action: "skip", reason: ignored.reason ?? "ignored content" };
    }

    const idleMs = await computeIdleAgeMs(c.row.path, admin.gitDir, ignored.usedDeclaredIgnored);
    const ageDays = Math.floor(idleMs / (24 * 3600 * 1000));
    const requiredMinAgeMs =
      ignored.usedDeclaredIgnored.length > 0
        ? Math.max(opts.minAgeMs, opts.pruneIgnoredMinAgeMs)
        : opts.minAgeMs;
    if (requiredMinAgeMs > 0 && idleMs < requiredMinAgeMs) {
      return {
        entry: baseEntry({ age_days: ageDays }),
        action: "skip",
        reason: ignored.usedDeclaredIgnored.length > 0 ? "declared ignored too young" : "too young",
      };
    }

    const mergeProof = await proveMerged(c.repo.repo, c.row.head, c.repo.defaultBranch);
    if (!mergeProof.merged) {
      return {
        entry: baseEntry({ age_days: ageDays, merged: false }),
        action: "skip",
        reason: "unmerged",
      };
    }

    return {
      entry: baseEntry({ age_days: ageDays, merged: true }),
      action: "remove",
      reason: "merged and clean",
      proof: {
        dev: rootStat.dev,
        ino: rootStat.ino,
        commonGitDir: admin.commonDir,
        worktreeAdminDir: admin.gitDir,
        headOid: c.row.head,
        targetRef: mergeProof.targetRef,
        targetOid: mergeProof.targetOid,
        requiredMinAgeMs,
        ...(matchedLegacyRoot !== null ? { legacyRootCanonical: matchedLegacyRoot } : {}),
      },
    };
  };

  const actions = await runBounded(candidates, 4, evaluate);
  return actions.toSorted((a, b) => {
    if (a.entry.project !== b.entry.project) return a.entry.project < b.entry.project ? -1 : 1;
    if (a.entry.name !== b.entry.name) return a.entry.name < b.entry.name ? -1 : 1;
    return a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0;
  });
}

async function revalidateBeforeRemove(
  action: GCAction,
  opts: GCOptions,
  inventoryPaths: readonly WorktreePathInfo[],
): Promise<string | null> {
  const proof = action.proof;
  if (proof === undefined) return "missing identity proof";

  const wtPath = action.entry.path;
  let st;
  try {
    st = lstatSync(wtPath);
    if (!st.isDirectory() || st.isSymbolicLink()) return "path changed";
  } catch {
    return "missing path";
  }
  if (st.dev !== proof.dev || st.ino !== proof.ino) {
    return "directory identity changed";
  }

  if (action.entry.kind === "legacy") {
    const wtCanon = resolveCanonicalForContainment(wtPath, false);
    const currentRoots = resolveCurrentLegacyRoots(opts.legacyRoots ?? []);
    if (
      wtCanon === null ||
      proof.legacyRootCanonical === undefined ||
      !isStrictlyWithinPath(proof.legacyRootCanonical, wtCanon) ||
      !currentRoots.some((root) => isStrictlyWithinPath(root, wtCanon))
    ) {
      return "outside legacy root";
    }
  }

  const livePaths = collectLiveProcessPaths();
  if (isPathInUse(livePaths, wtPath)) return "in use";

  const mountPoints = collectMountPoints();
  if (hasNestedMount(mountPoints, wtPath)) return "nested mount";

  if (containsNestedWorktree(wtPath, inventoryPaths)) return "contains nested worktree";

  const admin = await resolveWorktreeAdminDir(wtPath);
  if (
    admin === null ||
    admin.commonDir !== proof.commonGitDir ||
    admin.gitDir !== proof.worktreeAdminDir
  ) {
    return "git admin identity changed";
  }
  if (existsSync(join(admin.gitDir, "locked"))) return "locked";
  if (hasPendingOpsOrPrivateRefs(admin.gitDir)) return "pending git operation or worktree ref";

  const headNow = await gitOut(wtPath, ["rev-parse", "--verify", "HEAD"]);
  if (headNow === null || headNow !== proof.headOid) return "HEAD changed";

  const safety = await inspectWorktreeSafety(wtPath);
  if (
    !safety.ok ||
    safety.dirty ||
    safety.hasSubmodulesOrGitlinks ||
    safety.hasIndexHintsOrSparse ||
    safety.nonUtf8
  ) {
    return safety.reason ?? "became dirty";
  }

  const ignored = await inspectIgnoredContent(wtPath, opts);
  if (!ignored.allowed) return ignored.reason ?? "ignored content changed";

  const idleMs = await computeIdleAgeMs(wtPath, admin.gitDir, ignored.usedDeclaredIgnored);
  const minAge =
    ignored.usedDeclaredIgnored.length > 0
      ? Math.max(opts.minAgeMs, opts.pruneIgnoredMinAgeMs)
      : proof.requiredMinAgeMs;
  if (minAge > 0 && idleMs < minAge) return "became too young";

  const mergeNow = await proveMerged(action.entry.repo, headNow, action.entry.default_branch);
  if (!mergeNow.merged || mergeNow.targetOid !== proof.targetOid) {
    return "merge proof no longer holds";
  }

  return null;
}

/** Execute a planned GC sweep safely, revalidating every removal target right before unlinking. */
export async function runGC(
  actions: readonly GCAction[],
  opts: GCOptions,
): Promise<{
  readonly removed: readonly GCAction[];
  readonly skipped: readonly GCAction[];
  readonly failed: readonly { readonly action: GCAction; readonly error: string }[];
}> {
  const removed: GCAction[] = [];
  const skipped: GCAction[] = [];
  const failed: { readonly action: GCAction; readonly error: string }[] = [];
  const inventoryPaths = actions.map((a) => toWorktreePathInfo(a.entry.path));

  for (const action of actions) {
    if (action.action !== "remove") {
      skipped.push(action);
      continue;
    }
    const revalReason = await revalidateBeforeRemove(action, opts, inventoryPaths);
    if (revalReason !== null) {
      skipped.push({ ...action, action: "skip", reason: `revalidation: ${revalReason}` });
      continue;
    }
    try {
      const needsForce = opts.pruneRegenerable || opts.pruneIgnored.length > 0;
      await removeWorktree(action.entry, {
        force: needsForce,
        deleteBranch: opts.deleteBranch,
      });
      removed.push(action);
    } catch (err) {
      failed.push({
        action,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { removed, skipped, failed };
}
