import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { formatDiagnosticsText } from "../src/dsl/diagnostics.ts";
import type { SpecConfig } from "../src/dsl/spec-contracts.ts";
import {
  auditSpecs,
  checkSpecs,
  evalBundle,
  indexSpecs,
  renderSpecChange,
  type ChangePackage,
  type EvalBundleResult,
  type SpecIndexResult,
  type SpecContextResult,
  type SpecBundle,
  type CloseSpecResult,
  type ClosePreview,
  type DropSpecResult,
  type SpecDiffResult,
} from "../src/spec/index.ts";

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

function initRepo(root: string): void {
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "Fixture Reviewer");
  git(root, "config", "user.email", "fixture@example.invalid");
  git(root, "config", "core.hooksPath", "/dev/null");
  git(root, "config", "commit.gpgSign", "false");
}

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text, "utf8");
}

function writeConfig(root: string, config: SpecConfig): void {
  write(
    root,
    "specs/vasco-spec.ts",
    `import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig(${JSON.stringify(config, null, 2)});\n`,
  );
}

async function readPipe(pipe: Bun.Subprocess["stdout"]): Promise<string> {
  if (typeof pipe !== "object" || pipe === null) throw new Error("Expected a pipe.");
  const reader = pipe.getReader();
  const decoder = new TextDecoder();
  let out = "";
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      out += decoder.decode(result.value, { stream: true });
    }
    return out + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

async function pipeCommand(root: string, cmd: string[], input?: string) {
  const child = Bun.spawn(cmd, {
    cwd: root,
    env,
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  // Give the child time to fill the OS pipe before consuming its output.
  await new Promise<void>((done) => setTimeout(done, 50));
  const [code, out, err] = await Promise.all([
    child.exited,
    readPipe(child.stdout),
    readPipe(child.stderr),
  ]);
  return { code, out, err };
}

// Independent expectation for the fixture's JSON: all structured fields,
// including maps with area names like "text", survive the CLI projection.
function metadataOnly(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, fieldValue: unknown) =>
      typeof fieldValue === "string" && ["text", "metadataText", "markdown", "body"].includes(key)
        ? undefined
        : fieldValue,
    ),
  );
}

function expectCompactTable(out: string, ...fields: string[]): void {
  expect(out.length < 4096).toBe(true);
  expect(out).not.toMatch(/[ \t]+$/m);
  expect(out).not.toMatch(/[\t\r]/);
  expect(out).not.toContain("SOURCE_SENTINEL");
  expect(out).not.toContain('"metadataText":');
  expect(out).not.toContain('"requirements":');
  for (const field of fields) expect(out).toContain(field);
}

function expectChangeJson(root: string, args: string[], includeText: boolean): ChangePackage {
  const response = JSON.parse(
    ok(root, ...args, "--format=json", ...(includeText ? ["--include-text"] : [])),
  ) as Pick<ChangePackage, "meta">;
  const full = indexSpecs(root).index.changes.find((change) => change.meta.id === response.meta.id);
  if (!full) throw new Error("Expected a persisted change.");
  expect(response as unknown).toEqual(includeText ? full : metadataOnly(full));
  return full;
}

