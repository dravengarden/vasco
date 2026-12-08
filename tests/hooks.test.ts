import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, test } from "bun:test";
import { inspectGitSource } from "../plugins/lattice-hooks/hooks/pre-tool-use-git.ts";
import { evaluatePreToolUsePayload } from "../plugins/lattice-hooks/hooks/pre-tool-use.ts";
import { shellReadOnly } from "../plugins/lattice-hooks/hooks/shell-read-only.ts";

describe("Lattice PreToolUse TypeScript hooks", () => {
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
    const cwd = mkdtempSync(join(tmpdir(), "lattice-hook-"));
    const config = join(cwd, "config.json");
    const env = process.env as Record<string, string | undefined>;
    const previous = env["LATTICE_CONFIG"];
    try {
      // The worktree guard runs before the Git guard. Use an unprotected
      // directory and an explicit registry to exercise the Git refusal.
      writeFileSync(config, JSON.stringify({ paths: { root: join(cwd, "workspace") } }));
      env["LATTICE_CONFIG"] = config;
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
      if (previous === undefined) delete env["LATTICE_CONFIG"];
      else env["LATTICE_CONFIG"] = previous;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("does not treat / as a stable checkout when no workspace root or config exists", () => {
    const env = process.env as Record<string, string | undefined>;
    const prevLattice = env["LATTICE_CONFIG"];
    const prevLasso = env["LASSO_CONFIG"];
    const prevColumbus = env["COLUMBUS_CONFIG"];
    const prevLatticeRoot = env["LATTICE_ROOT"];
    const prevRoot = env["LASSO_ROOT"];
    const prevColumbusRoot = env["COLUMBUS_ROOT"];
    const prevCwd = process.cwd();
    try {
      env["LATTICE_CONFIG"] = "/nonexistent/lattice-config.json";
      env["LASSO_CONFIG"] = "/nonexistent/lasso-config.json";
      env["COLUMBUS_CONFIG"] = "/nonexistent/columbus-config.json";
      delete env["LATTICE_ROOT"];
      delete env["LASSO_ROOT"];
      delete env["COLUMBUS_ROOT"];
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
      if (prevLattice !== undefined) env["LATTICE_CONFIG"] = prevLattice;
      else delete env["LATTICE_CONFIG"];
      if (prevLasso !== undefined) env["LASSO_CONFIG"] = prevLasso;
      else delete env["LASSO_CONFIG"];
      if (prevColumbus !== undefined) env["COLUMBUS_CONFIG"] = prevColumbus;
      else delete env["COLUMBUS_CONFIG"];
      if (prevLatticeRoot !== undefined) env["LATTICE_ROOT"] = prevLatticeRoot;
      else delete env["LATTICE_ROOT"];
      if (prevRoot !== undefined) env["LASSO_ROOT"] = prevRoot;
      else delete env["LASSO_ROOT"];
      if (prevColumbusRoot !== undefined) env["COLUMBUS_ROOT"] = prevColumbusRoot;
      else delete env["COLUMBUS_ROOT"];
    }
  });
});
