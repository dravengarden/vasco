import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import type { EvalBundleResult, SpecIndexResult, CloseSpecResult } from "../src/spec/index.ts";

const entry = resolve("src/main.ts");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function invoke(root: string, args: string[], input?: string) {
  const result = Bun.spawnSync(["bun", entry, "--root", root, ...args], {
    cwd: root,
    env,
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

function ok(root: string, ...args: string[]): string {
  const result = invoke(root, ["spec", ...args]);
  if (result.code !== 0) throw new Error(JSON.stringify(result));
  return result.out;
}

function git(root: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

test("spec CLI help, pure bundle and argument diagnostics outside Git", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-cli-"));
  try {
    const version = invoke(root, ["version", "--format=json"]);
    expect(JSON.parse(version.out).api_version).toBe(2);
    expect(JSON.parse(version.out).features).toContain("spec-v1");
    expect(invoke(root, ["--help"]).out).toContain("spec");
    for (const sub of [
      "init",
      "new",
      "delta-init",
      "index",
      "context",
      "query",
      "status",
      "approve",
      "amend",
      "close",
      "history",
      "check",
      "check-diff",
      "eval-bundle",
      "audit",
    ]) {
      expect(ok(root, "--help")).toContain(sub);
      expect(ok(root, sub, "--help")).toContain("vasco spec " + sub);
    }
    const result = invoke(root, ["spec", "eval-bundle", "--stdin"], '{"files":{}}');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out).diagnostics).toEqual([]);
    expect(invoke(root, ["spec", "eval-bundle", "--stdin"], "not json").code).toBe(1);
    expect(invoke(root, ["spec", "eval-bundle", "--stdin"], "{}").code).toBe(1);
    expect(invoke(root, ["spec", "eval-bundle"]).code).toBe(2);
    expect(invoke(root, ["spec", "new", "draft"]).code).toBe(2);
    const typo = invoke(root, ["spec", "check", "--stric"]);
    expect(typo.code).toBe(2);
    expect(typo.err).toContain("--strict");
    expect(invoke(root, ["spec", "index", "--format=yaml"]).code).toBe(2);
    expect(invoke(root, ["spec", "index"]).code).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec CLI repository lifecycle and archive trailers", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-cli-"));
  try {
    git(root, "init", "-b", "main");
    git(root, "config", "user.name", "Fixture Reviewer");
    git(root, "config", "user.email", "fixture@example.invalid");
    git(root, "config", "core.hooksPath", "/dev/null");
    git(root, "config", "commit.gpgSign", "false");
    ok(root, "init");
    ok(root, "init");
    const target = "specs/domains/behavior.md";
    writeFileSync(
      join(root, target),
      "# Behavior\n\n### req-ab12cd (CR-13): Stable behavior\nOld contract.\n",
    );
    git(root, "add", "-A");
    git(root, "commit", "-m", "Seed", "-m", "Vasco-Editorial: adoption");
    const base = git(root, "rev-parse", "HEAD");
    ok(
      root,
      "new",
      "delta",
      "--kind=feature",
      "--title=New behavior",
      "--area=ui",
      "--area=core",
      "--target=" + target,
    );
    const index = JSON.parse(ok(root, "index", "--json")) as SpecIndexResult;
    const draft = index.index.changes[0]!;
    const id = draft.meta.id;
    expect(draft.meta.title).toBe("New behavior");
    expect(draft.meta.areas).toEqual(["ui", "core"]);
    expect(ok(root, "index", "--format=table")).toContain(id);
    expect(ok(root, "context", target, "--format=json")).toContain(id);
    expect(ok(root, "query", "CR-13", "--json")).toContain("req-ab12cd");
    ok(root, "delta-init", id, "req-ab12cd");
    const file = join(root, draft.markdownPath);
    writeFileSync(file, readFileSync(file, "utf8").replace("Old contract.", "New contract."));
    const status = () =>
      JSON.parse(ok(root, "status", "--base=" + base, "--json")) as EvalBundleResult;
    const digest = status().digests[id]!;
    expect(status().status[0]?.state).toBe("Draft");
    expect(invoke(root, ["spec", "approve", id, "--digest=wrong"]).err).toContain(
      "APPROVAL_DIGEST_MISMATCH",
    );
    ok(root, "approve", id, "--digest=" + digest, "--by=Fixture Reviewer");
    expect(status().status[0]?.state).toBe("Approved");
    ok(root, "amend", id, "--reason=Fixture revision");
    expect(status().status[0]?.state).toBe("Amended");
    ok(root, "approve", id, "--digest=" + status().digests[id]);
    expect(invoke(root, ["spec", "close", id, "--apply", "--json"]).code).toBe(1);
    git(root, "add", "-A");
    git(root, "commit", "-m", "Checkpoint");
    const checkpoint = git(root, "rev-parse", "HEAD");
    expect(JSON.parse(ok(root, "check", "--base=" + base, "--fix-anchors", "--json")).ok).toBe(
      true,
    );
    expect(JSON.parse(ok(root, "audit", "--format=json")).diagnostics).toBeTruthy();
    const closed = JSON.parse(ok(root, "close", id, "--apply", "--json")) as CloseSpecResult;
    expect(closed.checkpointCommit).toBe(checkpoint);
    expect(readFileSync(join(root, target), "utf8")).toContain("New contract.");
    git(root, "add", "-A");
    git(root, "commit", "-m", "Close", "-m", closed.trailer);
    expect(JSON.parse(ok(root, "history", id, "--json")).checkpointCommit).toBe(checkpoint);
    expect(JSON.parse(ok(root, "check-diff", base + "..HEAD", "--format=json")).ok).toBe(true);
    expect(invoke(root, ["spec", "check-diff", "bad", "--json"]).code).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
