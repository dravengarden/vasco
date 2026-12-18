import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import {
  buildWorkspaceContext,
  checkManagedGitignore,
  escapeGitignorePattern,
  syncManagedGitignore,
} from "../src/core/context.ts";
import { gitOut, runGit } from "../src/core/git.ts";
import { inspectGuards, installGuards, removeGuards } from "../src/core/guard.ts";
import {
  addProject,
  removeProject,
  resolveProjectCheckoutPath,
  setupProjects,
  updateOneProject,
} from "../src/core/projects.ts";
import { loadWorkspace, withWorkspaceLock } from "../src/core/root.ts";
import {
  createWorktree,
  listWorktrees,
  planGC,
  runGC,
  validateLegacyRoots,
  validatePruneIgnoredPaths,
  WorktreeUsageError,
  type WorktreeRepo,
} from "../src/core/worktree.ts";
import { runCli } from "../src/main.ts";

async function git(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const res = await runGit(args, {
    cwd,
    env: {
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...env,
    },
  });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.exitCode}): ${res.stderr}`);
  }
}

async function ageWorktree(
  wtPath: string,
  daysOld: number,
  extraFiles: readonly string[] = [],
): Promise<void> {
  const oldTime = new Date(Date.now() - daysOld * 24 * 3600 * 1000);
  const adminDir = await gitOut(wtPath, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  for (const p of [join(wtPath, "README.md"), ...extraFiles.map((f) => join(wtPath, f))]) {
    if (existsSync(p)) utimesSync(p, oldTime, oldTime);
  }
  const reflog = join(adminDir ?? "", "logs", "HEAD");
  if (adminDir && existsSync(reflog)) {
    const seconds = Math.floor(oldTime.getTime() / 1000);
    writeFileSync(
      reflog,
      readFileSync(reflog, "utf8").replace(/> \d+ (?=[+-]\d{4}(?:\t|$))/gm, `> ${seconds} `),
      "utf8",
    );
  }
  // Refresh the index stat cache before backdating admin files so `git status` does not rewrite index mtime.
  await runGit(["update-index", "-q", "--refresh"], { cwd: wtPath });
  for (const p of [
    wtPath,
    ...(adminDir
      ? [join(adminDir, "index"), join(adminDir, "HEAD"), join(adminDir, "logs", "HEAD")]
      : []),
  ]) {
    if (existsSync(p)) utimesSync(p, oldTime, oldTime);
  }
}

async function initOriginAndClone(
  base: string,
  name: string,
): Promise<{
  readonly bare: string;
  readonly clone: string;
}> {
  const bare = join(base, `${name}.git`);
  const clone = join(base, name);
  mkdirSync(bare, { recursive: true });
  await git(bare, ["init", "--bare", "--initial-branch=main"]);
  await git(base, ["clone", bare, clone]);
  writeFileSync(join(clone, "README.md"), `# ${name}\n`, "utf8");
  await git(clone, ["add", "README.md"]);
  await git(clone, ["commit", "-m", "initial"]);
  await git(clone, ["push", "-u", "origin", "main"]);
  await git(clone, ["remote", "set-head", "origin", "main"]);
  return { bare, clone };
}

function scaffoldTsWorkspace(root: string): void {
  mkdirSync(join(root, ".vasco", "dsl"), { recursive: true });
  writeFileSync(join(root, ".vasco", ".gitignore"), "local.json\nstate/\n", "utf8");
  writeFileSync(join(root, ".vasco", "dsl", "contracts.ts"), "export {};\n", "utf8");
  writeFileSync(
    join(root, "vasco.config.ts"),
    `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";

export default defineWorkspace({
  version: 1,
  name: "testws",
  runtimes: ["antigravity", "claude", "codex"],
  projects: {},
});
`,
    "utf8",
  );
}

const RETIRED_ENV_KEYS = [
  "VASCO_ROOT",
  "VASCO_WORKTREE_ROOT",
  "VASCO_SESSION_WORKTREE_ROOT",
  "LATTICE_ROOT",
  "LASSO_ROOT",
  "COLUMBUS_ROOT",
  "LATTICE_WORKTREE_ROOT",
  "LASSO_WORKTREE_ROOT",
  "COLUMBUS_WORKTREE_ROOT",
  "LATTICE_SESSION_WORKTREE_ROOT",
  "LASSO_SESSION_WORKTREE_ROOT",
] as const;