test("spec CLI help, pure bundle and argument diagnostics outside Git", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-cli-"));
  try {
    const help = ok(root, "new", "--help");
    for (const phrase of [
      "feature, bug, architecture, ops, other",
      "specs/vasco-spec.ts",
      "--target=specs/",
      "--ref=adr-a1b2c3",
    ])
      expect(help).toContain(phrase);
    expect(ok(root, "close", "--help")).toContain("AMBIGUOUS_DELTA_TARGET");
    const version = invoke(root, ["version", "--format=json"]);
    expect(Object.hasOwn(JSON.parse(version.out), "api_version")).toBe(false);
    expect(JSON.parse(version.out).features).toContain("spec");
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
    for (const sub of [
      "new",
      "delta-init",
      "index",
      "context",
      "approve",
      "amend",
      "check",
      "audit",
    ]) {
      expect(ok(root, sub, "--help")).toContain("--include-text");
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
    expect(invoke(root, ["spec", "close", "chg-abc123", "--dry-run", "--no-apply"]).code).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec CLI repository lifecycle and archive trailers", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-cli-"));
  try {
    initRepo(root);
    expectCompactTable(
      ok(root, "init"),
      "Created paths",
      "specs/changes/.gitkeep",
      "specs/vasco-spec.ts",
    );
    ok(root, "init");
    const target = "specs/domains/behavior.md";
    writeFileSync(
      join(root, target),
      "# Behavior\n\n### req-ab12cd (CR-13): Stable behavior\nOld contract.\n",
    );
    git(root, "add", "-A");
    git(root, "commit", "-m", "Seed", "-m", "Vasco-Editorial: adoption");
    const base = git(root, "rev-parse", "HEAD");
    expectCompactTable(
      ok(
        root,
        "new",
        "delta",
        "--kind=feature",
        "--title=New behavior",
        "--area=ui",
        "--area=core",
        "--target=" + target,
      ),
      "id",
      "kind",
      "state",
      "dir",
      "digest",
      "areas",
      "targets",
    );
    const index = JSON.parse(ok(root, "index", "--json", "--include-text")) as SpecIndexResult;
    const bad = invoke(root, ["spec", "new", "oops", "--kind=bugfix"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('"bugfix". Accepted kinds: feature, bug, architecture, ops, other');
    const refs = invoke(root, [
      "spec",
      "new",
      "oops",
      "--kind=bug",
      "--ref=specs/a.md",
      "--ref=docs/b.md",
    ]);
    expect(refs.code).toBe(1);
    expect(refs.err.match(/INVALID_SPEC_FIELD/g)?.length).toBe(1);
    for (const phrase of ["IDs", "specs/a.md", "docs/b.md", "--target", "spec.md"])
      expect(refs.err).toContain(phrase);
    const draft = index.index.changes[0]!;
    const id = draft.meta.id;
    expect(draft.meta.title).toBe("New behavior");
    expect(draft.meta.areas).toEqual(["ui", "core"]);
    expect(ok(root, "index", "--format=table")).toContain(id);
    expect(ok(root, "context", target, "--format=json")).toContain(id);
    expect(ok(root, "query", "CR-13", "--json")).toContain("req-ab12cd");
    expectCompactTable(ok(root, "delta-init", id, "req-ab12cd"), id, draft.dir, "digest");
    const file = join(root, draft.markdownPath);
    writeFileSync(file, readFileSync(file, "utf8").replace("Old contract.", "New contract."));
    const status = () =>
      JSON.parse(ok(root, "status", "--base=" + base, "--json")) as Pick<
        EvalBundleResult,
        "status" | "digests"
      >;
    const digest = status().digests[id]!;
    expect(status().status[0]?.state).toBe("Draft");
    expect(invoke(root, ["spec", "approve", id, "--digest=wrong"]).err).toContain(
      "APPROVAL_DIGEST_MISMATCH",
    );
    expectCompactTable(
      ok(root, "approve", id, "--digest=" + digest, "--by=Fixture Reviewer"),
      id,
      "Approved",
      digest,
    );
    expect(status().status[0]?.state).toBe("Approved");
    expectCompactTable(ok(root, "amend", id, "--reason=Fixture revision"), id, "Amended");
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
    expectCompactTable(ok(root, "history", id), id, checkpoint, closed.trailer, target);
    expectCompactTable(ok(root, "check-diff", base + "..HEAD"), "ok", "true", "checkedCommits");
    expect(invoke(root, ["spec", "check-diff", "bad", "--json"]).code).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("table cells normalize line breaks and tabs before measuring widths and never pad the last column", () => {
  const headers = ["first\nheader", "last\tcolumn"];
  const rows = [
    ["wide\r\n\tcell", "long\n\tlast   "],
    ["two  spaces", "preserved"],
    ["short", "x"],
    ["empty", ""],
  ];
  const script = `import { printTable } from ${JSON.stringify(resolve("src/cli/output.ts"))};
printTable("Test", ${JSON.stringify(headers)}, ${JSON.stringify(rows)});
printTable("Empty last column", ["id", ""], [["a", ""]]);`;
  const result = Bun.spawnSync(["bun", "-e", script], { env, stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  const out = result.stdout.toString();
  expectCompactTable(
    out,
    "first header",
    "last column",
    "wide cell",
    "long last",
    "short",
    "two  spaces",
  );
  const [first, second] = out.split("Empty last column\n");
  expect(first?.trimEnd().split("\n").length).toBe(7);
  expect(first).toMatch(/short +x\nempty\n$/);
  expect(second).toBe("id\n--\na\n");
});

test("spec CLI defaults to metadata-only JSON, supports full source on demand and renders compact tables", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-output-"));
  try {
    initRepo(root);
    ok(root, "init");
    const target = "specs/domains/behavior.md";
    const body = "SOURCE_SENTINEL " + "normative prose ".repeat(4096);
    const living =
      "# Behavior\t overview\n\n" +
      "### req-ab12cd (CR-13): Stable behavior\n" +
      body +
      "\n- Verified-by: manual:Inspect the receipt\n\n" +
      "### req-123456: Second behavior\nOther content.\n";
    write(root, target, living);
    writeConfig(root, {
      version: 1,
      areas: {
        text: { paths: ["src/**"], specs: [target] },
        body: { paths: ["lib/**"], specs: [target] },
      },
    });
    git(root, "add", "-A");
    git(root, "commit", "-m", "Seed", "-m", "Vasco-Editorial: adoption");
    const base = git(root, "rev-parse", "HEAD");

    const draft = expectChangeJson(
      root,
      ["new", "draft", "--kind=bug", "--area=text", "--target=" + target],
      false,
    );
    expect(draft.meta.refs).toBe(undefined);
    expect(draft.metadataText).toContain("\n  version: 1,\n");
    expect(draft.metadataText).not.toMatch(/^ +refs:/m);
    const extra = expectChangeJson(
      root,
      ["new", "extra", "--kind=other", "--ref=" + draft.meta.id],
      true,
    );
    expect(extra.meta.refs).toEqual([draft.meta.id]);
    const id = draft.meta.id;
    const initialized = expectChangeJson(root, ["delta-init", id, "req-ab12cd"], false);
    expect(initialized.deltas[0]?.body).toContain("SOURCE_SENTINEL");
    const fullInit = expectChangeJson(root, ["delta-init", id, "req-123456"], true);
    expect(fullInit.deltas.length).toBe(2);
    const approve = ["approve", id, "--digest=" + fullInit.digest, "--by=Fixture Reviewer"];
    expect(expectChangeJson(root, approve, false).state).toBe("Approved");
    expect(expectChangeJson(root, ["amend", id, "--reason=First revision"], false).state).toBe(
      "Amended",
    );
    expect(expectChangeJson(root, approve, true).state).toBe("Approved");
    expect(expectChangeJson(root, ["amend", id, "--reason=Second revision"], true).state).toBe(
      "Amended",
    );

    for (const args of [
      ["index"],
      ["context", target],
      ["status"],
      ["check", "--base=" + base],
      ["audit"],
    ]) {
      const compact = ok(root, ...args, "--json");
      const full = ok(root, ...args, "--format=json", "--include-text");
      expect(full).toContain("SOURCE_SENTINEL");
      expect(full.length).toBeGreaterThan(64 * 1024);
      expect(compact.length < 16 * 1024).toBe(true);
      expect(compact).not.toContain("SOURCE_SENTINEL");
      expect(JSON.parse(compact) as unknown).toEqual(metadataOnly(JSON.parse(full)));
      expect(
        JSON.parse(ok(root, ...args, "--format=json", "--include-text=false")) as unknown,
      ).toEqual(JSON.parse(compact));
    }

    expectCompactTable(
      ok(root, "index"),
      "Living Specs",
      "Active Changes",
      "requirements",
      "lines",
      "Behavior overview",
      id,
    );
    expectCompactTable(
      ok(root, "context", target),
      "areas",
      "Living Specs",
      "Active Changes",
      target,
      id,
    );
    expectCompactTable(
      ok(root, "query", "Behavior"),
      "Matches",
      "kind",
      "id",
      "path",
      "title",
      "areas",
      "req-ab12cd",
    );
    expectCompactTable(
      ok(root, "status"),
      "Active Changes",
      "kind",
      "state",
      "digest",
      "title",
      id,
    );
    expectCompactTable(
      ok(root, "check"),
      "ok",
      "livingSpecs",
      "changes",
      "errors",
      "warnings",
      "fixedAnchors",
    );
    const audit = invoke(root, ["spec", "audit"]);
    expect(audit.code).toBe(0);
    expectCompactTable(
      audit.out,
      "ok",
      "livingSpecs",
      "changes",
      "errors",
      "warnings",
      "fixedAnchors",
    );
    expect(audit.err).toContain("AUDIT_MANUAL_ANCHOR");

    // Close and history summaries stay compact while the archived snapshot
    // remains available in full on demand.
    expect(
      expectChangeJson(
        root,
        ["approve", extra.meta.id, "--digest=" + extra.digest, "--by=Fixture Reviewer"],
        false,
      ).state,
    ).toBe("Approved");
    git(root, "add", "-A");
    git(root, "commit", "-m", "Checkpoint");
    const checkpoint = git(root, "rev-parse", "HEAD");
    const trailer = "Vasco-Closed: " + extra.meta.id;
    expectCompactTable(
      ok(root, "close", extra.meta.id),
      extra.meta.id,
      checkpoint,
      "appliedPaths",
      trailer,
    );
    git(root, "commit", "-m", "Close", "-m", trailer);
    expectCompactTable(ok(root, "history", extra.meta.id), extra.meta.id, checkpoint, trailer);
    const history = JSON.parse(ok(root, "history", extra.meta.id, "--json", "--include-text"));
    expect(history.change.text).toBe(extra.text);
    expect(JSON.parse(ok(root, "history", extra.meta.id, "--json")) as unknown).toEqual(
      metadataOnly(history),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec check and eval-bundle drain complete large JSON via real pipes, including early-closing readers", async () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-pipe-"));
  try {
    initRepo(root);
    const files: Record<string, string> = {};
    const docCount = 20;
    const reqCount = 20;
    for (let doc = 0; doc < docCount; doc++) {
      const path = `specs/domains/module-${doc.toString().padStart(2, "0")}.md`;
      const blocks = Array.from({ length: reqCount }, (_, req) => {
        const n = doc * reqCount + req;
        return (
          `### req-${n.toString(16).padStart(6, "0")} (CR-${n}): Requirement ${n}\n` +
          "A complete normative contract for the pipe regression. ".repeat(4) +
          "\n- Verified-by: manual:Inspect the integration receipt\n"
        );
      });
      files[path] = `# Module ${doc}\n\n` + blocks.join("\n");
    }
    const dir = "specs/changes/chg-ab12cd-pipe";
    const markdownPath = dir + "/spec.md";
    const created = new Date().toISOString();
    files[markdownPath] =
      "# Pipe change\n\n## Delta\n\n### ADDED req-abcdef: Additional contract\n" +
      "Relocated verification.\n- Verified-by: test:src/old.rs::pipe_works\n";
    files[dir + "/spec.ts"] = renderSpecChange({
      version: 1,
      id: "chg-ab12cd",
      title: "Pipe change",
      kind: "feature",
      areas: ["domains"],
      targets: ["specs/domains/module-00.md"],
      created,
    });
    files["src/new.rs"] = "#[test] fn pipe_works() {}\n";
    for (const [path, content] of Object.entries(files)) write(root, path, content);
    const bundle: SpecBundle = {
      files,
      headFiles: {},
      now: created,
      touchedPaths: [markdownPath],
      blobOids: { [markdownPath]: git(root, "hash-object", markdownPath) },
    };

    const shell = (script: string) =>
      pipeCommand(root, ["bash", "-o", "pipefail", "-e", "-c", script, "vasco-pipe", entry, root]);
    const check = await pipeCommand(root, [
      "bun",
      entry,
      "--root",
      root,
      "spec",
      "check",
      "--json",
    ]);
    expect(check.code).toBe(0);
    expect(check.err).toBe("");
    expect(check.out.length).toBeGreaterThan(64 * 1024);
    const expectedCheck = await checkSpecs(root);
    expect(expectedCheck.anchorFixes.length).toBe(1);
    expect(expectedCheck.index.livingSpecs.flatMap((spec) => spec.requirements).length).toBe(
      docCount * reqCount,
    );
    expect(JSON.parse(check.out) as unknown).toEqual(metadataOnly(expectedCheck));

    const machine = await pipeCommand(
      root,
      ["bun", entry, "spec", "eval-bundle", "--stdin"],
      JSON.stringify(bundle),
    );
    expect(machine.code).toBe(0);
    expect(machine.err).toBe("");
    expect(machine.out.length).toBeGreaterThan(64 * 1024);
    const full = JSON.parse(machine.out) as EvalBundleResult;
    expect(full).toEqual(evalBundle(bundle));
    expect(Object.keys(full).toSorted()).toEqual([
      "anchorFixes",
      "diagnostics",
      "digests",
      "index",
      "status",
    ]);
    expect(full.index.changes[0]?.text).toBe(files[markdownPath]);
    expect(full.index.changes[0]?.metadataText).toBe(files[dir + "/spec.ts"]);
    expect(full.index.changes[0]?.deltas[0]?.body).toContain("Relocated verification.");
    expect(full.index.livingSpecs[0]?.requirements[0]?.markdown).toContain(
      "complete normative contract",
    );
    expect(full.status[0]?.blobOid).toBe(bundle.blobOids?.[markdownPath]);
    expect(full.status[0]?.touched).toBe(true);
    expect(full.anchorFixes).toEqual(expectedCheck.anchorFixes);

    const substitution = await shell(
      'out="$(bun "$1" --root "$2" spec check --json)"; printf "%s\\n" "$out"',
    );
    expect(substitution.code).toBe(0);
    expect(substitution.out).toBe(check.out);
    const earlyClose = await shell('bun "$1" --root "$2" spec check --json | head -c 1');
    expect(earlyClose).toEqual({ code: 0, out: "{", err: "" });
    const earlyStrict = await shell('bun "$1" --root "$2" spec check --strict --json | head -c 1');
    expect(earlyStrict).toEqual({ code: 1, out: "{", err: "" });

    // Audit writes substantial diagnostic output to stderr separately.
    const audit = await pipeCommand(root, ["bun", entry, "--root", root, "spec", "audit"]);
    expect(audit.code).toBe(0);
    expect(audit.err.length).toBeGreaterThan(64 * 1024);
    expect(audit.err).toBe(formatDiagnosticsText((await auditSpecs(root)).diagnostics) + "\n");
    const earlyStderr = await shell('bun "$1" --root "$2" spec audit 2>&1 >/dev/null | head -c 1');
    expect(earlyStderr).toEqual({ code: 0, out: "[", err: "" });

    const fixed = await pipeCommand(root, [
      "bun",
      entry,
      "--root",
      root,
      "spec",
      "check",
      "--strict",
      "--fix-anchors",
      "--json",
    ]);
    expect(fixed.code).toBe(0);
    expect(JSON.parse(fixed.out).anchorFixes).toEqual([]);
    expect(JSON.parse(fixed.out).fixedAnchors).toEqual(expectedCheck.anchorFixes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec context CLI keeps shared specs and shared-target changes without sibling area leakage", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-context-"));
  try {
    initRepo(root);
    const shared = "specs/architecture/shared-crate-boundaries.md";
    const storage = "specs/domains/storage.md";
    const cloud = "specs/domains/cloud.md";
    writeConfig(root, {
      version: 1,
      areas: {
        "storage-primitives": { paths: ["crates/storage-primitives/**"], specs: [storage, shared] },
        "cf-data-plane": { paths: ["crates/cf-data-plane/**"], specs: [cloud, shared] },
      },
    });
    write(root, shared, "# Shared crate boundaries\n");
    write(root, storage, "# Storage\n");
    write(root, cloud, "# CF data plane\n");
    const storageChange = expectChangeJson(
      root,
      ["new", "storage", "--kind=bug", "--area=storage-primitives", "--target=" + storage],
      false,
    );
    const sibling = expectChangeJson(
      root,
      ["new", "cloud", "--kind=bug", "--area=cf-data-plane", "--target=" + cloud],
      false,
    );
    const sharedChange = expectChangeJson(
      root,
      ["new", "shared", "--kind=bug", "--area=cf-data-plane", "--target=" + shared],
      false,
    );
    const args = ["context", "crates/storage-primitives/src/lib.rs"];
    const contextual = JSON.parse(
      ok(root, ...args, "--json", "--include-text"),
    ) as SpecContextResult;
    expect(contextual.areas).toEqual(["storage-primitives"]);
    expect(contextual.livingSpecs.map((spec) => spec.path)).toEqual([shared, storage]);
    expect(contextual.changes.map((change) => change.meta.id).toSorted()).toEqual(
      [storageChange.meta.id, sharedChange.meta.id].toSorted(),
    );
    const table = ok(root, ...args);
    expectCompactTable(
      table,
      "storage-primitives",
      shared,
      storageChange.meta.id,
      sharedChange.meta.id,
    );
    expect(table).not.toContain("cf-data-plane");
    expect(table).not.toContain(sibling.meta.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec check CLI reports missing area spec warnings, fails strict mode and clears on existence or a target", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-area-"));
  try {
    initRepo(root);
    const target = "specs/domains/missing.md";
    writeConfig(root, {
      version: 1,
      areas: { core: { paths: ["src/**"], specs: [target] } },
    });
    const warning = invoke(root, ["spec", "check", "--json"]);
    expect(warning.code).toBe(0);
    expect(JSON.parse(warning.out).ok).toBe(true);
    expect(JSON.parse(warning.out).diagnostics[0]).toEqual({
      code: "MISSING_AREA_SPEC",
      severity: "warning",
      file: "specs/vasco-spec.ts",
      field: "areas.core.specs",
      message: `Area "core" references missing Living Spec "${target}".`,
      fix: "Create the Living Spec, target it from an active change, or fix the path in specs/vasco-spec.ts.",
    });
    const strict = invoke(root, ["spec", "check", "--strict", "--json"]);
    expect(strict.code).toBe(1);
    expect(JSON.parse(strict.out).ok).toBe(false);
    const table = invoke(root, ["spec", "check"]);
    expect(table.code).toBe(0);
    expectCompactTable(table.out, "ok", "true", "warnings");
    expect(table.err).toContain("MISSING_AREA_SPEC");
    write(root, target, "# Living contract\n");
    expect(JSON.parse(ok(root, "check", "--strict", "--json")).diagnostics).toEqual([]);
    rmSync(join(root, target));
    expectChangeJson(
      root,
      ["new", "future", "--kind=feature", "--area=core", "--target=" + target],
      false,
    );
    expect(JSON.parse(ok(root, "check", "--strict", "--json")).diagnostics).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("explicit workspace selection from isolated worktrees, flags and invalid roots", () => {
  const parent = mkdtempSync(join(tmpdir(), "vasco-explicit-workspace-"));
  try {
    const workspace = join(parent, "workspace");
    const isolated = join(parent, "isolated");
    mkdirSync(workspace);
    initRepo(workspace);
    write(
      workspace,
      "vasco.config.ts",
      `import { defineWorkspace } from "vasco/dsl";
export default defineWorkspace({
  version: 1,
  name: "workspace",
  runtimes: ["codex"],
  projects: {
    peer: { source: "clone", repo: "https://example.invalid/org/peer.git", description: "Peer repo." },
  },
});
`,
    );
    write(
      workspace,
      ".gitignore",
      "# vasco:managed-clones:start\n/peer\n# vasco:managed-clones:end\n",
    );
    const peer = join(workspace, "peer");
    mkdirSync(peer, { recursive: true });
    initRepo(peer);
    write(peer, "specs/decisions/adr-abc123-choice.md", "# Decision\n");
    git(peer, "add", "-A");
    git(peer, "commit", "-m", "Decision");
    git(workspace, "add", "-A");
    git(workspace, "commit", "-m", "Workspace");
    // A genuinely isolated linked worktree, not a registered direct child.
    git(peer, "worktree", "add", "-b", "isolated", isolated);
    writeConfig(isolated, {
      version: 1,
      kinds: { experiment: { template: "template.md", requireApproval: false } },
    });
    write(isolated, "template.md", "# {{title}}\n");
    const change = JSON.parse(
      ok(isolated, "new", "reference", "--kind=experiment", "--ref=peer:adr-abc123", "--json"),
    ) as ChangePackage;
    git(isolated, "add", "-A");
    git(isolated, "commit", "-m", "Checkpoint");
    const invokeHere = (...args: string[]) => {
      const result = Bun.spawnSync(["bun", entry, ...args], {
        cwd: isolated,
        env: { ...env, VASCO_ROOT: workspace },
        stdout: "pipe",
        stderr: "pipe",
      });
      return {
        code: result.exitCode,
        out: result.stdout.toString(),
        err: result.stderr.toString(),
      };
    };
    const unchecked = JSON.parse(invokeHere("spec", "status", "--json").out) as EvalBundleResult;
    expect(unchecked.status[0]?.refStates).toEqual([
      { ref: "peer:adr-abc123", state: "unchecked" },
    ]);
    const peerIndex = readFileSync(join(peer, ".git/index"));
    const peerConfig = readFileSync(join(peer, ".git/config"));
    const workspaceIndex = readFileSync(join(workspace, ".git/index"));
    for (const args of [
      ["spec", "status", "--workspace", "../workspace"],
      ["spec", "check", "--workspace=../workspace"],
    ]) {
      for (const full of [false, true]) {
        const result = invokeHere(...args, "--json", ...(full ? ["--include-text"] : []));
        expect(result.code).toBe(0);
        const evaluated = JSON.parse(result.out) as EvalBundleResult;
        expect(evaluated.status[0]?.refStates).toEqual([
          { ref: "peer:adr-abc123", state: "resolved_adr" },
        ]);
        expect(evaluated.status[0]?.digest).toBe(change.digest);
      }
    }
    expect(invokeHere("spec", "status", "--workspace=../workspace").out).toContain(
      "Cross-repo references",
    );
    expect(invokeHere("check", "--only=spec", "--strict", "--workspace=../workspace").code).toBe(0);
    expect(invokeHere("check", "--only=spec", "--strict").code).toBe(1);
    expect(
      invokeHere("check", "--only=spec", "--strict", "--allow-warning=CROSS_REPO_REF_UNCHECKED")
        .code,
    ).toBe(0);
    const close = invokeHere(
      "spec",
      "close",
      change.meta.id,
      "--workspace",
      "../workspace",
      "--json",
    );
    expect(close.code).toBe(0);
    expect(Object.keys(JSON.parse(close.out))).toEqual([
      "id",
      "trailer",
      "checkpointCommit",
      "appliedPaths",
    ]);
    expect(readFileSync(join(peer, ".git/index"))).toEqual(peerIndex);
    expect(readFileSync(join(peer, ".git/config"))).toEqual(peerConfig);
    expect(readFileSync(join(workspace, ".git/index"))).toEqual(workspaceIndex);
    for (const args of [
      ["spec", "status"],
      ["spec", "check"],
      ["spec", "close", change.meta.id],
      ["check", "--only=fmt"],
    ]) {
      for (const value of ["../missing", "../workspace/peer", "."])
        expect(invokeHere(...args, "--workspace=" + value).code).toBe(1);
      for (const extra of [["--workspace="], ["--workspace"], ["--workspace", "--help-invalid"]])
        expect(invokeHere(...args, ...extra).code).toBe(2);
    }
    write(workspace, "vasco.config.ts", "invalid");
    expect(invokeHere("check", "--only=fmt", "--workspace=../workspace").code).toBe(1);
    expect(invokeHere("spec", "status", "--workspace=../workspace").code).toBe(1);
    expect(invokeHere("spec", "history", change.meta.id, "--workspace=../workspace").code).toBe(2);
    expect(invokeHere("spec", "check", "--allow-open-refs").code).toBe(2);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("spec skill scope routing is exact and child-first", () => {
  const skill = readFileSync("plugins/vasco-spec/skills/spec/SKILL.md", "utf8");
  expect(skill).toContain(
    [
      "## Scope routing (single-repo vs cross-repo)",
      "- Single-repo work MUST live solely in the owning child repo's `specs/`.",
      "- Work spanning two or more repos uses one umbrella change in the workspace",
      '  root with `refs: ["repo-a:chg-...", "repo-b:chg-..."]`.',
      "- Each child owns its implementation change, linking back with",
      '  `refs: ["<workspace>:chg-..."]`; close children before the umbrella.',
      "- From isolated worktrees, use explicit `--workspace <dir>` for peer lookup.",
    ].join("\n"),
  );
});

test("spec check warning allowances validate known codes and preserve warning severity", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-warning-"));
  try {
    initRepo(root);
    writeConfig(root, {
      version: 1,
      areas: { behavior: { paths: ["src/**"], specs: ["specs/domains/missing.md"] } },
    });
    const run = (...args: string[]) => invoke(root, ["spec", "check", "--format=json", ...args]);
    for (const value of ["", "bad", "*", "STALE_CHANGE,MISSING_AREA_SPEC", "UNKNOWN"])
      expect(run("--allow-warning=" + value).code).toBe(2);
    expect(run("--allow-warning=STALE_CHANGE").code).toBe(0);
    const strict = run("--strict", "--allow-warning=STALE_CHANGE");
    expect(strict.code).toBe(1);
    const allowed = run(
      "--strict",
      "--allow-warning=MISSING_AREA_SPEC",
      "--allow-warning",
      "MISSING_AREA_SPEC",
    );
    expect(allowed.code).toBe(0);
    expect(JSON.parse(allowed.out).diagnostics).toEqual(JSON.parse(strict.out).diagnostics);
    expect(JSON.parse(allowed.out).diagnostics[0].severity).toBe("warning");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("live audit prints informational area inventory in JSON and human output", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-audit-"));
  try {
    initRepo(root);
    writeConfig(root, {
      version: 1,
      areas: {
        a: { paths: ["src/**"], specs: ["specs/domains/behavior.md"] },
        b: { paths: ["src/*.ts"], specs: ["specs/domains/behavior.md"] },
      },
    });
    write(root, "specs/domains/behavior.md", "# Behavior\n");
    write(root, "src/a.ts", "");
    write(root, "build.txt", "");
    git(root, "add", ".");
    git(root, "commit", "-m", "Inventory");
    const result = invoke(root, ["spec", "audit", "--format=json"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out);
    expect(parsed.overlappingFiles).toEqual([{ file: "src/a.ts", areas: ["a", "b"] }]);
    expect(parsed.uncoveredAreas).toEqual([{ directory: ".", fileCount: 1 }]);
    expect(parsed.uncoveredSummary).toEqual({ totalFiles: 1, totalDirectories: 1 });
    expect(parsed.diagnostics).toEqual([]);
    const human = invoke(root, ["spec", "audit"]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("src/a.ts: a, b");
    expect(human.out).toContain("Uncovered files: 1 in 1 directories");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compact status preserves digests and selects one active change", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-compact-"));
  try {
    initRepo(root);
    for (let i = 0; i < 44; i++) write(root, `specs/domains/file-${i}.md`, "# Contract\n");
    expect(JSON.parse(ok(root, "status", "--summary", "--json"))).toEqual({
      status: [],
      diagnostics: [],
    });
    const first = expectChangeJson(
      root,
      ["new", "first", "--kind=bug", "--ref=peer:adr-abc123"],
      false,
    );
    ok(root, "new", "second", "--kind=bug");
    const ordinary = JSON.parse(ok(root, "status", "--json")) as EvalBundleResult;
    expect(ordinary.index.livingSpecs.length).toBe(44);
    expect(ordinary.status.length).toBe(2);
    expect(JSON.parse(ok(root, "status", "--summary", "--format=json"))).toEqual({
      status: ordinary.status,
      diagnostics: ordinary.diagnostics,
    });
    const row = ordinary.status.find((change) => change.id === first.meta.id);
    expect(row?.digest).toBe(first.digest);
    expect(row?.refStates).toEqual([{ ref: "peer:adr-abc123", state: "unchecked" }]);
    expect(JSON.parse(ok(root, "status", first.meta.id, "--json"))).toEqual({
      status: [row],
      diagnostics: ordinary.diagnostics,
    });
    for (const id of ["missing", "chg-000000"]) {
      const missing = invoke(root, ["spec", "status", id, "--json"]);
      expect(missing.code).toBe(1);
      expect(JSON.parse(missing.out)[0].code).toBe("CHANGE_NOT_FOUND");
    }
    for (const args of [
      [first.meta.id],
      [first.meta.id, "--summary", "--json"],
      ["--summary", "--json", "--include-text"],
      ["a", "b", "--json"],
    ])
      expect(invoke(root, ["spec", "status", ...args]).code).toBe(2);
    write(root, "specs/domains/bad.md", "### req-abc123: Bad\n- Verified-by: test:lost\n");
    const selected = invoke(root, ["spec", "status", first.meta.id, "--json"]);
    expect(selected.code).toBe(1);
    expect(JSON.parse(selected.out).diagnostics).toEqual(
      JSON.parse(invoke(root, ["spec", "status", "--json"]).out).diagnostics,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("diagnostics only preserves check decisions and validates before repair", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-compact-"));
  try {
    initRepo(root);
    const file = "specs/domains/test.md";
    const original = "### req-ab12cd: Verify\n- Verified-by: test:old.rs::works\n";
    write(root, file, original);
    write(root, "src/new.rs", "#[test] fn works() {}");
    git(root, "add", ".");
    git(root, "commit", "-m", "Seed");
    const check = (...args: string[]) => invoke(root, ["spec", "check", "--strict", ...args]);
    for (const flags of [[], ["--allow-warning=RELOCATED_TEST_ANCHOR"]]) {
      const full = check("--json", ...flags);
      const { ok: passed, diagnostics, anchorFixes, fixedAnchors } = JSON.parse(full.out);
      const result = check("--format=json", "--diagnostics-only", ...flags);
      expect(result.code).toBe(full.code);
      expect(result.code).toBe(flags.length ? 0 : 1);
      expect(JSON.parse(result.out)).toEqual({
        ok: passed,
        diagnostics,
        anchorFixes,
        fixedAnchors,
      });
    }
    for (const flags of [
      ["--diagnostics-only"],
      ["--diagnostics-only", "--json", "--include-text"],
      ["--json", "--summary"],
    ]) {
      expect(check("--fix-anchors", ...flags).code).toBe(2);
      expect(readFileSync(join(root, file), "utf8")).toBe(original);
    }
    const fixed = check("--fix-anchors", "--json", "--diagnostics-only");
    expect(fixed.code).toBe(0);
    expect(JSON.parse(fixed.out).fixedAnchors.length).toBe(1);
    expect(JSON.parse(fixed.out).diagnostics).toEqual([]);
    expect(readFileSync(join(root, file), "utf8")).toBe(original.replace("old.rs", "src/new.rs"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function bytes(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}

test("audit summary preserves coverage and signed headroom without wire drift", async () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-compact-"));
  try {
    const bundle = { files: { "specs/domains/a.md": "# A\n" } };

    expect(invoke(root, ["spec", "eval-bundle", "--stdin"], JSON.stringify(bundle)).out).toBe(
      bytes(evalBundle(bundle)),
    );
    initRepo(root);
    const path = "specs/domains/a.md";
    write(root, path, "# A\n");
    const summary = () => JSON.parse(ok(root, "audit", "--summary", "--json"));
    expect(summary()).toEqual({
      diagnostics: [],
      headroom: [{ path, remainingLines: 299, remainingReqs: 25 }],
    });
    const full = await auditSpecs(root);
    expect(ok(root, "audit", "--json", "--include-text")).toBe(bytes(full));
    expect(ok(root, "audit", "--json")).toBe(
      bytes({
        evaluation: {
          index: {
            config: { version: 1 },
            livingSpecs: [
              { path, title: "A", areas: ["domains"], lineCount: 1, anchors: [], requirements: [] },
            ],
            changes: [],
          },
          status: [],
          diagnostics: [],
          digests: {},
          anchorFixes: [],
        },
        diagnostics: [],
      }),
    );
    const area = { paths: ["src/**"], specs: [path] };
    writeConfig(root, {
      version: 1,
      areas: { a: area, b: area },
      bloatLimits: { maxLines: 2, maxReqs: 1 },
    });
    for (let i = 0; i < 101; i++) {
      write(root, `src/${i}.ts`, "");
      write(root, `group-${i}/file.ts`, "");
    }
    git(root, "add", ".");
    for (const n of [0, 1, 2]) {
      write(
        root,
        path,
        "# A\n" + ["### req-abc123: One\n", "### req-abc124: Two\n"].slice(0, n).join(""),
      );
      const { evaluation, ...coverage } = JSON.parse(ok(root, "audit", "--format=json"));
      expect(evaluation.index.livingSpecs.length).toBe(1);
      expect(coverage.overlappingFiles.length).toBe(100);
      expect(coverage.uncoveredAreas.length).toBe(100);
      expect(coverage.uncoveredSummary.totalFiles).toBe(101);
      expect(summary()).toEqual({
        ...coverage,
        headroom: [{ path, remainingLines: 1 - n, remainingReqs: 1 - n }],
      });
    }
    expect(invoke(root, ["spec", "audit", "--summary"]).code).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("close dry run separates destination links renamed anchors and bloat from blockers", async () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-preview-"));
  try {
    initRepo(root);
    const target = "specs/domains/live.md";
    const tests = [1, 2, 3, 4];
    const declarations = (prefix: string) =>
      tests.map((n) => `test("${prefix}${n}",()=>{});\n`).join("");
    const anchors = tests.map((n) => `- Verified-by: test:proof.test.ts::old${n}\n`).join("");
    writeConfig(root, { version: 1, bloatLimits: { maxLines: 10, maxReqs: 2 } });
    write(
      root,
      target,
      `# Live\n### req-123456: Old\n${anchors}\n### req-234567: Retained\n- Verified-by: test:proof.test.ts::keep\n`,
    );
    write(root, "proof.test.ts", declarations("old") + 'test("keep",()=>{});\n');
    write(root, "README.md", "[unrelated](missing.md)\n");
    git(root, "add", ".");
    git(root, "commit", "-m", "Seed");
    const draft = expectChangeJson(root, ["new", "rename", "--kind=feature"], true);
    const id = draft.meta.id;
    const delta = expectChangeJson(root, ["delta-init", id, "req-123456"], true);
    write(root, draft.dir + "/proof.md", "# Proof\n");
    write(
      root,
      draft.markdownPath,
      delta.text
        .replaceAll("::old", "::new")
        .replace(
          anchors.replaceAll("::old", "::new"),
          anchors.replaceAll("::old", "::new") +
            "\n[local](proof.md#proof)\n" +
            "More detail.\n".repeat(14),
        ),
    );
    write(root, "incoming.md", `[old](${draft.markdownPath})\n[bad fragment](${target}#unknown)\n`);
    const change = indexSpecs(root).index.changes[0]!;
    expect(change.text).toContain("proof.md#proof");
    ok(root, "approve", id, "--digest=" + change.digest, "--by=Fixture");
    git(root, "add", ".");
    git(root, "commit", "-m", "Checkpoint");
    // The four retired identities are obsolete only in the replaced block.
    write(root, "proof.test.ts", declarations("new"));
    const dry = (...flags: string[]) => invoke(root, ["spec", "close", id, "--dry-run", ...flags]);
    for (const flag of ["--apply=false", "--apply=0", "--no-apply"]) expect(dry(flag).code).toBe(2);
    const blocked = dry("--json");
    expect(blocked.code).toBe(1);
    const plan = JSON.parse(blocked.out) as ClosePreview;
    expect(plan.ok).toBe(false);
    expect(plan.blockers.map((d) => d.code)).toEqual(["MISSING_TEST_ANCHOR"]);
    expect(plan.resulting.filter((d) => d.code === "MISSING_TEST_ANCHOR")).toEqual([
      ...plan.blockers,
    ]);
    expect(plan.files.find((f) => f.path === target)?.diff).toContain("::new4");
    const rejected = invoke(root, ["spec", "close", id, "--apply", "--json"]);
    expect(rejected.code).toBe(1);
    expect(
      JSON.parse(rejected.out).filter((d: { severity: string }) => d.severity === "error"),
    ).toEqual([...plan.blockers]);

    write(root, "proof.test.ts", declarations("new") + 'test("keep",()=>{});\n');
    const independent = async () => {
      const { diagnostics } = await auditSpecs(root);
      const docs = JSON.parse(invoke(root, ["check", "--only=doc", "--format=json"]).out);
      return [
        ...diagnostics.filter((d) => d.code.endsWith("_ANCHOR")),
        ...diagnostics.filter((d) => d.code.endsWith("_BLOAT")),
        ...docs.diagnostics.filter((d: { code: string }) => d.code.startsWith("DOC_BROKEN_")),
      ];
    };
    const before = await independent();
    const json = dry("--json");
    expect(json.code).toBe(0);
    expect(dry("--apply", "--format=json").out).toBe(json.out);
    const preview = JSON.parse(json.out) as ClosePreview;
    expect(Object.keys(preview)).toEqual([
      "id",
      "checkpointCommit",
      "ok",
      "mappings",
      "files",
      "preExisting",
      "resulting",
      "blockers",
    ]);
    expect(preview.ok).toBe(true);
    expect(preview.blockers).toEqual([]);
    expect(preview.preExisting).toEqual(before);
    expect(preview.preExisting.filter((d) => d.code === "MISSING_TEST_ANCHOR").length).toBe(4);
    expect(preview.preExisting.some((d) => d.file === draft.markdownPath)).toBe(false);
    const human = dry();
    expect(human.code).toBe(0);
    for (const value of [
      id,
      preview.checkpointCommit,
      "req-123456",
      "preExisting",
      "resulting",
      "blockers",
      "DOC_BROKEN_LINK",
      "MISSING_TEST_ANCHOR",
      ...preview.files.map((f) => f.diff),
    ])
      expect(human.out).toContain(value);
    const closed = JSON.parse(ok(root, "close", id, "--apply", "--json")) as CloseSpecResult;
    expect(closed.checkpointCommit).toBe(preview.checkpointCommit);
    expect(preview.resulting).toEqual(await independent());
    expect(preview.resulting.filter((d) => d.file === target).map((d) => d.code)).toEqual([
      "SPEC_L1_BLOAT",
      "SPEC_L2_BLOAT",
      "DOC_BROKEN_LINK",
    ]);
    expect(
      preview.resulting.some((d) => d.file === "incoming.md" && d.code === "DOC_BROKEN_LINK"),
    ).toBe(true);
    expect(preview.resulting.some((d) => d.file === "README.md")).toBe(true);
    expect(preview.resulting.some((d) => d.code === "MISSING_TEST_ANCHOR")).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec drop CLI removes active packages without approval, emits Vasco-Dropped, and reports inbound refs", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-drop-cli-"));
  try {
    initRepo(root);
    write(root, "specs/domains/core.md", "# Core\n\n### req-a1b2c3: Base rule\nRule.\n");
    git(root, "add", ".");
    git(root, "commit", "-m", "Seed specs");

    const a = JSON.parse(
      ok(root, "new", "abandon-me", "--kind=feature", "--target=specs/domains/core.md", "--json"),
    ) as ChangePackage;
    const b = JSON.parse(
      ok(
        root,
        "new",
        "referencing-change",
        "--kind=feature",
        "--target=specs/domains/core.md",
        `--ref=${a.meta.id}`,
        "--json",
      ),
    ) as ChangePackage;
    git(root, "add", ".");
    git(root, "commit", "-m", "Commit drafts");

    expect(invoke(root, ["spec", "drop"]).code).toBe(2);
    expect(invoke(root, ["spec", "drop", "chg-zzzzzz", "--json"]).code).toBe(1);

    const dropped = JSON.parse(
      ok(root, "drop", a.meta.id, "--reason=No longer needed", "--json"),
    ) as DropSpecResult;
    expect(dropped.id).toBe(a.meta.id);
    expect(dropped.trailer).toBe(`Vasco-Dropped: ${a.meta.id}`);
    expect(dropped.reason).toBe("No longer needed");
    expect(dropped.inboundRefs).toEqual([b.meta.id]);
    expect(dropped.removedPaths).toEqual([a.markdownPath, a.metadataPath]);

    git(root, "commit", "-m", "Drop proposal", "-m", dropped.trailer);
    const checked = invoke(root, ["spec", "check", "--json"]);
    expect(checked.code).toBe(1);
    const payload = JSON.parse(checked.out) as { diagnostics: { code: string }[] };
    expect(payload.diagnostics.map((d) => d.code)).toContain("DROPPED_SPEC_REF");

    // Table output works for untracked draft drop too.
    const human = ok(root, "drop", b.meta.id);
    expect(human).toContain(`Vasco-Dropped: ${b.meta.id}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec diff and range-native spec check CLI report requirement deltas, co-mutation flags, and pass on Squash & Merge", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-diff-cli-"));
  try {
    initRepo(root);
    writeConfig(root, {
      version: 1,
      areas: {
        core: { paths: ["src/**"], specs: ["specs/domains/core.md"], requireSpec: true },
      },
    });
    write(root, "src/a.ts", "export const a = 1;\n");
    write(root, "src/b.ts", "export const b = 2;\n");
    write(root, "tests/core.test.ts", `test("core behavior", () => {});\n`);
    write(
      root,
      "specs/domains/core.md",
      [
        "# Core",
        "",
        "### req-a1b2c3: Core behavior",
        "Initial rule.",
        "",
        "- Verified-by: `test:tests/core.test.ts::core behavior`",
        "",
      ].join("\n"),
    );
    git(root, "add", ".");
    git(root, "commit", "-m", "Initial baseline");
    const base = git(root, "rev-parse", "HEAD");

    // Missing required --base is usage exit 2.
    expect(invoke(root, ["spec", "diff"]).code).toBe(2);

    // Feature branch edits code + Living Spec directly without any chg-* or trailer, then squash merges.
    git(root, "checkout", "-b", "feat/direct-contract");
    write(root, "src/a.ts", "export const a = 10;\n");
    write(root, "src/b.ts", "export const b = 20;\n");
    write(
      root,
      "specs/domains/core.md",
      [
        "# Core",
        "",
        "### req-a1b2c3: Core behavior",
        "Updated rule.",
        "",
        "- Verified-by: `test:tests/core.test.ts::core behavior`",
        "",
      ].join("\n"),
    );
    git(root, "add", ".");
    git(root, "commit", "-m", "Update behavior and Living Spec");
    git(root, "checkout", "main");
    git(root, "merge", "--squash", "feat/direct-contract");
    git(root, "commit", "-m", "Squash merge direct contract update");

    const diffJson = JSON.parse(ok(root, "diff", `--base=${base}`, "--json")) as SpecDiffResult;
    expect(diffJson.ok).toBe(true);
    expect(diffJson.contractDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(diffJson.summary).toEqual({
      added: 0,
      modified: 1,
      removed: 0,
      anchorOnly: 0,
      moved: 0,
      reviewFlags: 1,
    });
    expect(diffJson.reviewFlags.map((f) => f.code)).toEqual([
      "CONTRACT_CHANGED_WITHOUT_TEST_CHANGE",
    ]);

    const diffTable = ok(root, "diff", `--base=${base}`);
    expect(diffTable).toContain("CONTRACT_CHANGED_WITHOUT_TEST_CHANGE");
    expect(diffTable).toContain("req-a1b2c3");

    // Range-native spec check --base passes strictly on the squashed commit!
    const checked = invoke(root, ["spec", "check", `--base=${base}`, "--strict", "--json"]);
    expect(checked.code).toBe(0);
    expect((JSON.parse(checked.out) as { diagnostics: unknown[] }).diagnostics).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("spec diff --format=markdown renders PR/MR comment output and rejects invalid formats", () => {
  const root = mkdtempSync(join(tmpdir(), "vasco-diff-md-cli-"));
  try {
    initRepo(root);
    write(root, "tests/core.test.ts", `test("rule", () => {});\n`);
    write(
      root,
      "specs/domains/core.md",
      [
        "# Core",
        "",
        "### req-a1b2c3: Rule",
        "Initial.",
        "",
        "- Verified-by: `test:tests/core.test.ts::rule`",
        "",
      ].join("\n"),
    );
    git(root, "add", ".");
    git(root, "commit", "-m", "Baseline");
    const base = git(root, "rev-parse", "HEAD");

    write(
      root,
      "specs/domains/core.md",
      [
        "# Core",
        "",
        "### req-a1b2c3: Rule",
        "Changed.",
        "",
        "- Verified-by: `test:tests/core.test.ts::rule`",
        "",
      ].join("\n"),
    );

    const md = ok(root, "diff", `--base=${base}`, "--format=markdown");
    expect(md.startsWith("<!-- vasco:spec-diff -->\n## Vasco Spec Diff\n")).toBe(true);
    expect(md).toContain("CONTRACT_CHANGED_WITHOUT_TEST_CHANGE");
    expect(md).toContain("`MODIFIED`");
    expect(md).toContain("`req-a1b2c3`");

    // Unknown format still fails with usage exit 2.
    expect(invoke(root, ["spec", "diff", `--base=${base}`, "--format=yaml"]).code).toBe(2);
    // --format=markdown is not accepted by non-diff commands.
    expect(invoke(root, ["spec", "index", "--format=markdown"]).code).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
