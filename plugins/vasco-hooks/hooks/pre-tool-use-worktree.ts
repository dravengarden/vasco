// Keep agent mutations out of Vasco stable integration checkouts and
// machine-local read-only checkouts.
// Narrow last-line guardrail for stable checkouts that headless tools must
// retain; self-contained for standalone plugin mirroring (no imports outside
// `plugins/vasco-hooks/hooks/`).

import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { shellReadOnly, shellWords } from "./shell-read-only.ts";

const PATCH_FILE = /^\*\*\* (?:(?:Add|Delete|Update) File|Move to): (.+)$/gm;

type JsonScalar = string | number | boolean | null;
type JsonLike = JsonScalar | readonly JsonLike[] | { readonly [key: string]: JsonLike };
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

/** Retired workspace marker files/directories and the current form that replaces each. */
const RETIRED_ROOT_FILES: readonly (readonly [string, string])[] = [
  ["lattice.config.ts", "vasco.config.ts"],
  ["lasso.config.ts", "vasco.config.ts"],
  ["lasso.toml", "vasco.config.ts"],
  ["project-defs", "vasco.config.ts"],
];

function entryExistsSafe(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** First retired marker in `dir` (existence only; never read). */
function findRetiredMarker(
  dir: string,
): { readonly file: string; readonly current: string } | undefined {
  for (const [file, current] of RETIRED_ROOT_FILES) {
    if (entryExistsSafe(join(dir, file))) return { file, current };
  }
  return undefined;
}

// Minimal self-contained zero-eval literal parser for `defineWorkspace({ ... })`.
interface Tok {
  readonly kind: "ident" | "string" | "number" | "punct" | "eof";
  readonly value: string;
}

function tokenizeInert(src: string): readonly Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i] ?? "";
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      let closed = false;
      while (i < n) {
        if (src[i] === "*" && src[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      let val = "";
      let closed = false;
      while (i < n) {
        const c = src[i++] ?? "";
        if (c === q) {
          closed = true;
          break;
        }
        if (q === "`" && c === "$" && src[i] === "{") return null;
        if (c === "\\") {
          if (i >= n) return null;
          const e = src[i++] ?? "";
          if (e === "n") val += "\n";
          else if (e === "r") val += "\r";
          else if (e === "t") val += "\t";
          else if (e === "b") val += "\b";
          else if (e === "f") val += "\f";
          else if (e === "v") val += "\v";
          else if (e === "0") val += "\0";
          else if (e === "x") {
            const hex = src.slice(i, i + 2);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
            i += 2;
            val += String.fromCharCode(Number.parseInt(hex, 16));
          } else if (e === "u") {
            if (src[i] === "{") {
              i++;
              let hex = "";
              while (i < n && src[i] !== "}") hex += src[i++];
              if (src[i] !== "}" || !/^[0-9a-fA-F]+$/.test(hex)) return null;
              i++;
              val += String.fromCodePoint(Number.parseInt(hex, 16));
            } else {
              const hex = src.slice(i, i + 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
              i += 4;
              val += String.fromCharCode(Number.parseInt(hex, 16));
            }
          } else if (e === "\\" || e === '"' || e === "'" || e === "`" || e === "$") {
            val += e;
          } else {
            return null;
          }
        } else {
          val += c;
        }
      }
      if (!closed) return null;
      out.push({ kind: "string", value: val });
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let raw = "";
      while (i < n && /[0-9._eE+-]/.test(src[i] ?? "")) {
        const nextCh = src[i] ?? "";
        if ((nextCh === "+" || nextCh === "-") && !raw.endsWith("e") && !raw.endsWith("E")) break;
        raw += src[i++];
      }
      out.push({ kind: "number", value: raw });
      continue;
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$") {
      let raw = "";
      while (i < n && /[A-Za-z0-9_$]/.test(src[i] ?? "")) raw += src[i++];
      out.push({ kind: "ident", value: raw });
      continue;
    }
    if ("{}[](),:;=-".includes(ch)) {
      i++;
      out.push({ kind: "punct", value: ch });
      continue;
    }
    return null;
  }
  out.push({ kind: "eof", value: "" });
  return out;
}

function parseWorkspaceConfigInert(src: string): JsonMap | null {
  const toks = tokenizeInert(src);
  if (toks === null) return null;
  let idx = 0;
  const cur = (): Tok => toks[idx] ?? { kind: "eof", value: "" };
  const next = (): Tok => {
    const t = cur();
    if (idx < toks.length - 1) idx++;
    return t;
  };
  const at = (k: Tok["kind"], v?: string): boolean => {
    const t = cur();
    return t.kind === k && (v === undefined || t.value === v);
  };

  // Skip leading imports
  while (at("ident", "import")) {
    while (!at("punct", ";") && !at("ident", "export") && !at("eof")) next();
    if (at("punct", ";")) next();
  }
  if (!at("ident", "export")) return null;
  next();
  if (at("ident", "default")) {
    next();
  } else if (at("ident", "const")) {
    next();
    if (!at("ident")) return null;
    next();
    if (!at("punct", "=")) return null;
    next();
  } else {
    return null;
  }
  if (!at("ident", "defineWorkspace")) return null;
  next();
  if (!at("punct", "(")) return null;
  next();

  const parseVal = (): JsonLike | undefined => {
    const t = cur();
    if (t.kind === "string") {
      next();
      return t.value;
    }
    if (t.kind === "number") {
      next();
      const num = Number(t.value.replace(/_/g, ""));
      return Number.isFinite(num) ? num : undefined;
    }
    if (t.kind === "punct" && t.value === "-") {
      next();
      const nt = cur();
      if (nt.kind !== "number") return undefined;
      next();
      const num = -Number(nt.value.replace(/_/g, ""));
      return Number.isFinite(num) ? num : undefined;
    }
    if (t.kind === "ident" && t.value === "true") {
      next();
      return true;
    }
    if (t.kind === "ident" && t.value === "false") {
      next();
      return false;
    }
    if (t.kind === "ident" && t.value === "null") {
      next();
      return null;
    }
    if (t.kind === "punct" && t.value === "[") {
      next();
      const arr: JsonLike[] = [];
      while (!at("punct", "]") && !at("eof")) {
        const el = parseVal();
        if (el === undefined) return undefined;
        arr.push(el);
        if (at("punct", ",")) next();
        else break;
      }
      if (!at("punct", "]")) return undefined;
      next();
      return arr;
    }
    if (t.kind === "punct" && t.value === "{") {
      next();
      const obj: Record<string, JsonLike> = Object.create(null) as Record<string, JsonLike>;
      while (!at("punct", "}") && !at("eof")) {
        const kt = cur();
        if (kt.kind !== "ident" && kt.kind !== "string") return undefined;
        next();
        if (kt.value === "__proto__" || kt.value === "toJSON") return undefined;
        if (!at("punct", ":")) return undefined;
        next();
        const val = parseVal();
        if (val === undefined) return undefined;
        obj[kt.value] = val;
        if (at("punct", ",")) next();
        else break;
      }
      if (!at("punct", "}")) return undefined;
      next();
      return obj;
    }
    return undefined;
  };

  const val = parseVal();
  if (!at("punct", ")")) return null;
  next();
  if (at("punct", ";")) next();
  if (!at("eof")) return null;
  return val !== undefined && isRecord(val as object) ? (val as JsonMap) : null;
}

class WorktreeGuardContext {
  private cachedRoot: string | null | undefined;
  private retired: { readonly file: string; readonly current: string } | undefined;
  private cachedDiscovery:
    | {
        readonly primaries: ReadonlySet<string>;
        readonly readOnlyPaths: ReadonlySet<string>;
        readonly error: string | null;
      }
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
    // Stop at the first current or retired marker; never skip a retired workspace.
    let dir = resolveLenient(process.cwd());
    while (true) {
      if (isFileSafe(join(dir, "vasco.config.ts")) || findRetiredMarker(dir) !== undefined) {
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

  registryDiscovery(): {
    readonly primaries: ReadonlySet<string>;
    readonly readOnlyPaths: ReadonlySet<string>;
    readonly error: string | null;
  } {
    if (this.cachedDiscovery !== undefined) return this.cachedDiscovery;

    const central = this.vascoRoot();
    const primaries = new Set<string>(this.hostProtectedPrimaries());
    const readOnlyPaths = new Set<string>();
    if (central === null) {
      this.cachedDiscovery = { primaries, readOnlyPaths, error: null };
      return this.cachedDiscovery;
    }
    primaries.add(central);

    const wsFile = join(central, "vasco.config.ts");
    if (!existsSync(wsFile)) {
      this.cachedDiscovery = { primaries, readOnlyPaths, error: null };
      return this.cachedDiscovery;
    }

    let wsObj: JsonMap | null;
    try {
      wsObj = parseWorkspaceConfigInert(readFileSync(wsFile, "utf8"));
    } catch (err) {
      this.cachedDiscovery = {
        primaries,
        readOnlyPaths,
        error: `cannot read ${wsFile}: ${err instanceof Error ? err.message : String(err)}`,
      };
      return this.cachedDiscovery;
    }
    if (wsObj === null || !isRecord(wsObj["projects"])) {
      this.cachedDiscovery = {
        primaries,
        readOnlyPaths,
        error: `invalid vasco.config.ts at ${wsFile}`,
      };
      return this.cachedDiscovery;
    }

    // Optional untracked machine-local overlay `.vasco/local.json`.
    let overlay: JsonMap | null = null;
    const overlayFile = join(central, ".vasco", "local.json");
    if (entryExistsSafe(overlayFile)) {
      try {
        const parsed: object | string | number | boolean | null = JSON.parse(
          readFileSync(overlayFile, "utf8"),
        );
        if (!isRecord(parsed)) {
          this.cachedDiscovery = {
            primaries,
            readOnlyPaths,
            error: `invalid .vasco/local.json at ${overlayFile}`,
          };
          return this.cachedDiscovery;
        }
        overlay = parsed;
      } catch (err) {
        this.cachedDiscovery = {
          primaries,
          readOnlyPaths,
          error: `cannot parse ${overlayFile}: ${err instanceof Error ? err.message : String(err)}`,
        };
        return this.cachedDiscovery;
      }
    }

    const layoutObj = isRecord(wsObj["layout"]) ? wsObj["layout"] : null;
    const layoutRoot =
      layoutObj !== null && typeof layoutObj["root"] === "string" && layoutObj["root"] !== "."
        ? layoutObj["root"]
        : "";
    const overlayProjects =
      overlay !== null && isRecord(overlay["projects"]) ? overlay["projects"] : null;
    const projectsMap = wsObj["projects"];

    for (const [id, rawProj] of Object.entries(projectsMap)) {
      if (!isRecord(rawProj)) continue;
      const source = rawProj["source"];
      const explicitPath = typeof rawProj["path"] === "string" ? rawProj["path"] : undefined;
      const canonicalRel = explicitPath ?? (layoutRoot.length > 0 ? `${layoutRoot}/${id}` : id);
      const ov =
        overlayProjects !== null && isRecord(overlayProjects[id]) ? overlayProjects[id] : null;
      const localPath = ov !== null && typeof ov["path"] === "string" ? ov["path"] : undefined;
      const isReadOnly = ov !== null && ov["access"] === "read-only";

      if (source === "clone") {
        const candidates: string[] = [join(central, canonicalRel)];
        if (localPath !== undefined) {
          candidates.push(isAbsolute(localPath) ? localPath : resolve(central, localPath));
        }
        for (const candidate of candidates) {
          try {
            if (existsSync(candidate)) {
              const resolved = resolveLenient(candidate);
              primaries.add(resolved);
              if (isReadOnly) readOnlyPaths.add(resolved);
            }
          } catch {
            // ignore unresolvable candidate
          }
        }
      } else if (source === "inline" && isReadOnly) {
        try {
          readOnlyPaths.add(resolveLenient(join(central, canonicalRel)));
          // Also protect this inline project's read-only path inside linked workspace worktrees.
          for (const wt of this.linkedWorktreesFor(central)) {
            readOnlyPaths.add(resolveLenient(join(wt, canonicalRel)));
          }
        } catch {
          // ignore unresolvable inline path
        }
      }
    }

    this.cachedDiscovery = { primaries, readOnlyPaths, error: null };
    return this.cachedDiscovery;
  }

  registeredPrimaries(): ReadonlySet<string> {
    return this.registryDiscovery().primaries;
  }

  readOnlyTargets(): ReadonlySet<string> {
    return this.registryDiscovery().readOnlyPaths;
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

    const externalPrimaries = Array.from(this.registeredPrimaries()).filter((p) => p !== central);
    for (const owner of externalPrimaries) {
      if (isSameOrInside(owner, candidate)) {
        for (const root of this.linkedWorktreesFor(owner)) {
          if (isSameOrInside(root, candidate)) {
            if (isSameOrInside(join(root, ".git"), candidate)) return false;
            return true;
          }
        }
        return false;
      }
    }

    // Check if candidate resides in a linked worktree of a registered external primary.
    if (externalPrimaries.length > 0) {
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

  private matchProtectedTarget(
    target: string,
  ): { readonly path: string; readonly readOnly: boolean } | null {
    for (const ro of this.readOnlyTargets()) {
      if (isSameOrInside(ro, target)) return { path: ro, readOnly: true };
    }
    if (this.inLinkedWorktree(target)) return null;
    for (const root of this.registeredPrimaries()) {
      if (isSameOrInside(root, target)) return { path: root, readOnly: false };
    }
    return null;
  }

  protectedPath(
    value: string,
    cwd: string,
    literal = true,
  ): { readonly path: string; readonly readOnly: boolean } | null {
    const raw = literal ? value : value.trim().replace(/^["']+|["']+$/g, "");
    const candidate = isAbsolute(raw) ? raw : join(cwd, raw);
    const targets: string[] = [];

    try {
      const name = basename(candidate);
      if (name.length > 0 && candidate !== "/") {
        targets.push(join(resolveLenient(dirname(candidate)), name));
      }
    } catch {
      const root = this.vascoRoot();
      return root !== null ? { path: root, readOnly: false } : null;
    }

    try {
      targets.push(resolveLenient(candidate));
    } catch {
      const root = this.vascoRoot();
      return root !== null ? { path: root, readOnly: false } : null;
    }

    for (const target of targets) {
      const matched = this.matchProtectedTarget(target);
      if (matched !== null) return matched;
    }
    return null;
  }

  referencedProtectedPath(
    command: string,
    cwd: string,
  ): { readonly path: string; readonly readOnly: boolean } | null {
    const words = shellWords(command);
    if (words === null) {
      return this.protectedPath(command, cwd, false);
    }

    const allWatched = new Set<string>([...this.registeredPrimaries(), ...this.readOnlyTargets()]);
    for (const root of allWatched) {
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

/** Inspect a PreToolUse hook payload for stable-checkout or read-only mutation violations. */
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
  const cwdReadOnly = ctx.protectedPath(".", cwd);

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
      if (target.readOnly) {
        return `${tool} targets read-only Vasco project ${target.path} (marked access: "read-only" in .vasco/local.json). Mutations are prohibited on this host.`;
      }
      return `${tool} targets Vasco stable integration checkout ${target.path}. Create or resume an isolated task worktree from the freshly fetched default branch, then edit there.`;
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
          if (target.readOnly) {
            return `Patch targets read-only Vasco project ${target.path} (marked access: "read-only" in .vasco/local.json). Mutations are prohibited on this host.`;
          }
          return `Patch targets Vasco stable integration checkout ${target.path}. Create or resume an isolated task worktree from the freshly fetched default branch, then edit there.`;
        }
      }
      if (paths.length > 0) {
        if (stable !== null) {
          return `${stable} is a Vasco stable integration checkout. Set the tool working directory to the isolated task worktree before patching it.`;
        }
        return null;
      }
    }
    if (cwdReadOnly?.readOnly) {
      return `${cwdReadOnly.path} is a read-only Vasco project (marked access: "read-only" in .vasco/local.json). Mutations are prohibited on this host.`;
    }
    if (stable === null) return null;
    return `${stable} is a Vasco stable integration checkout. Resume or create an isolated task worktree from the freshly fetched default branch, then edit there.`;
  }

  if (typeof command !== "string") return null;
  if (cwdReadOnly?.readOnly) {
    return `Refusing a shell command that is not provably read-only in read-only Vasco project ${cwdReadOnly.path} (marked access: "read-only" in .vasco/local.json).`;
  }
  const refTarget = ctx.referencedProtectedPath(command, cwd);
  if (refTarget?.readOnly) {
    return `Refusing a shell command that is not provably read-only targeting read-only Vasco project ${refTarget.path} (marked access: "read-only" in .vasco/local.json).`;
  }
  const target = stable ?? refTarget?.path ?? null;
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
