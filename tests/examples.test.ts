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
import type { DocOutline, DocShow, DocRefsResult } from "../src/doc/graph.ts";
import type { CheckSpecResult, SpecQueryResult } from "../src/spec/index.ts";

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
    const core = join(root, "projects/core");
    const app = join(root, "projects/app");
    const metadata = "specs/changes/chg-m3n4p5-check-core-interface/spec.ts";
    refreshDraft(app, metadata);
    for (const child of [core, app]) {
      initRepo(child);
      commit(child);
      expect(ok(child, "git", "rev-parse", "--show-toplevel").trim()).toBe(child);
    }
    commit(root);
    expect(ok(root, "git", "ls-files", "--", "projects/")).toBe("");
    const validation = cliJson<{ ok: boolean; projects: number; diagnostics: readonly object[] }>(
      root,
      "validate",
    );
    expect(validation.ok).toBe(true);
    expect(validation.projects).toBe(2);
    expect(validation.diagnostics).toEqual([]);
    checkSpecs(core);
    const checked = checkSpecs(app);
    expect(checked.index.changes.length).toBe(1);
    expect(checked.index.changes[0]?.meta.refs).toEqual(["core:adr-a1b2c3"]);
    ok(core, "bun", "test", "tests");
    ok(app, "bun", "test", "tests");

    // A real missing peer ADR must be an error, not an unchecked standalone ref.
    const path = join(app, metadata);
    writeFileSync(path, readFileSync(path, "utf8").replace("core:adr-a1b2c3", "core:adr-z9z9z9"));
    const missing = invoke(app, "spec", "check", "--strict", "--format=json");
    expect(missing.code).toBe(1);
    const result = JSON.parse(missing.out) as CheckSpecResult;
    expect(result.diagnostics.map((d) => d.code)).toContain("MISSING_SPEC_REF");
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
    expect(change?.deltas.length).toBe(1);
    expect(change?.deltas[0]?.operation).toBe("ADDED");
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
  readonly api_version: number;
  readonly features: readonly string[];
  readonly paths?: { readonly examples: string; readonly conventions: string };
}

test("API v3 discovers source examples independently of cwd and rejects the retired command", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-example-version-"));
  try {
    const version = cliJson<VersionInfo>(root, "version");
    expect(version.api_version).toBe(3);
    expect(version.features).toContain("spec-v1");
    expect(version.features).toContain("doc-graph-v1");
    expect(version.features).toContain("examples-v1");
    expect(version.features).toContain("legacy-toml");
    expect(version.features).not.toContain("legacy-toml-yaml");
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
      expect(info.api_version).toBe(3);
      expect(info.features).not.toContain("examples-v1");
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
    expect(present.features).toContain("examples-v1");
    expect(present.paths).toEqual({
      examples: join(bundle, "examples"),
      conventions: join(bundle, "conventions"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("knowledge-base integrity gate detects broken/escaping links and private material", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-conventions-"));
  try {
    const dir = join(root, "conventions");
    mkdirSync(dir);
    mkdirSync(join(root, "examples"));
    const page = join(dir, "README.md");
    const check = () => run(root, ["bash", join(kit, "scripts/check-conventions.sh"), root]);
    writeFileSync(join(dir, "target (1).md"), "# Target\n");
    writeFileSync(page, "[inline](<target (1).md#target>)\n\n[ref][id]\n\n[id]: <target (1).md>\n");
    expect(check().code).toBe(0);
    writeFileSync(page, "[ref][id]\n\n[id]: missing.md\n");
    const missing = check();
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("broken or escaping relative Markdown link");
    writeFileSync(join(root, "examples/target.md"), "# Elsewhere\n");
    writeFileSync(page, "[escape](../examples/target.md)\n");
    expect(check().code).toBe(1);
    writeFileSync(page, "![image](missing.png)\n");
    expect(check().code).toBe(1);
    symlinkSync(join(root, "examples/target.md"), join(dir, "linked.md"));
    writeFileSync(page, "[escape](linked.md)\n");
    expect(check().code).toBe(1);
    rmSync(join(dir, "linked.md"));
    writeFileSync(page, "Private alias: CR-7\n");
    const privateMaterial = check();
    expect(privateMaterial.code).toBe(1);
    expect(privateMaterial.err).toContain("internal requirement alias");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