/** Run the source CLI in `cwd` with only the given workspace selector variables. */
function spawnCli(
  cwd: string,
  args: readonly string[],
  selectors: Readonly<Record<string, string>> = {},
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  const env: Record<string, string | undefined> = { ...process.env, BUN_OPTIONS: undefined };
  for (const key of RETIRED_ENV_KEYS) delete env[key];
  const result = Bun.spawnSync(["bun", resolve("src/main.ts"), ...args], {
    cwd,
    env: { ...env, ...selectors },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

interface RetiredDiagnostic {
  readonly code: string;
  readonly got?: string;
  readonly expected?: string;
}

function retiredDiagnostic(stdout: string): RetiredDiagnostic {
  const parsed = JSON.parse(stdout) as RetiredDiagnostic[];
  expect(parsed.length).toBe(1);
  const [first] = parsed;
  if (first === undefined) throw new Error("missing diagnostic");
  return first;
}

function summary(d: RetiredDiagnostic): readonly (string | undefined)[] {
  return [d.code, d.got, d.expected];
}

describe("TypeScript workspace registry and retired selectors", () => {
  test("add/rm in inline vasco.config.ts, concurrent adds, managed gitignore drift, and self-healing lock", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-ts-ws-"));
    try {
      scaffoldTsWorkspace(tmp);

      // Concurrent serialized adds succeed cleanly under .vasco/state/workspace.lock
      await Promise.all([
        addProject(tmp, {
          name: "alpha",
          source: "clone",
          repo: "git@github.com:example/alpha.git",
          defaultBranch: "main",
          description: "Alpha clone repository.",
        }),
        addProject(tmp, {
          name: "beta",
          source: "inline",
          description: "Beta in-repo directory.",
        }),
      ]);

      const loaded = loadWorkspace(tmp);
      expect(loaded.diagnostics).toEqual([]);
      expect(loaded.projectNames).toEqual(["alpha", "beta"]);
      expect(await checkManagedGitignore(loaded)).toEqual([]);
      expect(existsSync(join(tmp, ".vasco", "state", "workspace.lock"))).toBe(false);
      // Clone entry has no trailing slash so symlinks are ignored identically
      const gi = readFileSync(join(tmp, ".gitignore"), "utf8");
      expect(gi).toContain("/alpha\n");
      expect(gi).not.toContain("/alpha/");

      // Tampering .gitignore fails read-only drift check without mutating disk
      writeFileSync(join(tmp, ".gitignore"), "# stale\n", "utf8");
      const driftErrs = await checkManagedGitignore(loaded);
      expect(driftErrs.some((d) => d.code === "DRIFTED_MANAGED_GITIGNORE")).toBe(true);
      expect(readFileSync(join(tmp, ".gitignore"), "utf8")).toBe("# stale\n");

      // Reconciling restores exact parity
      const synced = syncManagedGitignore(tmp, loaded.workspace);
      expect(synced.ok).toBe(true);
      expect(synced.written).toBe(true);
      expect(await checkManagedGitignore(loadWorkspace(tmp))).toEqual([]);

      // Removing a registration updates vasco.config.ts and .gitignore and leaves checkout alone
      mkdirSync(join(tmp, "alpha"), { recursive: true });
      writeFileSync(join(tmp, "alpha/README.md"), "keep checkout\n");
      expect(await removeProject(tmp, "alpha")).toEqual({
        configUpdated: true,
        gitignoreUpdated: true,
      });
      expect(loadWorkspace(tmp).projectNames).toEqual(["beta"]);
      expect(await checkManagedGitignore(loadWorkspace(tmp))).toEqual([]);
      expect(readFileSync(join(tmp, "alpha/README.md"), "utf8")).toBe("keep checkout\n");

      // Stale bootId lock self-heals automatically
      mkdirSync(join(tmp, ".vasco", "state"), { recursive: true });
      writeFileSync(
        join(tmp, ".vasco", "state", "workspace.lock"),
        JSON.stringify({
          pid: process.pid,
          bootId: "00000000-0000-0000-0000-000000000000",
          created: "old",
        }) + "\n",
      );
      let ranAfterHeal = false;
      await withWorkspaceLock(tmp, () => {
        ranAfterHeal = true;
      });
      expect(ranAfterHeal).toBe(true);

      // Active same-boot lock held by current PID blocks next writer
      writeFileSync(
        join(tmp, ".vasco", "state", "workspace.lock"),
        JSON.stringify({ pid: process.pid, bootId: null, created: "held" }) + "\n",
      );
      await expect(withWorkspaceLock(tmp, () => {})).rejects.toThrow("workspace.lock");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("rejects retired helper import paths", () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-retired-dsl-"));
    try {
      scaffoldTsWorkspace(tmp);
      for (const legacy of ["schema/vasco-dsl", "schema/lattice-dsl", "schema/lasso-dsl"]) {
        writeFileSync(
          join(tmp, "vasco.config.ts"),
          `import { defineWorkspace } from "./${legacy}/contracts.ts";
export default defineWorkspace({ version: 1, name: "retired", runtimes: ["codex"], projects: {} });
`,
          "utf8",
        );
        expect(loadWorkspace(tmp).diagnostics.length).toBeGreaterThan(0);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("retired marker files fail closed without being read and stop the upward search", () => {
    const retired = [
      ["lattice.config.ts", "vasco.config.ts"],
      ["lasso.config.ts", "vasco.config.ts"],
      ["lasso.toml", "vasco.config.ts"],
      ["project-defs", "vasco.config.ts"],
    ] as const;
    for (const [file, current] of retired) {
      const tmp = mkdtempSync(join(tmpdir(), "vasco-retired-marker-"));
      try {
        // An outer current workspace must never be reached past a retired one.
        scaffoldTsWorkspace(tmp);
        const inner = join(tmp, "inner");
        const nested = join(inner, "deep", "dir");
        mkdirSync(nested, { recursive: true });
        if (file === "project-defs") {
          mkdirSync(join(inner, file), { recursive: true });
        } else {
          // Unreadable content proves detection checks existence only.
          writeFileSync(join(inner, file), "not = [valid\n", { mode: 0o000 });
        }

        const fromCwd = spawnCli(nested, ["validate", "--format=json"]);
        expect(fromCwd.code).toBe(1);
        expect(summary(retiredDiagnostic(fromCwd.stdout))).toEqual([
          "RETIRED_SELECTOR",
          file,
          current,
        ]);

        const explicit = spawnCli(tmp, ["--root", inner, "doctor", "--format=json"]);
        expect(explicit.code).toBe(1);
        expect(retiredDiagnostic(explicit.stdout).code).toBe("RETIRED_SELECTOR");

        const viaEnv = spawnCli(tmp, ["project", "list"], { VASCO_ROOT: inner });
        expect(viaEnv.code).toBe(1);
        expect(viaEnv.stderr).toContain("RETIRED_SELECTOR");
        expect(viaEnv.stderr).toContain(file);

        // A retired marker next to the current form still fails closed.
        scaffoldTsWorkspace(inner);
        const mixed = spawnCli(inner, ["validate", "--format=json"]);
        expect(mixed.code).toBe(1);
        expect(retiredDiagnostic(mixed.stdout).got).toBe(file);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  test("retired root environment variables fail only when the current form is unset", () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-retired-root-env-"));
    try {
      scaffoldTsWorkspace(tmp);
      const elsewhere = join(tmp, "elsewhere");
      mkdirSync(elsewhere);
      for (const name of ["LATTICE_ROOT", "LASSO_ROOT", "COLUMBUS_ROOT"]) {
        const failed = spawnCli(elsewhere, ["validate", "--format=json"], { [name]: tmp });
        expect(failed.code).toBe(1);
        expect(summary(retiredDiagnostic(failed.stdout))).toEqual([
          "RETIRED_SELECTOR",
          name,
          "VASCO_ROOT",
        ]);
        // The current form wins and the retired variable is ignored.
        expect(
          spawnCli(elsewhere, ["validate"], { [name]: "/nonexistent", VASCO_ROOT: tmp }).code,
        ).toBe(0);
        expect(
          spawnCli(elsewhere, ["--root", tmp, "validate"], { [name]: "/nonexistent" }).code,
        ).toBe(0);
        // Blank retired variables count as unset.
        expect(spawnCli(tmp, ["validate"], { [name]: "  " }).code).toBe(0);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("retired worktree and session root variables fail only when the current form is unset", () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-retired-wt-env-"));
    try {
      scaffoldTsWorkspace(tmp);
      const cases = [
        ["LATTICE_WORKTREE_ROOT", "VASCO_WORKTREE_ROOT"],
        ["LASSO_WORKTREE_ROOT", "VASCO_WORKTREE_ROOT"],
        ["COLUMBUS_WORKTREE_ROOT", "VASCO_WORKTREE_ROOT"],
        ["LATTICE_SESSION_WORKTREE_ROOT", "VASCO_SESSION_WORKTREE_ROOT"],
        ["LASSO_SESSION_WORKTREE_ROOT", "VASCO_SESSION_WORKTREE_ROOT"],
      ] as const;
      for (const [retired, current] of cases) {
        const failed = spawnCli(tmp, ["doctor", "--format=json"], { [retired]: join(tmp, "old") });
        expect(failed.code).toBe(1);
        expect(summary(retiredDiagnostic(failed.stdout))).toEqual([
          "RETIRED_SELECTOR",
          retired,
          current,
        ]);
        const listed = spawnCli(tmp, ["worktree", "list", "--format=json"], {
          [retired]: join(tmp, "old"),
        });
        expect(listed.code).toBe(1);
        expect(retiredDiagnostic(listed.stdout).code).toBe("RETIRED_SELECTOR");

        const ok = spawnCli(tmp, ["doctor", "--format=json"], {
          [retired]: join(tmp, "old"),
          [current]: join(tmp, "new"),
        });
        expect(ok.code).toBe(0);
        const report = JSON.parse(ok.stdout) as {
          env: Record<string, string>;
          worktree_root: string;
          session_roots: string[];
        };
        expect(Object.keys(report.env).toSorted()).toEqual([
          "VASCO_ROOT",
          "VASCO_SESSION_WORKTREE_ROOT",
          "VASCO_WORKTREE_ROOT",
        ]);
        expect(Object.hasOwn(report, "api_version")).toBe(false);
        expect("workspace_format" in report).toBe(false);
        if (current === "VASCO_WORKTREE_ROOT") {
          expect(report.worktree_root).toBe(join(tmp, "new"));
        } else {
          expect(report.session_roots).toEqual([join(tmp, "new")]);
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("resolves external stable checkout from linked workspace worktree", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-linked-"));
    try {
      const ws = await initOriginAndClone(tmp, "ws");
      scaffoldTsWorkspace(ws.clone);
      await addProject(ws.clone, {
        name: "ext",
        source: "clone",
        repo: "git@github.com:example/ext.git",
        defaultBranch: "main",
        description: "External clone project.",
      });
      await initOriginAndClone(ws.clone, "ext");
      await git(ws.clone, ["add", "vasco.config.ts", ".vasco", ".gitignore"]);
      await git(ws.clone, ["commit", "-m", "register ext"]);

      const linked = join(tmp, "ws-linked");
      await git(ws.clone, ["worktree", "add", "-b", "task/linked", linked, "HEAD"]);
      const loadedFromLinked = loadWorkspace(linked);
      const resolved = await resolveProjectCheckoutPath(loadedFromLinked, "ext");
      expect(resolved).toBe(join(ws.clone, "ext"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Git guards (real Git under minimal PATH)", () => {
  test("refuses non-fast-forward default branch updates with or without an old value", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-guard-ref-"));
    try {
      const { clone } = await initOriginAndClone(tmp, "repo");
      expect((await installGuards(clone, "main")).state).toBe("installed");
      const ref = "refs/heads/main";
      const out = async (args: string[]): Promise<string> => {
        const res = await runGit(args, { cwd: clone });
        expect(res.exitCode).toBe(0);
        return res.stdout.trim();
      };
      const identity = ["-c", "user.name=Test", "-c", "user.email=t@e.com"];
      const commit = (...parents: string[]): Promise<string> =>
        out([...identity, "commit-tree", "HEAD^{tree}", ...parents, "-m", "guard"]);
      const tip = (): Promise<string> => out(["rev-parse", ref]);
      const base = await tip();
      const unrelated = await commit();
      const next = await commit("-p", base);

      for (const args of [
        ["update-ref", ref, unrelated, base],
        ["update-ref", ref, unrelated],
        ["update-ref", "HEAD", unrelated],
        ["update-ref", "-d", ref],
      ]) {
        const res = await runGit(args, { cwd: clone });
        expect(res.exitCode).not.toBe(0);
        expect(res.stderr).toContain("vasco git-guard: refusing");
        expect(await tip()).toBe(base);
      }

      // Fast-forward and no-op updates pass without an old value.
      await git(clone, ["update-ref", ref, next]);
      await git(clone, ["update-ref", ref, next]);
      expect(await tip()).toBe(next);
      // Packing and creating an absent protected ref still work.
      await git(clone, ["pack-refs", "--all"]);
      const override = { cwd: clone, env: { ...process.env, VASCO_ALLOW_NON_FF: "1" } };
      expect((await runGit(["update-ref", "-d", ref], override)).exitCode).toBe(0);
      await git(clone, ["update-ref", ref, base]);
      expect(await tip()).toBe(base);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("blocks primary commit, stash, and non-FF push while allowing linked worktree commits and preserving foreign hooks", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-guard-"));
    try {
      const { clone } = await initOriginAndClone(tmp, "repo");
      const st = await installGuards(clone, "main");
      expect(st.state).toBe("installed");
      expect((await inspectGuards(clone, "main")).state).toBe("installed");

      const gitBinDir = Bun.spawnSync(["sh", "-c", "dirname $(command -v git)"])
        .stdout.toString()
        .trim();
      const minimalPath = `${gitBinDir}:/usr/bin:/bin`;
      // Primary commit refused
      writeFileSync(join(clone, "a.txt"), "one\n", "utf8");
      await git(clone, ["add", "a.txt"]);
      const commitRes = await runGit(["commit", "-m", "blocked"], {
        cwd: clone,
        env: {
          PATH: minimalPath,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "t@e.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "t@e.com",
        },
      });
      expect(commitRes.exitCode).not.toBe(0);
      expect(commitRes.stderr).toContain("refusing direct commit");

      // Stash refused
      const stashRes = await runGit(["stash", "push", "-m", "nope"], {
        cwd: clone,
        env: { PATH: minimalPath },
      });
      expect(stashRes.exitCode).not.toBe(0);
      expect(stashRes.stderr).toContain("refusing git stash");

      // Linked worktree commit allowed
      const wt = join(tmp, "wt-task");
      await git(clone, ["worktree", "add", "-b", "codex/ok", wt, "HEAD"]);
      writeFileSync(join(wt, "ok.txt"), "allowed\n", "utf8");
      await git(wt, ["add", "ok.txt"]);
      const wtCommit = await runGit(["commit", "-m", "allowed in linked wt"], {
        cwd: wt,
        env: {
          PATH: minimalPath,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "t@e.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "t@e.com",
        },
      });
      expect(wtCommit.exitCode).toBe(0);

      // Foreign hook preserved on remove + reinstall
      const foreignHook = join(clone, ".git", "hooks", "pre-commit");
      writeFileSync(foreignHook, "#!/bin/sh\n# operator custom hook\nexit 0\n", { mode: 0o755 });
      const partial = await installGuards(clone, "main");
      expect(partial.state).toBe("partial");
      expect(partial.hooks["pre-commit"]).toBe("skipped-custom");

      const rmRes = await removeGuards(clone);
      expect(rmRes.hooks["pre-commit"]).toBe("skipped-custom");
      expect(existsSync(foreignHook)).toBe(true);

      // An older hook carrying the current marker is upgraded in place.
      writeFileSync(foreignHook, "#!/bin/sh\n# vasco-managed-git-guard v0\nexit 0\n", {
        mode: 0o755,
      });
      expect((await inspectGuards(clone, "main")).hooks["pre-commit"]).toBe("outdated");
      expect((await installGuards(clone, "main")).state).toBe("installed");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("hooks with retired managed markers are preserved as custom hooks", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-guard-retired-"));
    try {
      const { clone } = await initOriginAndClone(tmp, "repo");
      const hook = join(clone, ".git", "hooks", "pre-commit");
      for (const legacy of ["lattice", "lasso"]) {
        const content = `#!/bin/sh\n# ${legacy}-managed-git-guard v1\nexit 0\n`;
        writeFileSync(hook, content, { mode: 0o755 });
        expect((await inspectGuards(clone, "main")).hooks["pre-commit"]).not.toBe("outdated");
        const installed = await installGuards(clone, "main");
        expect(installed.hooks["pre-commit"]).toBe("skipped-custom");
        expect((await removeGuards(clone)).hooks["pre-commit"]).toBe("skipped-custom");
        expect(readFileSync(hook, "utf8")).toBe(content);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Safe project update (--no-fetch & --no-overwrite-ignore)", () => {
  test("fast-forwards clean branch and refuses overwriting local ignored file when upstream tracks it", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-update-"));
    try {
      const wsRoot = join(tmp, "ws");
      scaffoldTsWorkspace(wsRoot);
      const { bare, clone } = await initOriginAndClone(tmp, "upstream");
      const stable = join(wsRoot, "demo");
      await git(wsRoot, ["clone", bare, stable]);
      await addProject(wsRoot, {
        name: "demo",
        source: "clone",
        repo: bare,
        defaultBranch: "main",
        description: "Demo clone repository.",
      });

      // Push a new commit to upstream
      writeFileSync(join(clone, "new.txt"), "hello\n", "utf8");
      await git(clone, ["add", "new.txt"]);
      await git(clone, ["commit", "-m", "upstream advance"]);
      await git(clone, ["push", "origin", "main"]);

      const loaded = loadWorkspace(wsRoot, { allowLocalRepoPaths: true });
      // Cached --check --no-fetch reports up-to-date without touching remote
      const cached = await updateOneProject(loaded, "demo", {
        fetch: false,
        pullFFOnly: true,
        checkOnly: true,
      });
      expect(cached.state).toBe("up-to-date");
      expect(cached.fetch_attempted).toBe(false);

      // Real fetch + fast-forward succeeds
      const ff = await updateOneProject(loaded, "demo", {
        fetch: true,
        pullFFOnly: true,
        checkOnly: false,
      });
      expect(ff.pulled_fast_forward).toBe(true);
      expect(existsSync(join(stable, "new.txt"))).toBe(true);

      // Protect ignored local file if upstream starts tracking it
      writeFileSync(join(stable, ".git", "info", "exclude"), "local.secret\n", "utf8");
      writeFileSync(join(stable, "local.secret"), "KEEP_MY_LOCAL_BYTES\n", "utf8");
      writeFileSync(join(clone, "local.secret"), "UPSTREAM_OVERWRITE\n", "utf8");
      await git(clone, ["add", "local.secret"]);
      await git(clone, ["commit", "-m", "track local.secret"]);
      await git(clone, ["push", "origin", "main"]);

      const blocked = await updateOneProject(loaded, "demo", {
        fetch: true,
        pullFFOnly: true,
        checkOnly: false,
      });
      expect(blocked.pulled_fast_forward).toBe(false);
      expect(readFileSync(join(stable, "local.secret"), "utf8")).toBe("KEEP_MY_LOCAL_BYTES\n");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Worktree GC safety invariants", () => {
  test("validates prune-ignored-path and handles ancestor, squash, conflict-free unmerged, index-hint, gitlink, and private refs", async () => {
    expect(() => validatePruneIgnoredPaths(["dist", "apps/web/dist"])).not.toThrow();
    expect(() => validatePruneIgnoredPaths(["../escape"])).toThrow();
    expect(() => validatePruneIgnoredPaths(["node_modules/foo"])).toThrow();

    const tmp = mkdtempSync(join(tmpdir(), "vasco-gc-"));
    try {
      const { clone } = await initOriginAndClone(tmp, "proj");
      const wtRoot = join(tmp, "worktrees");
      const repo: WorktreeRepo = {
        project: "proj",
        repo: clone,
        stable: clone,
        defaultBranch: "main",
      };

      // 1. Ancestor-merged clean task -> remove
      const mergedWt = await createWorktree(repo, wtRoot, "merged-task", {
        from: "origin/main",
        fetch: false,
      });

      // 2. Conflict-free unique commit (NOT merged) -> MUST skip as unmerged!
      const uniqueWt = await createWorktree(repo, wtRoot, "unique-task", {
        from: "origin/main",
        fetch: false,
      });
      writeFileSync(join(uniqueWt.path, "unique.txt"), "unmerged\n", "utf8");
      await git(uniqueWt.path, ["add", "unique.txt"]);
      await git(uniqueWt.path, ["commit", "-m", "unique unmerged file"]);

      // 3. assume-unchanged index hint -> MUST skip!
      const hintWt = await createWorktree(repo, wtRoot, "hint-task", {
        from: "origin/main",
        fetch: false,
      });
      writeFileSync(join(hintWt.path, "README.md"), "hidden edit\n", "utf8");
      await git(hintWt.path, ["update-index", "--assume-unchanged", "README.md"]);

      // 4. Worktree-private ref -> MUST skip!
      const privWt = await createWorktree(repo, wtRoot, "priv-ref-task", {
        from: "origin/main",
        fetch: false,
      });
      await git(privWt.path, ["update-ref", "refs/worktree/keep-me", "HEAD"]);

      // 5. Missing/prunable worktree registration -> MUST survive GC (no repo-wide prune!)
      const missingWt = await createWorktree(repo, wtRoot, "missing-task", {
        from: "origin/main",
        fetch: false,
      });
      rmSync(missingWt.path, { recursive: true, force: true });

      // Backdate merged-task so minAge is satisfied
      const oldTime = new Date(Date.now() - 20 * 24 * 3600 * 1000);
      utimesSync(mergedWt.path, oldTime, oldTime);

      const gcOpts = {
        minAgeMs: 0,
        deleteBranch: false,
        pruneRegenerable: true,
        pruneIgnored: [],
        pruneIgnoredMinAgeMs: 0,
      };

      const plan = await planGC(wtRoot, [repo], gcOpts);
      const byName = new Map(plan.map((a) => [a.entry.name, a]));
      expect(byName.get("merged-task")?.action).toBe("remove");
      expect(byName.get("unique-task")?.action).toBe("skip");
      expect(byName.get("unique-task")?.reason).toBe("unmerged");
      expect(byName.get("hint-task")?.action).toBe("skip");
      expect(byName.get("hint-task")?.reason).toContain("index hints");
      expect(byName.get("priv-ref-task")?.action).toBe("skip");
      expect(byName.get("priv-ref-task")?.reason).toContain("worktree ref");
      expect(byName.get("missing-task")?.action).toBe("skip");
      expect(byName.get("missing-task")?.reason).toBe("missing path");

      const res = await runGC(plan, gcOpts);
      expect(res.removed.length).toBe(1);
      expect(res.removed[0]?.entry.name).toBe("merged-task");
      expect(existsSync(mergedWt.path)).toBe(false);

      // Unrelated missing registration survived (no repo-wide git worktree prune)
      const wtList = await runGit(["worktree", "list", "--porcelain"], { cwd: clone });
      expect(wtList.stdout).toContain("missing-task");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("gc idle age ignores reflog rewrites by git gc but honours recent reflog entries", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-gc-reflog-"));
    try {
      const { clone } = await initOriginAndClone(tmp, "webapp");
      const wtRoot = join(tmp, "worktrees");
      const repo: WorktreeRepo = {
        project: "webapp",
        repo: clone,
        stable: clone,
        defaultBranch: "main",
      };
      const idle = join(wtRoot, "webapp", "idle");
      const active = join(wtRoot, "webapp", "active");
      const unreadable = join(wtRoot, "webapp", "unreadable");
      const reflogs: Record<string, string> = {};
      for (const path of [idle, active, unreadable]) {
        await git(clone, ["worktree", "add", "-b", `task/${basename(path)}`, path, "origin/main"]);
        await ageWorktree(path, 10);
        const adminDir = await gitOut(path, ["rev-parse", "--path-format=absolute", "--git-dir"]);
        reflogs[path] = join(adminDir ?? "", "logs", "HEAD");
      }
      const before = statSync(reflogs[idle] ?? "").mtimeMs;
      await git(clone, ["gc", "--quiet"]);
      expect(statSync(reflogs[idle] ?? "").mtimeMs).toBeGreaterThan(before);

      // A recent entry counts even when every mtime is old; unparsable content uses the mtime.
      const old = new Date(Date.now() - 10 * 24 * 3600 * 1000);
      const head = await gitOut(active, ["rev-parse", "HEAD"]);
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(
        reflogs[active] ?? "",
        `${readFileSync(reflogs[active] ?? "", "utf8")}${head} ${head} T <t@e.com> ${now} +0000\treset\n`,
        "utf8",
      );
      utimesSync(reflogs[active] ?? "", old, old);
      writeFileSync(reflogs[unreadable] ?? "", "garbage\n", "utf8");

      const actions = await planGC(wtRoot, [repo], {
        minAgeMs: 168 * 3600 * 1000,
        deleteBranch: false,
        pruneRegenerable: false,
        pruneIgnored: [],
        pruneIgnoredMinAgeMs: 336 * 3600 * 1000,
      });
      const reasonFor = (path: string) => actions.find((a) => a.entry.path === path)?.reason;
      expect(reasonFor(idle)).toBe("merged and clean");
      expect(reasonFor(active)).toBe("too young");
      expect(reasonFor(unreadable)).toBe("too young");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("gc keeps trees with unique ignored files, recent declared content, unreadable reflogs or an incomplete inventory", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-gc-keep-"));
    const mutableEnv = process.env as Record<string, string | undefined>;
    const prevSessionRoot = mutableEnv.VASCO_SESSION_WORKTREE_ROOT;
    try {
      const { clone } = await initOriginAndClone(tmp, "webapp");
      writeFileSync(join(clone, ".git", "info", "exclude"), "target\ndist\n", "utf8");
      const wtRoot = join(tmp, "worktrees");
      const repo: WorktreeRepo = {
        project: "webapp",
        repo: clone,
        stable: clone,
        defaultBranch: "main",
      };
      const add = async (path: string): Promise<string> => {
        await git(clone, ["worktree", "add", "-b", `task/${basename(path)}`, path, "origin/main"]);
        return path;
      };
      const taskPath = (name: string) => join(wtRoot, "webapp", name);

      const cacheDir = await add(taskPath("cache-dir"));
      mkdirSync(join(cacheDir, "target"));
      writeFileSync(join(cacheDir, "target", "out"), "x", "utf8");
      const cacheNamedFile = await add(taskPath("cache-named-file"));
      writeFileSync(join(cacheNamedFile, "target"), "unique", "utf8");
      const recentDeclared = await add(taskPath("recent-declared"));
      const oldDeclared = await add(taskPath("old-declared"));
      for (const path of [recentDeclared, oldDeclared]) {
        mkdirSync(join(path, "dist", "sub"), { recursive: true });
        writeFileSync(join(path, "dist", "sub", "out"), "x", "utf8");
      }
      const unreadable = await add(taskPath("unreadable-reflog"));
      for (const path of [cacheDir, cacheNamedFile, recentDeclared, unreadable]) {
        await ageWorktree(path, 20);
      }
      await ageWorktree(oldDeclared, 20, [join("dist", "sub", "out")]);
      const adminDir = await gitOut(unreadable, [
        "rev-parse",
        "--path-format=absolute",
        "--git-dir",
      ]);
      const reflog = join(adminDir ?? "", "logs", "HEAD");
      rmSync(reflog);
      mkdirSync(reflog); // EISDIR stands in for an unreadable file, also when running as root.

      const sessions = join(wtRoot, "sessions");
      const dotted = await add(join(sessions, "..archive", "dotted"));
      await ageWorktree(dotted, 20);
      mutableEnv.VASCO_SESSION_WORKTREE_ROOT = sessions;

      const opts = {
        minAgeMs: 168 * 3600 * 1000,
        deleteBranch: false,
        pruneRegenerable: true,
        pruneIgnored: ["dist"],
        pruneIgnoredMinAgeMs: 336 * 3600 * 1000,
        legacyRoots: [wtRoot],
      };
      const actions = await planGC(wtRoot, [repo], opts);
      const reasonFor = (path: string) => actions.find((a) => a.entry.path === path)?.reason;
      expect(reasonFor(cacheDir)).toBe("merged and clean");
      expect(reasonFor(oldDeclared)).toBe("merged and clean");
      expect(reasonFor(cacheNamedFile)).toBe("ignored content");
      expect(reasonFor(recentDeclared)).toBe("declared ignored too young");
      expect(reasonFor(unreadable)).toBe("too young");
      expect(reasonFor(dotted)).toBe("kind: session");

      const notARepo = join(tmp, "broken");
      mkdirSync(notARepo);
      const broken = { project: "broken", repo: notARepo, stable: "", defaultBranch: "main" };
      const partial = await planGC(wtRoot, [repo, broken], opts);
      expect(partial.filter((a) => a.action === "remove")).toEqual([]);
      expect(partial.find((a) => a.entry.path === cacheDir)?.reason).toBe(
        "incomplete worktree inventory",
      );
    } finally {
      if (prevSessionRoot === undefined) delete mutableEnv.VASCO_SESSION_WORKTREE_ROOT;
      else mutableEnv.VASCO_SESSION_WORKTREE_ROOT = prevSessionRoot;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("legacy-root opts in nested legacy trees under identical GC safety checks while keeping classification unchanged", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-gc-legacy-"));
    const mutableEnv = process.env as Record<string, string | undefined>;
    const prevSessionRoot = mutableEnv.VASCO_SESSION_WORKTREE_ROOT;
    try {
      const { clone } = await initOriginAndClone(tmp, "webapp");
      const wtRoot = join(tmp, "worktrees");
      mkdirSync(wtRoot, { recursive: true });

      const repo: WorktreeRepo = {
        project: "webapp",
        repo: clone,
        stable: clone,
        defaultBranch: "main",
      };

      // Renamed-project legacy path (<wtRoot>/old-webapp/<name>) -> merged and idle
      const renamedMerged = join(wtRoot, "old-webapp", "renamed-merged");
      await git(clone, [
        "worktree",
        "add",
        "-b",
        "legacy/renamed-merged",
        renamedMerged,
        "origin/main",
      ]);
      await ageWorktree(renamedMerged, 10);

      // Direct-in-root legacy path (<wtRoot>/<name>) -> merged and idle
      const directMerged = join(wtRoot, "direct-merged");
      await git(clone, [
        "worktree",
        "add",
        "-b",
        "legacy/direct-merged",
        directMerged,
        "origin/main",
      ]);
      await ageWorktree(directMerged, 10);

      // Arbitrary-depth legacy path (<wtRoot>/a/b/<name>) -> merged and idle
      const deepMerged = join(wtRoot, "a", "b", "deep-merged");
      await git(clone, ["worktree", "add", "-b", "legacy/deep-merged", deepMerged, "origin/main"]);
      await ageWorktree(deepMerged, 10);

      // Missing legacy path inside declared root -> skipped as missing path (same as task)
      const missingLegacy = join(wtRoot, "old-webapp", "missing-legacy");
      await git(clone, ["worktree", "add", "-b", "legacy/missing", missingLegacy, "origin/main"]);
      rmSync(missingLegacy, { recursive: true, force: true });

      // Dirty legacy tree -> skip
      const dirtyLegacy = join(wtRoot, "old-webapp", "dirty-legacy");
      await git(clone, ["worktree", "add", "-b", "legacy/dirty", dirtyLegacy, "origin/main"]);
      writeFileSync(join(dirtyLegacy, "README.md"), "modified\n", "utf8");
      await ageWorktree(dirtyLegacy, 10);

      // Unmerged legacy tree -> skip
      const unmergedLegacy = join(wtRoot, "old-webapp", "unmerged-legacy");
      await git(clone, ["worktree", "add", "-b", "legacy/unmerged", unmergedLegacy, "origin/main"]);
      writeFileSync(join(unmergedLegacy, "feature.txt"), "unmerged\n", "utf8");
      await git(unmergedLegacy, ["add", "feature.txt"]);
      await git(unmergedLegacy, ["commit", "-m", "unmerged work"]);
      await ageWorktree(unmergedLegacy, 10, ["feature.txt"]);

      // Too young legacy tree (not aged) -> skip
      const youngLegacy = join(wtRoot, "old-webapp", "young-legacy");
      await git(clone, ["worktree", "add", "-b", "legacy/young", youngLegacy, "origin/main"]);

      // Locked legacy tree -> skip
      const lockedLegacy = join(wtRoot, "old-webapp", "locked-legacy");
      await git(clone, ["worktree", "add", "-b", "legacy/locked", lockedLegacy, "origin/main"]);
      await git(clone, ["worktree", "lock", lockedLegacy]);
      await ageWorktree(lockedLegacy, 10);

      // Ignored-content legacy tree -> skip
      const ignoredLegacy = join(wtRoot, "old-webapp", "ignored-legacy");
      await git(clone, ["worktree", "add", "-b", "legacy/ignored", ignoredLegacy, "origin/main"]);
      writeFileSync(join(ignoredLegacy, ".gitignore"), "secret.env\n", "utf8");
      await git(ignoredLegacy, ["add", ".gitignore"]);
      await git(ignoredLegacy, ["commit", "-m", "add gitignore"]);
      await git(ignoredLegacy, ["push", "origin", "HEAD:main"]);
      await git(clone, ["fetch", "origin"]);
      writeFileSync(join(ignoredLegacy, "secret.env"), "TOKEN=1\n", "utf8");
      await ageWorktree(ignoredLegacy, 10, [".gitignore", "secret.env"]);

      // Stable and session trees inside a declared root -> always skipped by kind
      const containerRoot = join(tmp, "container");
      const containedStable = join(containerRoot, "stable-proj");
      const containedSessionRoot = join(containerRoot, "sessions");
      const containedSession = join(containedSessionRoot, "sess-1");
      const { clone: otherClone } = await initOriginAndClone(containerRoot, "other");
      renameSync(otherClone, containedStable);
      mkdirSync(containedSessionRoot, { recursive: true });
      await git(containedStable, [
        "worktree",
        "add",
        "-b",
        "session/s1",
        containedSession,
        "origin/main",
      ]);
      await ageWorktree(containedSession, 10);
      mutableEnv.VASCO_SESSION_WORKTREE_ROOT = containedSessionRoot;

      const otherRepo: WorktreeRepo = {
        project: "other",
        repo: containedStable,
        stable: containedStable,
        defaultBranch: "main",
      };

      // Classification remains "legacy" in worktree list
      const listed = await listWorktrees(wtRoot, [repo, otherRepo]);
      expect(listed.find((e) => e.path === renamedMerged)?.kind).toBe("legacy");
      expect(listed.find((e) => e.path === directMerged)?.kind).toBe("legacy");
      expect(listed.find((e) => e.path === containedStable)?.kind).toBe("stable");
      expect(listed.find((e) => e.path === containedSession)?.kind).toBe("session");

      const minAgeMs = 7 * 24 * 3600 * 1000;
      // Without --legacy-root: same renamed-project tree is skipped as kind: legacy
      const withoutFlag = await planGC(wtRoot, [repo, otherRepo], {
        minAgeMs,
        deleteBranch: false,
        pruneRegenerable: false,
        pruneIgnored: [],
        pruneIgnoredMinAgeMs: 0,
      });
      const withoutByPath = new Map(withoutFlag.map((a) => [a.entry.path, a]));
      expect(withoutByPath.get(renamedMerged)?.action).toBe("skip");
      expect(withoutByPath.get(renamedMerged)?.reason).toBe("kind: legacy");
      expect(withoutByPath.get(directMerged)?.action).toBe("skip");
      expect(withoutByPath.get(directMerged)?.reason).toBe("kind: legacy");

      // With --legacy-root: only merged, clean, unlocked, idle legacy trees are planned
      const opts = {
        minAgeMs,
        deleteBranch: false,
        pruneRegenerable: false,
        pruneIgnored: [],
        pruneIgnoredMinAgeMs: 0,
        legacyRoots: [wtRoot, containerRoot],
      };
      const withFlag = await planGC(wtRoot, [repo, otherRepo], opts);
      const byPath = new Map(withFlag.map((a) => [a.entry.path, a]));
      expect(byPath.get(renamedMerged)?.action).toBe("remove");
      expect(byPath.get(renamedMerged)?.entry.kind).toBe("legacy");
      expect(byPath.get(directMerged)?.action).toBe("remove");
      expect(byPath.get(deepMerged)?.action).toBe("remove");
      expect(byPath.get(missingLegacy)?.action).toBe("skip");
      expect(byPath.get(missingLegacy)?.reason).toBe("missing path");
      expect(byPath.get(dirtyLegacy)?.action).toBe("skip");
      expect(byPath.get(dirtyLegacy)?.reason).toBe("dirty");
      expect(byPath.get(unmergedLegacy)?.action).toBe("skip");
      expect(byPath.get(unmergedLegacy)?.reason).toBe("unmerged");
      expect(byPath.get(youngLegacy)?.action).toBe("skip");
      expect(byPath.get(youngLegacy)?.reason).toBe("too young");
      expect(byPath.get(lockedLegacy)?.action).toBe("skip");
      expect(byPath.get(lockedLegacy)?.reason).toBe("locked");
      expect(byPath.get(ignoredLegacy)?.action).toBe("skip");
      expect(byPath.get(ignoredLegacy)?.reason).toBe("ignored content");
      expect(byPath.get(containedStable)?.action).toBe("skip");
      expect(byPath.get(containedStable)?.reason).toBe("kind: stable");
      expect(byPath.get(containedSession)?.action).toBe("skip");
      expect(byPath.get(containedSession)?.reason).toBe("kind: session");

      const res = await runGC(withFlag, opts);
      expect(res.removed.map((a) => a.entry.path).toSorted()).toEqual(
        [deepMerged, directMerged, renamedMerged].toSorted(),
      );
      expect(existsSync(renamedMerged)).toBe(false);
      expect(existsSync(directMerged)).toBe(false);
      expect(existsSync(deepMerged)).toBe(false);
      expect(existsSync(dirtyLegacy)).toBe(true);
      expect(existsSync(unmergedLegacy)).toBe(true);
      expect(existsSync(youngLegacy)).toBe(true);
      expect(existsSync(lockedLegacy)).toBe(true);
      expect(existsSync(ignoredLegacy)).toBe(true);
      expect(existsSync(containedStable)).toBe(true);
      expect(existsSync(containedSession)).toBe(true);
    } finally {
      if (prevSessionRoot === undefined) delete mutableEnv.VASCO_SESSION_WORKTREE_ROOT;
      else mutableEnv.VASCO_SESSION_WORKTREE_ROOT = prevSessionRoot;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("legacy-root skips nested registered worktrees, symlink escapes, and symlink TOCTOU while accepting symlinked roots", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-gc-symlinks-"));
    try {
      const { clone: cloneA } = await initOriginAndClone(tmp, "proj-a");
      const { clone: cloneB } = await initOriginAndClone(tmp, "proj-b");
      const realRoot = join(tmp, "real-root");
      const symlinkRoot = join(tmp, "link-root");
      const outsideDir = join(tmp, "outside");
      mkdirSync(realRoot, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });
      symlinkSync(realRoot, symlinkRoot);

      const repoA: WorktreeRepo = {
        project: "proj-a",
        repo: cloneA,
        stable: cloneA,
        defaultBranch: "main",
      };
      const repoB: WorktreeRepo = {
        project: "proj-b",
        repo: cloneB,
        stable: cloneB,
        defaultBranch: "main",
      };

      // 1. Legacy worktree accessed through a symlinked root -> accepted and removed
      const viaSymlinkRoot = join(realRoot, "old-name", "clean-via-link");
      await git(cloneA, [
        "worktree",
        "add",
        "-b",
        "legacy/via-link",
        viaSymlinkRoot,
        "origin/main",
      ]);

      // 2. Symlink inside declared root pointing outside -> skipped as kind: legacy
      const escapeParent = join(realRoot, "escape-parent");
      const escapedWt = join(escapeParent, "escaped-wt");
      await git(cloneA, ["worktree", "add", "-b", "legacy/escaped", escapedWt, "origin/main"]);
      const movedEscape = join(outsideDir, "escaped-parent");
      renameSync(escapeParent, movedEscape);
      symlinkSync(movedEscape, escapeParent);

      // 3. Outer legacy worktree containing a nested registered worktree of another project -> skipped
      const outerLegacy = join(realRoot, "old-name", "outer-legacy");
      await git(cloneA, ["worktree", "add", "-b", "legacy/outer", outerLegacy, "origin/main"]);
      const innerOfOtherProj = join(outerLegacy, "inner-b");
      await git(cloneB, [
        "worktree",
        "add",
        "-b",
        "legacy/inner-b",
        innerOfOtherProj,
        "origin/main",
      ]);

      // 4. Outer canonical task worktree containing a nested registered worktree -> skipped too
      const outerTask = await createWorktree(repoA, realRoot, "outer-task", {
        from: "origin/main",
        fetch: false,
      });
      const innerInsideTask = join(outerTask.path, "inner-in-task");
      await git(cloneB, [
        "worktree",
        "add",
        "-b",
        "legacy/inner-in-task",
        innerInsideTask,
        "origin/main",
      ]);

      // 5. Revalidation TOCTOU: planned inside declared root, then parent swapped to symlink outside
      const toctouParent = join(realRoot, "toctou-parent");
      const toctouWt = join(toctouParent, "toctou-wt");
      await git(cloneA, ["worktree", "add", "-b", "legacy/toctou", toctouWt, "origin/main"]);

      const opts = {
        minAgeMs: 0,
        deleteBranch: false,
        pruneRegenerable: false,
        pruneIgnored: [],
        pruneIgnoredMinAgeMs: 0,
        legacyRoots: [symlinkRoot],
      };

      const plan = await planGC(realRoot, [repoA, repoB], opts);
      const byPath = new Map(plan.map((a) => [a.entry.path, a]));
      expect(byPath.get(viaSymlinkRoot)?.action).toBe("remove");
      expect(byPath.get(toctouWt)?.action).toBe("remove");
      expect(byPath.get(escapedWt)?.action).toBe("skip");
      expect(byPath.get(escapedWt)?.reason).toBe("kind: legacy");
      expect(byPath.get(outerLegacy)?.action).toBe("skip");
      expect(byPath.get(outerLegacy)?.reason).toBe("contains nested worktree");
      expect(byPath.get(outerTask.path)?.action).toBe("skip");
      expect(byPath.get(outerTask.path)?.reason).toBe("contains nested worktree");

      // Move toctou-parent outside realRoot and replace it with a symlink before runGC
      const movedParent = join(outsideDir, "moved-toctou");
      renameSync(toctouParent, movedParent);
      symlinkSync(movedParent, toctouParent);

      const res = await runGC(plan, opts);
      expect(res.removed.map((a) => a.entry.path)).toContain(viaSymlinkRoot);
      expect(res.removed.map((a) => a.entry.path)).not.toContain(toctouWt);
      expect(res.skipped.find((a) => a.entry.path === toctouWt)?.reason).toBe(
        "revalidation: outside legacy root",
      );
      expect(existsSync(viaSymlinkRoot)).toBe(false);
      expect(existsSync(join(movedParent, "toctou-wt"))).toBe(true);
      expect(existsSync(outerLegacy)).toBe(true);
      expect(existsSync(outerTask.path)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("validateLegacyRoots and CLI reject every invalid legacy-root as a usage error", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-gc-bad-roots-"));
    try {
      const wsDir = join(tmp, "ws");
      mkdirSync(wsDir, { recursive: true });
      scaffoldTsWorkspace(wsDir);
      const { clone } = await initOriginAndClone(tmp, "proj");
      const stableSub = join(clone, "sub");
      mkdirSync(stableSub, { recursive: true });
      const sessionRoot = join(tmp, "sessions");
      const sessionSub = join(sessionRoot, "nested");
      mkdirSync(sessionSub, { recursive: true });
      const regularFile = join(tmp, "not-a-dir");
      writeFileSync(regularFile, "file\n", "utf8");
      const validDir = join(tmp, "valid-legacy");
      mkdirSync(validDir, { recursive: true });
      const linkToRoot = join(tmp, "link-root");
      symlinkSync("/", linkToRoot);
      const linkToHome = join(tmp, "link-home");
      symlinkSync(homedir(), linkToHome);
      const linkToStable = join(tmp, "link-stable");
      symlinkSync(clone, linkToStable);
      const linkToSession = join(tmp, "link-session");
      symlinkSync(sessionRoot, linkToSession);

      const repo: WorktreeRepo = {
        project: "proj",
        repo: clone,
        stable: clone,
        defaultBranch: "main",
      };

      const invalidRoots = [
        "",
        "relative/dir",
        `${validDir}/`,
        `${tmp}//valid-legacy`,
        `${tmp}/./valid-legacy`,
        `${tmp}/valid-legacy/../valid-legacy`,
        join(tmp, "does-not-exist"),
        regularFile,
        "/",
        linkToRoot,
        homedir(),
        linkToHome,
        clone,
        stableSub,
        linkToStable,
        sessionRoot,
        sessionSub,
        linkToSession,
      ];

      for (const bad of invalidRoots) {
        let caught: unknown;
        try {
          validateLegacyRoots([bad], [repo], [sessionRoot]);
        } catch (err) {
          caught = err;
        }
        expect(caught instanceof WorktreeUsageError).toBe(true);
      }
      expect(validateLegacyRoots([validDir], [repo], [sessionRoot]).length).toBe(1);

      // CLI returns exit 2 (usage error) for invalid --legacy-root and --prune-ignored-path
      const cliBadLegacy = spawnCli(
        wsDir,
        ["--root", wsDir, "worktree", "gc", "--legacy-root", "/", "--format=json"],
        { VASCO_SESSION_WORKTREE_ROOT: sessionRoot },
      );
      expect(cliBadLegacy.code).toBe(2);
      expect(cliBadLegacy.stderr).toContain("invalid --legacy-root");

      const cliBadSession = spawnCli(
        wsDir,
        ["--root", wsDir, "worktree", "gc", "--legacy-root", sessionSub, "--format=json"],
        { VASCO_SESSION_WORKTREE_ROOT: sessionRoot },
      );
      expect(cliBadSession.code).toBe(2);
      expect(cliBadSession.stderr).toContain("session root");

      const cliBadStable = spawnCli(wsDir, [
        "--root",
        wsDir,
        "worktree",
        "gc",
        "--legacy-root",
        wsDir,
        "--format=json",
      ]);
      expect(cliBadStable.code).toBe(2);
      expect(cliBadStable.stderr).toContain("stable checkout");

      const cliBadPrune = spawnCli(wsDir, [
        "--root",
        wsDir,
        "worktree",
        "gc",
        "--prune-ignored-path",
        "../escape",
      ]);
      expect(cliBadPrune.code).toBe(2);
      expect(cliBadPrune.stderr).toContain("invalid --prune-ignored-path");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("CLI ergonomics & AI self-repairing arg errors", () => {
  test("runCli returns version discovery and guides 2-positional worktree create mistakes", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-cli-"));
    try {
      scaffoldTsWorkspace(tmp);
      expect(await runCli(["version", "--format=json"])).toBe(0);
      for (const command of ["version", "doctor"]) {
        const human = spawnCli(tmp, ["--root", tmp, command]);
        expect(human.code).toBe(0);
        expect(human.stdout).toContain("rev");
        expect(human.stdout).not.toContain("API ");
      }
      // Passing 2 positionals returns exit 2 without mutating anything
      const code = await runCli(["--root", tmp, "worktree", "create", "testws", "my-task"]);
      expect(code).toBe(2);
      expect(await runCli(["--root", tmp, "validate", "--format=json"])).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("AI-first context, local overlay, authority split, physical uniqueness, and pre-commit guards", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vasco-context-"));
    try {
      const ws = await initOriginAndClone(tmp, "ws");
      scaffoldTsWorkspace(ws.clone);
      mkdirSync(join(ws.clone, "infra"), { recursive: true });
      writeFileSync(join(ws.clone, "infra", "README.md"), "# Infra\n", "utf8");
      writeFileSync(join(ws.clone, "README.md"), "# Workspace\n", "utf8");

      const appUpstream = await initOriginAndClone(tmp, "app-upstream");
      const roUpstream = await initOriginAndClone(tmp, "ro-upstream");
      const poolDir = join(tmp, "pool", "ro-checkout");

      await addProject(ws.clone, {
        name: "infra",
        source: "inline",
        description: "Workspace-owned infra.",
        tags: ["domain:infra"],
      });
      await addProject(ws.clone, {
        name: "app",
        source: "clone",
        repo: appUpstream.bare,
        description: "Primary app.",
        tags: ["domain:web"],
      });
      await addProject(ws.clone, {
        name: "ro",
        source: "clone",
        repo: roUpstream.bare,
        description: "Read-only reference checkout.",
        tags: ["role:secondary"],
      });
      await addProject(ws.clone, {
        name: "remote-only",
        source: "clone",
        repo: "https://example.invalid/org/remote-only.git",
        defaultBranch: "main",
        description: "Excluded on this host.",
        tags: ["role:secondary"],
      });

      // Local overlay: exclude tag:role:secondary, except keep `ro` selected + read-only at external path!
      writeFileSync(
        join(ws.clone, ".vasco", "local.json"),
        JSON.stringify(
          {
            version: 1,
            managedBy: "test-manager",
            exclude: ["tag:role:secondary"],
            projects: {
              ro: { selected: true, path: poolDir, access: "read-only" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // Setup clones only selected projects (`app` at top-level, `ro` at external pool + symlink)
      const loaded = loadWorkspace(ws.clone, { allowLocalRepoPaths: true });
      const setupRes = await setupProjects(loaded, loaded.projectNames, false);
      expect(setupRes.failures).toBe(0);
      expect(setupRes.results.find((r) => r.name === "app")?.state).toBe("cloned");
      expect(setupRes.results.find((r) => r.name === "ro")?.state).toBe("cloned");
      expect(setupRes.results.find((r) => r.name === "remote-only")?.state).toBe("not-selected");
      expect(existsSync(join(poolDir, ".git"))).toBe(true);
      expect(existsSync(join(ws.clone, "ro", ".git"))).toBe(true);

      // Managed .gitignore ignores symlinked clone `ro` and real dir `app`
      expect(await checkManagedGitignore(loaded)).toEqual([]);
      expect(escapeGitignorePattern("a[0]*?")).toBe("a\\[0\\]\\*\\?");

      // Replace local bare test paths with standard HTTPS URLs before CLI verification
      const cfgRaw = readFileSync(join(ws.clone, "vasco.config.ts"), "utf8")
        .replace(appUpstream.bare, "https://example.invalid/org/app.git")
        .replace(roUpstream.bare, "https://example.invalid/org/ro.git");
      writeFileSync(join(ws.clone, "vasco.config.ts"), cfgRaw, "utf8");

      // Commit workspace governance files and test pre-commit guard on linked worktree
      await git(ws.clone, [
        "add",
        "vasco.config.ts",
        ".vasco/.gitignore",
        ".vasco/dsl",
        ".gitignore",
        "infra",
        "README.md",
      ]);
      await git(ws.clone, ["commit", "-m", "seed workspace"]);
      expect((await installGuards(ws.clone, "main")).state).toBe("installed");

      // Linked workspace worktree inherits .vasco/local.json from instanceRoot and reports accurate context
      const linked = join(tmp, "ws-linked");
      await git(ws.clone, ["worktree", "add", "-b", "task/ctx", linked, "HEAD"]);
      const ctxRes = spawnCli(linked, ["context", "--format=json"]);
      expect(ctxRes.code).toBe(0);
      const ctx = JSON.parse(ctxRes.stdout) as {
        workspace: { instanceRoot: string | null; inLinkedWorktree: boolean };
        localOverlay: { present: boolean; managedBy: string | null };
        projects: readonly {
          id: string;
          state: string;
          location: string | null;
          access: string;
          edit: string;
        }[];
        coverage: {
          inCwdTree: readonly string[];
          atInstanceRoot: readonly string[];
          external: readonly string[];
          unverifiable: readonly { id: string; state: string }[];
          searchRoots: readonly string[];
        };
      };
      expect(ctx.workspace.inLinkedWorktree).toBe(true);
      expect(ctx.workspace.instanceRoot).toBe(ws.clone);
      expect(ctx.localOverlay.present).toBe(true);
      expect(ctx.localOverlay.managedBy).toBe("test-manager");
      const projSummary = (id: string) => {
        const p = ctx.projects.find((item) => item.id === id);
        return p === undefined
          ? undefined
          : { state: p.state, location: p.location, access: p.access, edit: p.edit };
      };
      expect(projSummary("infra")).toEqual({
        state: "present",
        location: "worktree",
        access: "read-write",
        edit: "allowed",
      });
      expect(projSummary("app")).toEqual({
        state: "present",
        location: "instance",
        access: "read-write",
        edit: "worktree-required",
      });
      expect(projSummary("ro")).toEqual({
        state: "present",
        location: "external",
        access: "read-only",
        edit: "read-only",
      });
      expect(projSummary("remote-only")).toEqual({
        state: "not_selected",
        location: null,
        access: "read-write",
        edit: "read-only",
      });
      expect(ctx.coverage.inCwdTree).toEqual(["infra"]);
      expect(ctx.coverage.atInstanceRoot).toEqual(["app"]);
      expect(ctx.coverage.external).toEqual(["ro"]);
      expect(ctx.coverage.unverifiable.map((u) => u.id)).toEqual(["remote-only"]);
      expect(ctx.coverage.searchRoots).toContain(join(linked, "vasco.config.ts"));
      expect(ctx.coverage.searchRoots).toContain(join(ws.clone, "app"));

      // Authority split: --all vs --selected vs --access vs --format=paths0 + conflict check
      const listAll = JSON.parse(
        spawnCli(linked, ["project", "list", "--all", "--format=json"]).stdout,
      ) as { id: string }[];
      expect(listAll.map((p) => p.id)).toEqual(["app", "infra", "remote-only", "ro"]);
      const listSel = JSON.parse(
        spawnCli(linked, ["project", "list", "--selected", "--format=json"]).stdout,
      ) as { id: string }[];
      expect(listSel.map((p) => p.id)).toEqual(["app", "infra", "ro"]);
      const listRo = JSON.parse(
        spawnCli(linked, ["project", "list", "--access=read-only", "--format=json"]).stdout,
      ) as { id: string }[];
      expect(listRo.map((p) => p.id)).toEqual(["ro"]);
      const paths0 = spawnCli(linked, [
        "project",
        "list",
        "--selected",
        "--state=present",
        "--format=paths0",
      ]);
      expect(paths0.code).toBe(0);
      expect(paths0.stdout.split("\0").filter(Boolean).length).toBe(3);
      expect(spawnCli(linked, ["project", "list", "--all", "--selected"]).code).toBe(2);

      // Structured project path errors never guess
      const unselectedPath = spawnCli(linked, ["project", "path", "remote-only", "--format=json"]);
      expect(unselectedPath.code).toBe(1);
      expect(JSON.parse(unselectedPath.stdout).code).toBe("PROJECT_NOT_SELECTED");
      const okPath = spawnCli(linked, ["project", "path", "app"]);
      expect(okPath.code).toBe(0);
      expect(okPath.stdout.trim()).toBe(join(ws.clone, "app"));

      // Invalid $VASCO_INSTANCE_ROOT fails closed
      const badEnvCtx = spawnCli(linked, ["context", "--format=json"], {
        VASCO_INSTANCE_ROOT: join(tmp, "nonexistent"),
      });
      expect(badEnvCtx.code).toBe(1);
      expect(JSON.parse(badEnvCtx.stdout).diagnostics[0]?.code).toBe("INVALID_INSTANCE_ROOT");

      // Read-only project refuses fast-forward pull and worktree create
      const roUpdate = await updateOneProject(loaded, "ro", {
        fetch: false,
        pullFFOnly: true,
        checkOnly: false,
      });
      expect(roUpdate.pull_blocked_reason).toContain("read-only");
      const roWt = spawnCli(ws.clone, [
        "worktree",
        "create",
        "try-ro",
        "--project=ro",
        "--no-fetch",
      ]);
      expect(roWt.code).toBe(1);

      // Pre-commit guard blocks staging .vasco/local.json and undeclared gitlink (mode 160000) in linked worktree
      mkdirSync(join(linked, ".vasco"), { recursive: true });
      writeFileSync(join(linked, ".vasco", "local.json"), '{"version":1}\n', "utf8");
      await git(linked, ["add", "-f", ".vasco/local.json"]);
      const commitLocal = await runGit(
        ["-c", "user.name=Test", "-c", "user.email=t@e.com", "commit", "-m", "should fail"],
        { cwd: linked },
      );
      expect(commitLocal.exitCode).not.toBe(0);
      expect(commitLocal.stderr).toContain(".vasco/local.json");
      await git(linked, ["reset", "HEAD", "--", ".vasco/local.json"]);
      rmSync(join(linked, ".vasco", "local.json"));

      const headSha = (await gitOut(linked, ["rev-parse", "HEAD"])) ?? "";
      await git(linked, ["update-index", "--add", "--cacheinfo", `160000,${headSha},nested-repo`]);
      const commitGitlink = await runGit(
        ["-c", "user.name=Test", "-c", "user.email=t@e.com", "commit", "-m", "gitlink fail"],
        { cwd: linked },
      );
      expect(commitGitlink.exitCode).not.toBe(0);
      expect(commitGitlink.stderr).toContain("160000");
      await git(linked, ["reset", "HEAD", "--", "nested-repo"]);

      // Physical uniqueness check catches two clones aliased to the same real checkout
      writeFileSync(
        join(ws.clone, ".vasco", "local.json"),
        JSON.stringify({
          version: 1,
          projects: {
            app: { path: poolDir },
            ro: { path: poolDir },
          },
        }),
        "utf8",
      );
      const collided = await buildWorkspaceContext(
        loadWorkspace(ws.clone, { allowLocalRepoPaths: true }),
      );
      expect(collided.projects.find((p) => p.id === "app")?.state).toBe("broken");
      expect(collided.projects.find((p) => p.id === "ro")?.state).toBe("broken");
      expect(collided.diagnostics.some((d) => d.code === "PROJECT_PHYSICAL_COLLISION")).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
