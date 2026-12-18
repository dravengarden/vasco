import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { DocFindResult, DocOutline, DocShow, DocRefsResult } from "../src/doc/graph.ts";
import type {
  CheckAnchorsResult,
  CheckSpecResult,
  EvalBundleResult,
  SpecQueryResult,
} from "../src/spec/index.ts";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const examples = join(kit, "examples");
const entry = join(kit, "src/main.ts");
const config = join(kit, "bunfig.toml");

const env: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Example Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Example Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
// A copied example must work without any developer's ambient workspace.
for (const key of [
  "VASCO_ROOT",
  "COLUMBUS_ROOT",
  "LATTICE_ROOT",
  "LASSO_ROOT",
  "VASCO_PINNED_SRC",
  "BUN_OPTIONS",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_CONFIG_COUNT",
]) {
  delete env[key];
}

function run(cwd: string, args: readonly string[], extraEnv?: Record<string, string>) {
  const result = Bun.spawnSync(args, {
    cwd,
    env: { ...env, ...extraEnv },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

function ok(cwd: string, ...args: string[]): string {
  const result = run(cwd, args);
  if (result.code !== 0)
    throw new Error(
      `${args.join(" ")} failed in ${cwd} (${result.code}):\n${result.out}\n${result.err}`,
    );
  return result.out;
}

function invoke(root: string, ...args: string[]) {
  return run(root, ["bun", "--config=" + config, "--no-env-file", entry, "--root", root, ...args]);
}

function cliJson<T>(root: string, ...args: string[]): T {
  const result = invoke(root, ...args, "--format=json");
  if (result.code !== 0)
    throw new Error(`vasco ${args.join(" ")} failed in ${root}:\n${result.out}\n${result.err}`);
  return JSON.parse(result.out) as T;
}

function initRepo(root: string): void {
  ok(root, "git", "init", "--template=", "-b", "main");
  ok(root, "git", "config", "core.hooksPath", "/dev/null");
  ok(root, "git", "config", "commit.gpgSign", "false");
}

function commit(root: string): void {
  ok(root, "git", "add", ".");
  ok(root, "git", "commit", "-m", "Seed verified example");
  expect(ok(root, "git", "status", "--porcelain")).toBe("");
}

function refreshDraft(root: string, path: string): void {
  const file = join(root, path);
  const source = readFileSync(file, "utf8");
  // Only fixture copies are re-dated. Real change timestamps must never be
  // silently reset just to suppress a stale-change warning.
  expect(source).toMatch(/created: "[^"]+"/);
  writeFileSync(file, source.replace(/created: "[^"]+"/, `created: "${new Date().toISOString()}"`));
}

function withExample(name: string, verify: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "vasco-example-"));
  try {
    ok(root, "cp", "-R", "--no-preserve=mode", join(examples, name) + "/.", root);
    initRepo(root);
    verify(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function checkSpecs(root: string): CheckSpecResult {
  const result = cliJson<CheckSpecResult>(root, "spec", "check", "--strict");
  expect(result.ok).toBe(true);
  expect(result.diagnostics).toEqual([]); // including warnings
  expect(result.index.livingSpecs.length).toBeGreaterThan(0);
  const requirements = result.index.livingSpecs.flatMap((spec) => spec.requirements);
  expect(requirements.length).toBeGreaterThan(0);
  expect(requirements.flatMap((req) => req.anchors).length).toBeGreaterThan(0);
  return result;
}

function checkTypeScript(root: string): void {
  expect(existsSync(join(root, "node_modules"))).toBe(false);
  // Exercise the copied repository's real gate as well as the named tools.
  ok(root, "oxfmt", "--check");
  ok(root, "oxlint");
  ok(root, "tsgo", "--noEmit");
  ok(root, "bun", "test");
  ok(root, "just", "check");
  expect(existsSync(join(root, "node_modules"))).toBe(false);
  expect(ok(root, "git", "status", "--porcelain")).toBe("");
}

function lockedNixpkgs(root: string) {
  return (
    JSON.parse(readFileSync(join(root, "flake.lock"), "utf8")) as {
      nodes: { nixpkgs: { locked: { rev: string; narHash: string } } };
    }
  ).nodes.nixpkgs.locked;
}

test("single-repo shell wrappers pin the nixpkgs revision checked by CI", () => {
  for (const name of ["single-repo-ts", "single-repo-rust"]) {
    expect(lockedNixpkgs(join(examples, name))).toEqual(lockedNixpkgs(kit));
  }
});

test("single-repo-ts: strict anchored specs and offline TypeScript gate", () => {
  withExample("single-repo-ts", (root) => {
    commit(root);
    checkSpecs(root);
    checkTypeScript(root);
  });
});

test("single-repo-rust: strict anchored spec (Rust execution is a pinned Nix check)", () => {
  withExample("single-repo-rust", (root) => {
    commit(root);
    checkSpecs(root);
    expect(existsSync(join(root, "Cargo.lock"))).toBe(true);
  });
});

test("single-git-monorepo: one spec tree, selective governance, and offline TypeScript gate", () => {
  withExample("single-git-monorepo", (root) => {
    commit(root);
    const result = checkSpecs(root);
    expect(result.index.config.areas?.["service-a"]?.requireSpec).toBe(true);
    expect(result.index.config.areas?.["tool-b"]?.requireSpec).toBe(false);
    expect(result.index.config.areas?.["tool-b"]?.specs).toEqual([]);
    checkTypeScript(root);

    // Multi-file edits in the opted-out package do not require a change.
    writeFileSync(join(root, "packages/tool-b/src/extra.ts"), "export const version = 1;\n");
    const tool = join(root, "packages/tool-b/src/cli.ts");
    writeFileSync(tool, readFileSync(tool, "utf8") + "\n// Tool-only update.\n");
    checkSpecs(root);

    // The same scale of edit in the governed service is an actual warning.
    writeFileSync(join(root, "packages/service-a/src/extra.ts"), "export const version = 1;\n");
    const service = join(root, "packages/service-a/src/api.ts");
    writeFileSync(service, readFileSync(service, "utf8") + "\n// Service update.\n");
    const uncovered = invoke(root, "spec", "check", "--strict", "--format=json");
    expect(uncovered.code).toBe(1);
    expect((JSON.parse(uncovered.out) as CheckSpecResult).diagnostics.map((d) => d.code)).toEqual([
      "SPEC_AREA_REQUIRES_CHANGE",
    ]);
  });
});

test("multi-repo-workspace: registry and actual child repositories resolve cross-repo refs", () => {
  withExample("multi-repo-workspace", (root) => {
    const core = join(root, "core");
    const app = join(root, "app");
    const metadata = "specs/changes/chg-m3n4p5-check-core-interface/spec.ts";
    const umbrella = "chg-w1s2t3";
    const coreId = "chg-c1d2e3";
    const appId = "chg-m3n4p5";
    refreshDraft(root, "specs/changes/chg-w1s2t3-verify-greeting-boundary/spec.ts");
    refreshDraft(core, "specs/changes/chg-c1d2e3-verify-normalization/spec.ts");
    refreshDraft(app, metadata);
    for (const child of [core, app]) {
      initRepo(child);
      commit(child);
      expect(ok(child, "git", "rev-parse", "--show-toplevel").trim()).toBe(child);
    }
    commit(root);
    expect(ok(root, "git", "ls-files", "--", "core", "app")).toBe("");
    const validation = cliJson<{ ok: boolean; projects: number; diagnostics: readonly object[] }>(
      root,
      "validate",
    );
    expect(validation.ok).toBe(true);
    expect(validation.projects).toBe(2);
    expect(validation.diagnostics).toEqual([]);
    const ctx = cliJson<{
      workspace: { name: string };
      projects: readonly { id: string; state: string; source: string }[];
    }>(root, "context");
    expect(ctx.workspace.name).toBe("workspace");
    expect(ctx.projects.map((p) => [p.id, p.source, p.state])).toEqual([
      ["app", "clone", "present"],
      ["core", "clone", "present"],
    ]);
    checkSpecs(core);
    const checked = checkSpecs(app);
    expect(checked.index.changes.length).toBe(1);
    expect(checked.index.changes[0]?.meta.refs).toEqual([
      "core:adr-a1b2c3",
      "workspace:" + umbrella,
    ]);
    ok(core, "bun", "test", "tests");
    ok(app, "bun", "test", "tests");

    // A real missing peer ADR must be an error, not an unchecked standalone ref.
    const path = join(app, metadata);
    writeFileSync(path, readFileSync(path, "utf8").replace("core:adr-a1b2c3", "core:adr-z9z9z9"));
    const missing = invoke(app, "spec", "check", "--strict", "--format=json");
    expect(missing.code).toBe(1);
    const result = JSON.parse(missing.out) as CheckSpecResult;
    expect(result.diagnostics.map((d) => d.code)).toContain("MISSING_SPEC_REF");
    ok(app, "git", "restore", metadata);

    const status = () => cliJson<EvalBundleResult>(root, "spec", "status").status[0]!;
    const initial = status();
    const activeCore = { ref: "core:" + coreId, state: "active", changeState: "Draft" } as const;
    const activeApp = { ref: "app:" + appId, state: "active", changeState: "Draft" } as const;
    expect(initial.id).toBe(umbrella);
    expect(initial.refStates).toEqual([activeCore, activeApp]);
    expect(cliJson<CheckSpecResult>(root, "spec", "check", "--strict").diagnostics).toEqual([]);
    const blockedClose = () => {
      const blocked = invoke(root, "spec", "close", umbrella, "--format=json");
      expect(blocked.code).toBe(1);
      expect(blocked.out).toContain("OPEN_CROSS_REPO_REFS");
      expect(ok(root, "git", "status", "--porcelain")).toBe("");
    };
    const close = (repo: string, id: string, ...args: string[]) => {
      const closed = cliJson<{ trailer: string }>(repo, "spec", "close", id, ...args);
      expect(closed.trailer).toBe("Vasco-Closed: " + id);
      ok(repo, "git", "commit", "-m", "Complete compatibility verification", "-m", closed.trailer);
      expect(ok(repo, "git", "status", "--porcelain")).toBe("");
      expect(cliJson<{ ok: boolean }>(repo, "spec", "check-diff", "HEAD^..HEAD").ok).toBe(true);
      return ok(repo, "git", "rev-parse", "HEAD").trim();
    };

    blockedClose();
    const coreCommit = close(core, coreId);
    const closedCore = {
      ref: "core:" + coreId,
      state: "closed",
      closingCommit: coreCommit,
    } as const;
    expect(status().refStates).toEqual([closedCore, activeApp]);
    blockedClose();

    const isolated = mkdtempSync(join(tmpdir(), "vasco-example-isolated-"));
    let appCommit: string;
    try {
      ok(app, "git", "worktree", "add", "-b", "verify-app", isolated);
      const refs = () => cliJson<EvalBundleResult>(isolated, "spec", "status").status[0]?.refStates;
      expect(refs()).toEqual([
        { ref: "core:adr-a1b2c3", state: "unchecked" },
        { ref: "workspace:" + umbrella, state: "unchecked" },
      ]);
      const selected = cliJson<EvalBundleResult>(isolated, "spec", "status", "--workspace", root);
      expect(selected.status[0]?.refStates).toEqual([
        { ref: "core:adr-a1b2c3", state: "resolved_adr" },
        { ref: "workspace:" + umbrella, state: "active", changeState: "Draft" },
      ]);
      expect(
        cliJson<CheckSpecResult>(isolated, "spec", "check", "--strict", "--workspace", root)
          .diagnostics,
      ).toEqual([]);
      ok(isolated, "bun", "test", "tests");
      appCommit = close(isolated, appId, "--workspace", root);
      // The registered checkout, not the isolated branch, is the observation boundary.
      expect(status().refStates).toEqual([closedCore, activeApp]);
      blockedClose();
      ok(app, "git", "merge", "--ff-only", "verify-app");
    } finally {
      ok(app, "git", "worktree", "remove", "--force", isolated);
      rmSync(isolated, { recursive: true, force: true });
    }
    expect(status().refStates).toEqual([
      closedCore,
      { ref: "app:" + appId, state: "closed", closingCommit: appCommit },
    ]);
    expect(status().digest).toBe(initial.digest);
    close(root, umbrella);
    expect(cliJson<EvalBundleResult>(root, "spec", "status").status).toEqual([]);
    for (const [repo, id] of [
      [root, umbrella],
      [core, coreId],
      [app, appId],
    ] as const) {
      expect(cliJson<CheckSpecResult>(repo, "spec", "check", "--strict").diagnostics).toEqual([]);
      cliJson(repo, "spec", "history", id);
    }
  });
});

function preflightLivingAnchors(root: string, checked: CheckSpecResult): string[] {
  const anchors = checked.index.livingSpecs.flatMap((spec) =>
    spec.anchors.map((anchor) => anchor.kind + ":" + anchor.value),
  );
  expect(cliJson<CheckAnchorsResult>(root, "spec", "check-anchors", ...anchors)).toEqual({
    ok: true,
    diagnostics: [],
    anchorFixes: [],
  });
  return anchors;
}

test("polyglot-monorepo: one strict spec tree with lexical anchors in five languages", () => {
  withExample("polyglot-monorepo", (root) => {
    commit(root);
    const unified = cliJson<{ ok: boolean; diagnostics: object[] }>(
      root,
      "check",
      "--strict",
      "--require-specs",
    );
    expect(unified.ok).toBe(true);
    expect(unified.diagnostics).toEqual([]);
    const checked = checkSpecs(root);
    expect(checked.index.livingSpecs.length).toBe(1);
    expect(Object.keys(checked.index.config.areas ?? {}).toSorted()).toEqual([
      "go",
      "python",
      "rust",
      "swift",
      "typescript",
    ]);
    expect(preflightLivingAnchors(root, checked)).toEqual([
      "test:packages/rust/lib.rs::clamps_counts",
      "test:packages/typescript/count.test.ts::clamps counts",
      "test:packages/python/test_count.py::CountTests::test_clamps_counts",
      "test:packages/go/count_test.go::TestClampsCounts",
      "test:packages/swift/Tests/CountTests/CountTests.swift::clampsCounts",
    ]);
    ok(root, "bun", "test", "packages/typescript");
    expect(ok(root, "git", "status", "--porcelain")).toBe("");
  });
});

test("brownfield-progressive-migration: pilot enforcement, preserved alias and honest audit gap", () => {
  withExample("brownfield-progressive-migration", (root) => {
    commit(root);
    const unified = cliJson<{ ok: boolean; diagnostics: object[] }>(root, "check");
    expect(unified.ok).toBe(true);
    expect(unified.diagnostics).toEqual([]);
    const checked = checkSpecs(root);
    expect(checked.index.config.areas?.records?.specs).toEqual(["specs/domains/records/"]);
    expect(checked.index.config.areas?.records?.requireSpec).toBe(true);
    expect(checked.index.config.areas?.reporting?.specs).toEqual([]);
    expect(checked.index.config.areas?.reporting?.requireSpec).toBe(false);
    expect(checked.index.livingSpecs.filter((spec) => spec.requirements.length > 0).length).toBe(2);
    expect(preflightLivingAnchors(root, checked)).toEqual([
      "test:src/records/lookup.test.ts::trims lookup keys",
    ]);
    const query = cliJson<SpecQueryResult>(root, "spec", "query", "LEGACY-1");
    expect(
      query.matches.map((match) => ({ id: match.id, legacyAlias: match.legacyAlias })),
    ).toEqual([{ id: "req-r1c2d3", legacyAlias: "LEGACY-1" }]);
    const audit = cliJson<{ diagnostics: { code: string; message: string; file: string }[] }>(
      root,
      "spec",
      "audit",
    );
    expect(audit.diagnostics.map(({ code, message, file }) => ({ code, message, file }))).toEqual([
      {
        code: "AUDIT_UNVERIFIED_REQUIREMENT",
        message: "req-r1c2d4 has no verification anchor.",
        file: "specs/domains/records/retention.md",
      },
    ]);
    ok(root, "bun", "test", "src/records");
    expect(ok(root, "git", "status", "--porcelain")).toBe("");
  });
});

test("spec-lifecycle: current draft, legacy alias and inline delta verification", () => {
  withExample("spec-lifecycle", (root) => {
    refreshDraft(root, "specs/changes/chg-k9m2p4-add-retry-budget/spec.ts");
    commit(root);
    const result = checkSpecs(root);
    expect(result.index.changes.length).toBe(1);
    const change = result.index.changes[0];
    expect(change?.state).toBe("Draft");
    expect(change?.deltas.map((delta) => delta.operation)).toEqual(["ADDED", "MODIFIED"]);
    expect(change?.deltas[0]?.anchors.length).toBeGreaterThan(0);
    const query = cliJson<SpecQueryResult>(root, "spec", "query", "RFC-001");
    expect(query.matches.some((match) => match.legacyAlias === "RFC-001")).toBe(true);
    const outline = cliJson<DocOutline>(root, "doc", "outline", "specs/architecture/transport.md");
    expect(outline.requirements.map((req) => req.legacyAlias)).toEqual(["RFC-001"]);
    const show = cliJson<DocShow>(root, "doc", "show", "RFC-001", "--span-only");
    expect(show.id).toBe(outline.requirements[0]?.id);
    expect(show.startLine).toBe(outline.requirements[0]!.startLine);
    expect(Object.hasOwn(show, "text")).toBe(false);
    const refs = cliJson<DocRefsResult>(root, "doc", "refs", "adr-a1b2c3");
    expect(refs.markdownLinks.some((link) => link.file === "README.md")).toBe(true);
    expect(ok(root, "git", "status", "--porcelain")).toBe("");
    ok(root, "bun", "test", "tests");
  });
});

test("spec-lifecycle closes a manual addition and an ID-based modification across two targets", () => {
  withExample("spec-lifecycle", (root) => {
    const id = "chg-k9m2p4";
    refreshDraft(root, "specs/changes/chg-k9m2p4-add-retry-budget/spec.ts");
    commit(root);
    const draft = checkSpecs(root).index.changes[0]!;
    cliJson(root, "spec", "approve", id, "--digest=" + draft.digest, "--by=Fixture Reviewer");
    commit(root);
    const close = ["spec", "close", id, "--apply"];
    expect(invoke(root, ...close).err).toContain("MISSING_SPEC_TARGET");
    const retry = join(root, "specs/domains/retries.md");
    mkdirSync(dirname(retry), { recursive: true });
    writeFileSync(retry, "# Retries\n");
    expect(invoke(root, ...close).err).toContain("AMBIGUOUS_DELTA_TARGET");
    const readme = readFileSync(join(root, "README.md"), "utf8");
    const example = readme.split("```md\n")[1]!.split("```")[0]!;
    writeFileSync(retry, example);
    const closed = cliJson<{ trailer: string }>(root, ...close);
    expect(readFileSync(retry, "utf8")).toBe(example);
    const transport = readFileSync(join(root, "specs/architecture/transport.md"), "utf8");
    expect(transport).toContain("must never be retried");
    expect(transport).not.toContain("req-k9m2p4");
    expect(closed.trailer).toBe("Vasco-Closed: " + id);
    ok(root, "git", "add", ".");
    ok(root, "git", "commit", "-m", "Close retry budget", "-m", closed.trailer);
    expect(cliJson<{ ok: boolean }>(root, "spec", "check-diff", "HEAD^..HEAD").ok).toBe(true);
    expect(checkSpecs(root).index.changes.length).toBe(0);
  });
});

test("an example with a broken Verified-by anchor fails the spec gate", () => {
  withExample("single-repo-ts", (root) => {
    commit(root);
    const path = join(root, "specs/domains/core.md");
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace("::increments an integer by one", "::nonexistent test"),
    );
    const result = invoke(root, "spec", "check", "--format=json");
    expect(result.code).toBe(1);
    const check = JSON.parse(result.out) as CheckSpecResult;
    expect(check.ok).toBe(false);
    expect(check.diagnostics.map((d) => d.code)).toContain("MISSING_TEST_ANCHOR");
  });
});

interface VersionInfo {
  readonly features: readonly string[];
  readonly paths?: { readonly examples: string; readonly conventions: string };
}

test("version discovers source examples independently of cwd and rejects the retired command", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-example-version-"));
  try {
    const version = cliJson<VersionInfo>(root, "version");
    expect(Object.hasOwn(version, "api_version")).toBe(false);
    expect(version.features).toContain("spec");
    expect(version.features).toContain("doc-graph");
    expect(version.features).toContain("examples");
    expect(version.features).not.toContain("legacy-toml");
    expect(version.paths).toEqual({ examples, conventions: join(kit, "conventions") });
    expect(statSync(version.paths!.examples).isDirectory()).toBe(true);
    expect(statSync(version.paths!.conventions).isDirectory()).toBe(true);
    expect(invoke(root, "--help").out).not.toContain("work-item");
    const retired = invoke(root, "work-item");
    expect(retired.code).toBe(2);
    expect(retired.err).toContain("UNKNOWN_COMMAND");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundle discovery requires both sibling directories and ignores env/cwd decoys", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-example-bundle-"));
  try {
    const bundle = join(root, "bundle");
    mkdirSync(bundle);
    mkdirSync(join(root, "examples")); // decoys beside cwd, not the bundle
    mkdirSync(join(root, "conventions"));
    const script = join(bundle, "vasco.js");
    ok(root, "bun", "build", entry, "--target=bun", "--outfile=" + script);
    const version = (): VersionInfo => {
      const result = run(
        root,
        [
          "bun",
          "--config=" + config,
          "--no-env-file",
          script,
          "--root",
          root,
          "version",
          "--format=json",
        ],
        { VASCO_PINNED_SRC: kit },
      );
      expect(result.code).toBe(0);
      return JSON.parse(result.out) as VersionInfo;
    };
    const absent = () => {
      const info = version();
      expect(Object.hasOwn(info, "api_version")).toBe(false);
      expect(info.features).not.toContain("examples");
      expect(Object.hasOwn(info, "paths")).toBe(false);
    };
    absent();
    mkdirSync(join(bundle, "examples"));
    absent();
    writeFileSync(join(bundle, "conventions"), "not a directory");
    absent();
    rmSync(join(bundle, "conventions"));
    mkdirSync(join(bundle, "conventions"));
    const present = version();
    expect(present.features).toContain("examples");
    expect(present.paths).toEqual({
      examples: join(bundle, "examples"),
      conventions: join(bundle, "conventions"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wrapped distribution discovers and navigates its Git-less conventions tree", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-distribution-"));
  try {
    const install = join(root, "install");
    const share = join(install, "share", "vasco");
    const bin = join(install, "bin");
    const cwd = join(root, "consumer");
    for (const dir of [share, bin, cwd]) mkdirSync(dir, { recursive: true });
    const script = join(share, "vasco.js");
    ok(root, "bun", "build", entry, "--target=bun", "--outfile=" + script);
    ok(root, "cp", "-R", "--no-preserve=mode", examples, join(kit, "conventions"), share);
    writeFileSync(join(share, "vasco-bunfig.toml"), readFileSync(config));
    const executable = join(bin, "vasco");
    // The runtime uses only the copied bundle, its own Bun config, and its
    // installed data. It runs from a consumer directory with no workspace.
    writeFileSync(
      executable,
      '#!/bin/sh\nset -eu\nshare="$(cd "$(dirname "$0")/../share/vasco" && pwd)"\n' +
        'exec env -u BUN_OPTIONS bun --config="$share/vasco-bunfig.toml" --no-env-file run "$share/vasco.js" "$@"\n',
      { encoding: "utf8", mode: 0o755 },
    );
    const isolated = { GIT_CEILING_DIRECTORIES: root };
    const bundledJson = <T>(...args: string[]): T => {
      const result = run(cwd, [executable, ...args, "--format=json"], isolated);
      if (result.code !== 0)
        throw new Error(`bundle ${args.join(" ")} failed:\n${result.out}\n${result.err}`);
      expect(result.err).toBe("");
      return JSON.parse(result.out) as T;
    };
    const version = bundledJson<VersionInfo>("version");
    expect(Object.hasOwn(version, "api_version")).toBe(false);
    expect(version.features).toContain("examples");
    expect(version.features).toContain("doc-graph");
    expect(version.paths).toEqual({
      examples: join(share, "examples"),
      conventions: join(share, "conventions"),
    });
    const conventions = version.paths!.conventions;
    expect(run(conventions, ["git", "rev-parse", "--show-toplevel"], isolated).code).not.toBe(0);
    const doc = <T>(...args: string[]): T => bundledJson<T>("--root", conventions, "doc", ...args);

    const matches = doc<DocFindResult>("find", "--scope=docs", "--status=current").matches;
    for (const file of ["INDEX.md", "cli.md", "documentation-index.md"])
      expect(matches.map((match) => match.file)).toContain(file);
    expect(matches.every((match) => !match.file.startsWith("/") && match.kind === "doc")).toBe(
      true,
    );
    expect(matches.find((match) => match.file === "INDEX.md")?.description).toContain(
      "Navigate Vasco's portable engineering conventions",
    );
    for (const [term, file] of [
      ["triage", "doc-vs-code-triage.md"],
      ["parallel", "parallel-spec-migration.md"],
    ]) {
      expect(
        doc<DocFindResult>("find", "--text=" + term).matches.map((match) => match.file),
      ).toContain(file!);
    }
    const index = doc<DocShow>("show", "INDEX.md");
    expect(index.file).toBe("INDEX.md");
    expect(index.text).toBe(readFileSync(join(conventions, "INDEX.md"), "utf8"));
    expect(index.text).toContain("[CLI conventions](cli.md)");
    const outline = doc<DocOutline>("outline", "INDEX.md");
    expect(outline.file).toBe("INDEX.md");
    expect(outline.requirements).toEqual([]);
    expect(
      outline.headings.find((heading) => heading.slug === "contracts-and-documentation")?.level,
    ).toBe(2);
    const section = doc<DocShow>("show", "cli.md#read-only-document-exploration");
    expect(section.file).toBe("cli.md");
    expect(section.kind).toBe("heading");
    expect(section.text).toContain("## Read-only document exploration\n");
    const span = doc<DocShow>("show", "cli.md#read-only-document-exploration", "--span-only");
    const { text: _text, ...withoutText } = section;
    expect(span).toEqual(withoutText);
    const incoming = doc<DocRefsResult>("refs", "cli.md");
    expect(incoming.file).toBe("cli.md");
    expect(
      incoming.markdownLinks.some(
        (link) => link.file === "INDEX.md" && link.label === "CLI conventions",
      ),
    ).toBe(true);
    const indexRefs = doc<DocRefsResult>("refs", "INDEX.md");
    expect(indexRefs.markdownLinks.some((link) => link.file === "knowledge-evolution.md")).toBe(
      true,
    );
    expect(existsSync(join(conventions, ".git"))).toBe(false);
    expect(existsSync(join(cwd, ".git"))).toBe(false);
    expect(readFileSync(join(conventions, "INDEX.md"), "utf8")).toBe(index.text!);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const conventionHeader = "---\ndescription: Portable guidance.\nstatus: current\n---\n\n";

function withKnowledgeBase(
  verify: (root: string, dir: string, check: () => ReturnType<typeof run>) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), "vasco-conventions-"));
  try {
    const dir = join(root, "conventions");
    mkdirSync(dir);
    mkdirSync(join(root, "examples"));
    const check = () => run(root, ["bash", join(kit, "scripts/check-conventions.sh"), root]);
    // Model the wrapped knowledge base: no Git metadata or product sources.
    verify(root, dir, check);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("knowledge-base integrity gate detects broken/escaping links and private material", () => {
  withKnowledgeBase((root, dir, check) => {
    const page = join(dir, "INDEX.md");
    const writeIndex = (body: string) => writeFileSync(page, conventionHeader + body);
    writeFileSync(join(dir, "target (1).md"), conventionHeader + "# Target\n");
    writeIndex("[inline](<target (1).md#target>)\n\n[ref][id]\n\n[id]: <target (1).md>\n");
    expect(check().code).toBe(0);
    writeIndex("[ref][id]\n\n[id]: missing.md\n");
    const missing = check();
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("broken or escaping relative Markdown link");
    writeFileSync(join(root, "examples/target.md"), "# Elsewhere\n");
    writeIndex("[escape](../examples/target.md)\n");
    expect(check().code).toBe(1);
    writeIndex("![image](missing.png)\n");
    expect(check().code).toBe(1);
    symlinkSync(join(root, "examples/target.md"), join(dir, "linked.md"));
    writeIndex("[escape](linked.md)\n");
    expect(check().code).toBe(1);
    rmSync(join(dir, "linked.md"));
    writeIndex("Matrix workspace discovery");
    expect(check().err).toContain("private repository or fleet identifier");
    writeIndex("Private alias: CR-7\n");
    const privateMaterial = check();
    expect(privateMaterial.code).toBe(1);
    expect(privateMaterial.err).toContain("internal requirement alias");
  });
});

test("conventions require an index and transitive navigation through genuine Markdown links", () => {
  withKnowledgeBase((_root, dir, check) => {
    const page = join(dir, "INDEX.md");
    mkdirSync(join(dir, "topics"));
    writeFileSync(
      join(dir, "topics/INDEX.md"),
      conventionHeader + "[Topic](topic%20one.markdown)\n",
    );
    writeFileSync(
      join(dir, "topics/topic one.markdown"),
      conventionHeader + "[Parent](INDEX.md)\n",
    );
    const missingIndex = check();
    expect(missingIndex.code).toBe(1);
    expect(missingIndex.err).toContain("missing conventions/INDEX.md");

    // A cycle, a mention in metadata, an image, a fenced link and an unused
    // reference definition are not navigation from the canonical index.
    writeFileSync(
      page,
      '---\ndescription: "[Topics](topics/INDEX.md)"\n---\n\n' +
        "# Index\n\n![Image](topics/INDEX.md)\n\n" +
        "```md\n[Example](topics/INDEX.md)\n```\n\n[unused]: topics/INDEX.md\n",
    );
    const unreachable = check();
    expect(unreachable.code).toBe(1);
    expect(unreachable.err).toContain("conventions/topics/INDEX.md: Markdown file is unreachable");
    expect(unreachable.err).toContain(
      "conventions/topics/topic one.markdown: Markdown file is unreachable",
    );

    writeFileSync(page, conventionHeader + "[Topics][nav]\n\n[nav]: topics/INDEX.md\n");
    expect(check().code).toBe(0);
  });
});

test("conventions require YAML descriptions, valid statuses and plain text in the packaged tree", () => {
  withKnowledgeBase((_root, dir, check) => {
    const page = join(dir, "INDEX.md");
    const invalidMetadata = [
      "# No frontmatter\n",
      "---\ndescription: Not closed\n",
      "---\nstatus: current\n---\n",
      "---\ndescription: # Only a comment\n---\n",
      '---\ndescription: "  "\n---\n',
      "---\ndescription: [not, a, scalar]\n---\n",
      "---\ndescription:\n  key: value\n---\n",
      "---\ndescription: null\n---\n",
    ];
    for (const source of invalidMetadata) {
      writeFileSync(page, source);
      const result = check();
      expect(result.code).toBe(1);
      expect(result.err).toContain("description");
    }
    for (const status of ["obsolete", "null", "[current]", '""']) {
      writeFileSync(page, `---\ndescription: Good guidance.\nstatus: ${status}\n---\n`);
      const result = check();
      expect(result.code).toBe(1);
      expect(result.err).toContain("frontmatter status must be");
    }
    writeFileSync(page, "---\ndescription: >\n  Valid guidance.\n---\n");
    writeFileSync(join(dir, "notes.txt"), "Plain text needs no Markdown metadata.\n");
    expect(check().code).toBe(0);
    for (const [name, content] of [
      ["image.PNG", "Not even a textual placeholder."],
      ["embedded.txt", "text\0with NUL"],
      ["encoded.txt", new Uint8Array([0xff])],
    ] as const) {
      // Check nested files even when they are not linked from the index.
      const nested = join(dir, "assets");
      mkdirSync(nested, { recursive: true });
      const file = join(nested, name);
      writeFileSync(file, content);
      const result = check();
      expect(result.code).toBe(1);
      expect(result.err).toContain(name);
      expect(result.err).toContain("plain text");
      rmSync(file);
    }
    expect(check().code).toBe(0);
  });
});
