import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, test } from "bun:test";
import { inspectGitSource } from "../plugins/vasco-hooks/hooks/pre-tool-use-git.ts";
import { evaluatePreToolUsePayload } from "../plugins/vasco-hooks/hooks/pre-tool-use.ts";
import { shellReadOnly } from "../plugins/vasco-hooks/hooks/shell-read-only.ts";

describe("Vasco PreToolUse TypeScript hooks", () => {
  test("classifies read-only vs mutating shell commands accurately", () => {
    expect(shellReadOnly("git status && git log -n 5")).toBe(true);
    expect(shellReadOnly("git stash list")).toBe(true);
    expect(shellReadOnly("git stash show")).toBe(true);
    expect(shellReadOnly("git stash push")).toBe(false);
    expect(shellReadOnly("rg --pre=evil pattern")).toBe(false);
    expect(shellReadOnly("sort -o /tmp/out file.txt")).toBe(false);
    expect(shellReadOnly("sort -u file.txt")).toBe(true);
    expect(shellReadOnly("echo hi > /dev/null")).toBe(true);
    expect(shellReadOnly("echo hi > /tmp/out")).toBe(false);
    expect(shellReadOnly("echo $(whoami)")).toBe(false);
  });

  test("blocks high-risk Git and wrapper invocations while allowing safe forms", () => {
    expect(inspectGitSource("git pull --ff-only")).not.toBe(null);
    expect(inspectGitSource("sudo -u draven /usr/bin/git push --force origin main")).not.toBe(null);
    expect(inspectGitSource("git push origin +HEAD:main")).not.toBe(null);
    expect(inspectGitSource("git push origin :obsolete")).not.toBe(null);
    expect(inspectGitSource("git -c alias.nuke='reset --hard' nuke")).not.toBe(null);
    expect(inspectGitSource("bash -lc 'git reset --hard HEAD'")).not.toBe(null);
    expect(inspectGitSource("git reset --soft HEAD~1")).toBe(null);
    expect(inspectGitSource("git restore --staged file.txt")).toBe(null);
    expect(inspectGitSource("git restore file.txt")).not.toBe(null);
    expect(inspectGitSource("git clean -nd")).toBe(null);
    expect(inspectGitSource("git clean -fd")).not.toBe(null);
    expect(inspectGitSource("git stash list")).toBe(null);
    expect(inspectGitSource("git stash pop")).not.toBe(null);
  });

  test("normalizes Grok/Claude/Codex tool envelopes in combined hook", () => {
    const cwd = mkdtempSync(join(tmpdir(), "vasco-hook-"));
    const config = join(cwd, "config.json");
    const env = process.env as Record<string, string | undefined>;
    const previous = env["VASCO_CONFIG"];
    try {
      // The worktree guard runs before the Git guard. Use an unprotected
      // directory and an explicit registry to exercise the Git refusal.
      writeFileSync(config, JSON.stringify({ paths: { root: join(cwd, "workspace") } }));
      env["VASCO_CONFIG"] = config;
      const envelopes = [
        (command: string) => ({ cwd, toolName: "run_terminal_command", toolInput: { command } }),
        (command: string) => ({ cwd, tool_name: "Bash", tool_input: { command } }),
        (command: string) => ({ tool_name: "Bash", tool_input: { workdir: cwd, command } }),
      ];
      for (const envelope of envelopes) {
        const reason = evaluatePreToolUsePayload(envelope("git push --force origin main"));
        expect(reason ?? "").toContain("Force-push");
        expect(evaluatePreToolUsePayload(envelope("git status"))).toBe(null);
      }
    } finally {
      if (previous === undefined) delete env["VASCO_CONFIG"];
      else env["VASCO_CONFIG"] = previous;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("protects registered checkouts using the public workspace config or root", () => {
    const root = mkdtempSync(join(tmpdir(), "vasco-hook-workspace-"));
    const workspace = join(root, "workspace");
    const project = join(workspace, "core");
    const externalPool = join(root, "pool", "ext-ro");
    const config = join(root, "config.json");
    const env = process.env as Record<string, string | undefined>;
    const previousConfig = env["VASCO_CONFIG"];
    const previousRoot = env["VASCO_ROOT"];
    try {
      mkdirSync(project, { recursive: true });
      mkdirSync(externalPool, { recursive: true });
      mkdirSync(join(workspace, ".vasco"), { recursive: true });
      writeFileSync(
        join(workspace, "vasco.config.ts"),
        `import { defineWorkspace } from "vasco/dsl";
export default defineWorkspace({
  version: 1,
  name: "sample-ws",
  runtimes: ["codex"],
  projects: {
    core: { source: "clone", repo: "https://example.invalid/org/core.git", description: "Core repo." },
    readonly: { source: "clone", repo: "https://example.invalid/org/ro.git", description: "Read-only repo." },
  },
});
`,
      );
      writeFileSync(
        join(workspace, ".vasco", "local.json"),
        JSON.stringify({
          version: 1,
          projects: {
            readonly: { path: externalPool, access: "read-only" },
          },
        }),
      );
      writeFileSync(config, JSON.stringify({ paths: { root: workspace } }));
      expect(Bun.spawnSync(["git", "init", project]).exitCode).toBe(0);
      expect(Bun.spawnSync(["git", "init", externalPool]).exitCode).toBe(0);

      const edit = (path: string) =>
        evaluatePreToolUsePayload({
          cwd: root,
          tool_name: "Write",
          tool_input: { file_path: path },
        });
      env["VASCO_CONFIG"] = config;
      delete env["VASCO_ROOT"];
      expect(edit(join(project, "src.ts")) ?? "").toContain("stable integration checkout");
      expect(edit(join(externalPool, "doc.md")) ?? "").toContain("read-only");
      expect(edit(join(root, "outside.txt"))).toBe(null);
      env["VASCO_CONFIG"] = join(root, "missing-config.json");
      env["VASCO_ROOT"] = workspace;
      expect(edit(join(project, "src.ts")) ?? "").toContain("stable integration checkout");
      expect(edit(join(externalPool, "doc.md")) ?? "").toContain("read-only");
      expect(edit(join(root, "outside.txt"))).toBe(null);
      expect(
        evaluatePreToolUsePayload({
          cwd: project,
          tool_name: "Bash",
          tool_input: { command: "git status" },
        }),
      ).toBe(null);

      // Retired project-defs/ fails closed immediately.
      mkdirSync(join(workspace, "project-defs"), { recursive: true });
      expect(edit(join(project, "src.ts")) ?? "").toContain("RETIRED_SELECTOR");
    } finally {
      if (previousConfig === undefined) delete env["VASCO_CONFIG"];
      else env["VASCO_CONFIG"] = previousConfig;
      if (previousRoot === undefined) delete env["VASCO_ROOT"];
      else env["VASCO_ROOT"] = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("denies mutations when workspace discovery stops at a retired marker", () => {
    const root = mkdtempSync(join(tmpdir(), "vasco-hook-retired-"));
    const inner = join(root, "inner");
    const nested = join(inner, "deep");
    const env = process.env as Record<string, string | undefined>;
    const previousConfig = env["VASCO_CONFIG"];
    const previousRoot = env["VASCO_ROOT"];
    const previousCwd = process.cwd();
    try {
      mkdirSync(nested, { recursive: true });
      // The outer current workspace must not be reached past the retired one.
      writeFileSync(join(root, "vasco.config.ts"), "// workspace marker\n");
      writeFileSync(join(inner, "lasso.toml"), "unreadable\n", { mode: 0o000 });
      env["VASCO_CONFIG"] = join(root, "missing-config.json");
      delete env["VASCO_ROOT"];
      process.chdir(nested);
      const denied = evaluatePreToolUsePayload({
        cwd: nested,
        tool_name: "Write",
        tool_input: { file_path: join(nested, "file.txt") },
      });
      expect(denied ?? "").toContain("RETIRED_SELECTOR");
      expect(denied ?? "").toContain("lasso.toml");
      expect(
        evaluatePreToolUsePayload({
          cwd: nested,
          tool_name: "Bash",
          tool_input: { command: "git status" },
        }),
      ).toBe(null);

      expect(Bun.spawnSync(["git", "init", inner]).exitCode).toBe(0);
      const started = Bun.spawnSync(
        ["bash", join(previousCwd, "plugins/vasco-hooks/hooks/session-start-context.sh")],
        { cwd: nested, env: { ...process.env } },
      );
      expect(started.exitCode).toBe(0);
      expect(started.stdout.toString()).toContain("RETIRED WORKSPACE");
      expect(started.stdout.toString()).toContain("lasso.toml");
      expect(started.stdout.toString()).not.toContain("MUTATION FENCE");
    } finally {
      process.chdir(previousCwd);
      if (previousConfig === undefined) delete env["VASCO_CONFIG"];
      else env["VASCO_CONFIG"] = previousConfig;
      if (previousRoot === undefined) delete env["VASCO_ROOT"];
      else env["VASCO_ROOT"] = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("does not treat / as a stable checkout when no workspace root or config exists", () => {
    const env = process.env as Record<string, string | undefined>;
    const prevVasco = env["VASCO_CONFIG"];
    const prevVascoRoot = env["VASCO_ROOT"];
    const prevCwd = process.cwd();
    try {
      env["VASCO_CONFIG"] = "/nonexistent/vasco-config.json";
      delete env["VASCO_ROOT"];
      process.chdir("/tmp");

      const safeWrite = evaluatePreToolUsePayload({
        tool_name: "Bash",
        cwd: "/tmp",
        tool_input: { command: "touch /tmp/example.txt" },
      });
      expect(safeWrite).toBe(null);

      const forcePush = evaluatePreToolUsePayload({
        tool_name: "Bash",
        cwd: "/tmp",
        tool_input: { command: "git push --force origin main" },
      });
      expect(forcePush ?? "").toContain("Force-push");
    } finally {
      process.chdir(prevCwd);
      if (prevVasco !== undefined) env["VASCO_CONFIG"] = prevVasco;
      else delete env["VASCO_CONFIG"];
      if (prevVascoRoot !== undefined) env["VASCO_ROOT"] = prevVascoRoot;
      else delete env["VASCO_ROOT"];
    }
  });
});

describe("Vasco SessionStart spec hint", () => {
  test("reports active changes only for repositories with supported specs", () => {
    const root = mkdtempSync(join(tmpdir(), "vasco-session-start-"));
    const hook = join(process.cwd(), "plugins/vasco-hooks/hooks/session-start-context.sh");
    const bin = join(root, "bin");
    try {
      expect(Bun.spawnSync(["git", "init", root]).exitCode).toBe(0);
      mkdirSync(bin);
      const vasco = join(bin, "vasco");
      writeFileSync(vasco, "#!/bin/sh\n[ \"$*\" = 'spec status --json' ]\n", { mode: 0o755 });
      const run = () =>
        Bun.spawnSync(["bash", hook], {
          cwd: bin,
          env: {
            ...process.env,
            PATH: bin + ":" + process.env.PATH,
            VASCO_CONFIG: join(root, "missing-config.json"),
          },
        });
      const absent = run();
      expect(absent.exitCode).toBe(0);
      expect(absent.stdout.toString()).not.toContain("active spec changes:");
      mkdirSync(join(root, "specs", "changes", "chg-abcdef-example"), { recursive: true });
      mkdirSync(join(root, "specs", "changes", "archive"));
      const present = run();
      expect(present.exitCode).toBe(0);
      expect(present.stdout.toString()).toContain("active spec changes: 1");
      writeFileSync(vasco, "#!/bin/sh\necho unsupported >&2\nexit 1\n");
      const older = run();
      expect(older.exitCode).toBe(0);
      expect(older.stdout.toString()).not.toContain("active spec changes:");
      expect(older.stderr.toString()).not.toContain("unsupported");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
