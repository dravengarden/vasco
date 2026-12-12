// Keep agent mutations out of Vasco stable integration checkouts.
// Narrow last-line guardrail for stable checkouts that headless tools must
// retain; not a worktree manager or shell sandbox.

import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { shellReadOnly, shellWords } from "./shell-read-only.ts";

const PATCH_FILE = /^\*\*\* (?:(?:Add|Delete|Update) File|Move to): (.+)$/gm;

type JsonMap = Readonly<Record<string, object | string | number | boolean | null | undefined>>;

function isRecord(value: object | string | number | boolean | null | undefined): value is JsonMap {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeDeny(reason: string): void {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    })}\n`,
  );
}

function isFileSafe(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirSafe(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isSameOrInside(parent: string, candidate: string): boolean {
  if (candidate === parent) return true;
  const rel = relative(parent, candidate);
  return rel !== "" && !rel.startsWith("../") && rel !== ".." && !isAbsolute(rel);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolve symlinks like Python's `pathlib.Path.resolve(strict=False)`:
 * resolves existing prefixes via `realpathSync`, re-appends non-existent
 * trailing segments, and rethrows real errors such as `ELOOP`.
 */
function resolveLenient(inputPath: string, depth = 0): string {
  if (depth > 40) {
    throw new Error(`Too many levels of symbolic links: ${inputPath}`);
  }
  const abs = resolve(inputPath);
  const trailing: string[] = [];
  let probe = abs;

  while (true) {
    try {
      const real = realpathSync(probe);
      return trailing.length > 0 ? join(real, ...trailing.toReversed()) : real;
    } catch (err) {
      const code =
        isRecord(err as object) && typeof (err as { readonly code?: string }).code === "string"
          ? (err as { readonly code: string }).code
          : "";
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw err;
      }
      // Follow dangling symlinks (matching Python pathlib.Path.resolve(strict=False))
      // so an external symlink targeting a not-yet-created file inside a stable checkout is caught.
      try {
        const lst = lstatSync(probe);
        if (lst.isSymbolicLink()) {
          const linkTarget = readlinkSync(probe);
          const nextBase = isAbsolute(linkTarget) ? linkTarget : join(dirname(probe), linkTarget);
          const nextPath =
            trailing.length > 0 ? join(nextBase, ...trailing.toReversed()) : nextBase;
          return resolveLenient(nextPath, depth + 1);
        }
      } catch {
        // probe itself does not exist; walk up to parent.
      }
      const parent = dirname(probe);
      if (parent === probe) {
        return trailing.length > 0 ? join(probe, ...trailing.toReversed()) : probe;
      }
      trailing.push(basename(probe));
      probe = parent;
    }
  }
}

function gitRun(cwd: string, args: readonly string[]): string | null {
  try {
    const proc = Bun.spawnSync(["git", "-C", cwd, ...args], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) return null;
    return new TextDecoder().decode(proc.stdout).trim();
  } catch {
    return null;
  }
}

function resolveConfigPath(): string {
  return process.env["VASCO_CONFIG"] || "/etc/vasco/config.json";
}

function readHostConfig(): JsonMap | null {
  try {
    const parsed: object | string | number | boolean | null = JSON.parse(
      readFileSync(resolveConfigPath(), "utf8"),
    );
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Retired workspace marker files and the current form that replaces each. */
const RETIRED_ROOT_FILES: readonly (readonly [string, string])[] = [
  ["lattice.config.ts", "vasco.config.ts"],
  ["lasso.config.ts", "vasco.config.ts"],
  ["lasso.toml", "vasco.config.ts"],
  ["project-defs/registry.toml", "project-defs/index.ts"],
];

function entryExistsSafe(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** First retired marker in `dir` (existence only; the file is never read). */
function findRetiredMarker(
  dir: string,
): { readonly file: string; readonly current: string } | undefined {
  for (const [file, current] of RETIRED_ROOT_FILES) {
    if (entryExistsSafe(join(dir, file))) return { file, current };
  }
  let entries;
  try {
    entries = readdirSync(join(dir, "project-defs"), { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries.toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const file = `project-defs/${entry.name}/project.toml`;
    if (entryExistsSafe(join(dir, file))) {
      return { file, current: `project-defs/${entry.name}/project.ts` };
    }
  }
  return undefined;
}

class WorktreeGuardContext {
  private cachedRoot: string | null | undefined;
  private retired: { readonly file: string; readonly current: string } | undefined;
  private cachedDiscovery:
    | { readonly primaries: ReadonlySet<string>; readonly error: string | null }
    | undefined;
  private readonly linkedCache = new Map<string, ReadonlySet<string>>();

  /** The retired marker that stopped workspace discovery, if any. */
  retiredMarker(): {
    readonly root: string;
    readonly file: string;
    readonly current: string;
  } | null {
    const root = this.vascoRoot();
    return root !== null && this.retired !== undefined ? { root, ...this.retired } : null;
  }

  vascoRoot(): string | null {
    if (this.cachedRoot !== undefined) return this.cachedRoot;
    this.cachedRoot = this.discoverRoot();
    if (this.cachedRoot !== null) this.retired = findRetiredMarker(this.cachedRoot);
    return this.cachedRoot;
  }

  private discoverRoot(): string | null {
    const cfg = readHostConfig();
    if (cfg !== null) {
      const pathsObj = cfg["paths"];
      if (
        isRecord(pathsObj) &&
        typeof pathsObj["root"] === "string" &&
        pathsObj["root"].length > 0
      ) {
        return resolveLenient(pathsObj["root"]);
      }
    }
    const root = (process.env["VASCO_ROOT"] ?? "").trim();
    if (root.length > 0) {
      return resolveLenient(root);
    }
    // Stop at the first current or retired marker; never skip a retired
    // workspace to reach an outer one.
    let dir = resolveLenient(process.cwd());
    while (true) {
      if (
        isFileSafe(join(dir, "vasco.config.ts")) ||
        isFileSafe(join(dir, "project-defs", "index.ts")) ||
        findRetiredMarker(dir) !== undefined
      ) {
        return dir;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  }

  private hostProtectedPrimaries(): ReadonlySet<string> {
    const out = new Set<string>();
    const cfg = readHostConfig();
    if (cfg === null) return out;
    const pathsObj = cfg["paths"];
    if (!isRecord(pathsObj)) return out;
    const extra = pathsObj["protected_primaries"];
    if (Array.isArray(extra)) {
      for (const item of extra) {
        if (typeof item === "string" && item.length > 0) {
          try {
            out.add(resolveLenient(item));
          } catch {
            // ignore invalid extra entry
          }
        }
      }
    }
    return out;
  }

  registryDiscovery(): { readonly primaries: ReadonlySet<string>; readonly error: string | null } {
    if (this.cachedDiscovery !== undefined) return this.cachedDiscovery;

    const central = this.vascoRoot();
    const primaries = new Set<string>(this.hostProtectedPrimaries());
    if (central === null) {
      this.cachedDiscovery = { primaries, error: null };
      return this.cachedDiscovery;
    }
    primaries.add(central);
    const defsDir = join(central, "project-defs");
    const projectsDir = join(central, "projects");

    if (!existsSync(defsDir)) {
      this.cachedDiscovery = { primaries, error: null };
      return this.cachedDiscovery;
    }

    let entries;
    try {
      entries = readdirSync(defsDir, { withFileTypes: true });
    } catch (err) {
      this.cachedDiscovery = {
        primaries,
        error: `cannot inspect ${defsDir}: ${err instanceof Error ? err.message : String(err)}`,
      };
      return this.cachedDiscovery;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const entryDir = join(defsDir, entry.name);
      if (!isFileSafe(join(entryDir, "project.ts"))) continue;
      const checkout = join(projectsDir, entry.name);
      try {
        if (existsSync(checkout)) {
          primaries.add(resolveLenient(checkout));
        }
      } catch {
        // ignore unresolvable checkout
      }
    }

    this.cachedDiscovery = { primaries, error: null };
    return this.cachedDiscovery;
  }

  registeredPrimaries(): ReadonlySet<string> {
    return this.registryDiscovery().primaries;
  }

  protectedPrimary(cwd: string): string | null {
    const rootText = gitRun(cwd, ["rev-parse", "--show-toplevel"]);
    const gitDir = gitRun(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"]);
    const commonDir = gitRun(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (
      rootText === null ||
      gitDir === null ||
      commonDir === null ||
      rootText.length === 0 ||
      gitDir !== commonDir
    ) {
      return null;
    }
    const root = resolveLenient(rootText);
    return this.registeredPrimaries().has(root) ? root : null;
  }

  linkedWorktreesFor(primary: string): ReadonlySet<string> {
    const cached = this.linkedCache.get(primary);
    if (cached !== undefined) return cached;

    const listing = gitRun(primary, ["worktree", "list", "--porcelain"]);
    if (listing === null || listing.length === 0) {
      const empty = new Set<string>();
      this.linkedCache.set(primary, empty);
      return empty;
    }

    const worktreesAdmin = resolveLenient(join(primary, ".git", "worktrees"));
    const roots = new Set<string>();

    for (const block of listing.split("\n\n")) {
      let rootText: string | null = null;
      let prunable = false;
      for (const line of block.split("\n")) {
        if (line.startsWith("worktree ")) {
          rootText = line.slice("worktree ".length).trim();
        } else if (line === "prunable" || line.startsWith("prunable ")) {
          prunable = true;
        }
      }
      if (rootText === null || rootText.length === 0 || prunable) continue;

      let root: string;
      try {
        root = resolveLenient(rootText);
      } catch {
        continue;
      }
      if (root === primary) continue;

      const gitFile = join(root, ".git");
      try {
        const st = lstatSync(gitFile);
        if (st.isSymbolicLink() || !st.isFile()) continue;
      } catch {
        continue;
      }

      const gitDirText = gitRun(root, ["rev-parse", "--path-format=absolute", "--git-dir"]);
      if (gitDirText === null || gitDirText.length === 0) continue;

      try {
        const gitDir = resolveLenient(gitDirText);
        if (!isSameOrInside(worktreesAdmin, gitDir) || gitDir === worktreesAdmin) {
          continue;
        }
        const backlinkRaw = readFileSync(join(gitDir, "gitdir"), "utf8").trim();
        const backlink = isAbsolute(backlinkRaw) ? backlinkRaw : join(gitDir, backlinkRaw);
        const backlinkEntry = join(resolveLenient(dirname(backlink)), basename(backlink));
        if (backlinkEntry !== gitFile) continue;
      } catch {
        continue;
      }
      roots.add(root);
    }

    this.linkedCache.set(primary, roots);
    return roots;
  }

  private inLinkedWorktree(candidate: string): boolean {
    const central = this.vascoRoot();
    if (central !== null) {
      for (const root of this.linkedWorktreesFor(central)) {
        if (isSameOrInside(root, candidate)) {
          if (isSameOrInside(join(root, ".git"), candidate)) return false;
          return true;
        }
      }
    }

    const projectsDir = central !== null ? join(central, "projects") : null;
    const externalPrimaries = Array.from(this.registeredPrimaries()).filter((p) => p !== central);
    const matchingPrimaries = externalPrimaries.filter((p) => isSameOrInside(p, candidate));
    if (matchingPrimaries.length > 0) {
      for (const owner of matchingPrimaries) {
        for (const root of this.linkedWorktreesFor(owner)) {
          if (isSameOrInside(root, candidate)) {
            if (isSameOrInside(join(root, ".git"), candidate)) return false;
            return true;
          }
        }
      }
      return false;
    }

    if (
      projectsDir !== null &&
      isSameOrInside(projectsDir, candidate) &&
      candidate !== projectsDir
    ) {
      let probe = isDirSafe(candidate) ? candidate : dirname(candidate);
      while (!existsSync(probe) && probe !== dirname(probe)) {
        probe = dirname(probe);
      }
      const commonText = gitRun(probe, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      if (commonText !== null && commonText.length > 0) {
        const common = resolveLenient(commonText);
        if (basename(common) === ".git") {
          const owner = resolveLenient(dirname(common));
          if (externalPrimaries.includes(owner)) {
            for (const root of this.linkedWorktreesFor(owner)) {
              if (isSameOrInside(root, candidate)) {
                if (isSameOrInside(join(root, ".git"), candidate)) return false;
                return true;
              }
            }
          }
        }
      }
    }

    return false;
  }

  private matchProtectedTarget(target: string): string | null {
    if (this.inLinkedWorktree(target)) return null;
    for (const root of this.registeredPrimaries()) {
      if (isSameOrInside(root, target)) return root;
    }
    return null;
  }

  protectedPath(value: string, cwd: string, literal = true): string | null {
    const raw = literal ? value : value.trim().replace(/^["']+|["']+$/g, "");
    const candidate = isAbsolute(raw) ? raw : join(cwd, raw);
    const targets: string[] = [];

    try {
      const name = basename(candidate);
      if (name.length > 0 && candidate !== "/") {
        targets.push(join(resolveLenient(dirname(candidate)), name));
      }
    } catch {
      return this.vascoRoot();
    }

    try {
      targets.push(resolveLenient(candidate));
    } catch {
      return this.vascoRoot();
    }

    for (const target of targets) {
      const matched = this.matchProtectedTarget(target);
      if (matched !== null) return matched;
    }
    return null;
  }

  referencedProtectedPath(command: string, cwd: string): string | null {
    const words = shellWords(command);
    if (words === null) {
      return this.protectedPath(command, cwd, false);
    }

    for (const root of this.registeredPrimaries()) {
      const regex = new RegExp(`${escapeRegExp(root)}(?:/|(?=$|[\\s"';&|)]))`, "g");
      let match = regex.exec(command);
      while (match !== null) {
        const rest = command.slice(match.index);
        const token = rest.split(/[\s"';&|()]/, 1)[0] ?? "";
        const target = this.protectedPath(token, cwd, false);
        if (target !== null) return target;
        match = regex.exec(command);
      }
    }

    const hasNix = words.some((word) => basename(word) === "nix");
    for (const word of words) {
      const candidates: string[] = [word];
      const eqIdx = word.indexOf("=");
      if (eqIdx !== -1) {
        candidates.push(word.slice(eqIdx + 1));
      }
      if (word.startsWith("-") && !word.startsWith("--")) {
        const restFlags = word.slice(1);
        const oIdx = restFlags.indexOf("o");
        if (oIdx !== -1) {
          const attached = restFlags.slice(oIdx + 1);
          if (attached.length > 0) candidates.push(attached);
        }
      }
      for (const candidate of candidates) {
        const target = this.protectedPath(candidate, cwd, true);
        if (target !== null) return target;
        if (hasNix && candidate.includes("#")) {
          const hashTarget = this.protectedPath(candidate.split("#", 1)[0] ?? "", cwd, true);
          if (hashTarget !== null) return hashTarget;
        }
      }
    }
    return null;
  }
}

/** Inspect a PreToolUse hook payload for stable-checkout mutation violations. */
export function inspectWorktreePayload(
  payload: object | string | number | boolean | null | undefined,
): string | null {
  if (!isRecord(payload)) return null;
  const rawInput = payload["tool_input"];
  const toolInput: JsonMap = isRecord(rawInput) ? rawInput : {};
  const workdirRaw = toolInput["workdir"];
  const cwdRaw = payload["cwd"];
  const cwd =
    typeof workdirRaw === "string" && workdirRaw.length > 0
      ? workdirRaw
      : typeof cwdRaw === "string" && cwdRaw.length > 0
        ? cwdRaw
        : ".";
  const tool = payload["tool_name"];
  const command = toolInput["command"];

  if (tool === "Bash" && (typeof command !== "string" || shellReadOnly(command))) {
    return null;
  }

  const ctx = new WorktreeGuardContext();
  const retired = ctx.retiredMarker();
  if (retired !== null) {
    return `RETIRED_SELECTOR: Vasco workspace ${retired.root} uses retired ${retired.file}. Migrate to ${retired.current} before editing.`;
  }
  const { error: discoveryError } = ctx.registryDiscovery();
  if (discoveryError !== null) {
    return `Refusing mutation while Vasco registry discovery is incomplete (${discoveryError}). Repair the workspace registry before editing.`;
  }

  const stable = ctx.protectedPrimary(cwd);

  if (tool === "Edit" || tool === "Write" || tool === "NotebookEdit") {
    const filePath =
      tool === "NotebookEdit"
        ? toolInput["notebook_path"] || toolInput["file_path"]
        : toolInput["file_path"];
    if (typeof filePath !== "string" || filePath.length === 0) {
      return `Could not determine the ${tool} target path. Refusing to bypass the Vasco stable-checkout guardrail.`;
    }
    const target = ctx.protectedPath(filePath, cwd);
    if (target !== null) {
      return `${tool} targets Vasco stable integration checkout ${target}. Create or resume an isolated task worktree from the freshly fetched default branch, then edit there.`;
    }
    if (stable !== null) {
      return `${stable} is a Vasco stable integration checkout. Resume or create an isolated task worktree from the freshly fetched default branch, then edit there.`;
    }
    return null;
  }

  if (tool === "apply_patch") {
    if (typeof command === "string") {
      const paths: string[] = [];
      for (const match of command.matchAll(PATCH_FILE)) {
        const matchedPath = match[1];
        if (matchedPath !== undefined) paths.push(matchedPath);
      }
      for (const p of paths) {
        const target = ctx.protectedPath(p, cwd);
        if (target !== null) {
          return `Patch targets Vasco stable integration checkout ${target}. Create or resume an isolated task worktree from the freshly fetched default branch, then edit there.`;
        }
      }
      if (paths.length > 0) {
        if (stable !== null) {
          return `${stable} is a Vasco stable integration checkout. Set the tool working directory to the isolated task worktree before patching it.`;
        }
        return null;
      }
    }
    if (stable === null) return null;
    return `${stable} is a Vasco stable integration checkout. Resume or create an isolated task worktree from the freshly fetched default branch, then edit there.`;
  }

  if (typeof command !== "string") return null;
  const target = stable ?? ctx.referencedProtectedPath(command, cwd);
  if (target !== null) {
    return `Refusing a shell command that is not provably read-only in stable checkout ${target}. Use an isolated task worktree and follow the owning repository's verification and deployment policy.`;
  }
  return null;
}

/** Run standalone worktree PreToolUse hook reading JSON from stdin. */
export function runWorktreeHookMain(): number {
  let payload: object | string | number | boolean | null;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  const reason = inspectWorktreePayload(payload);
  if (reason !== null) writeDeny(reason);
  return 0;
}

if (import.meta.main) {
  process.exit(runWorktreeHookMain());
}
