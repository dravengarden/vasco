import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DocFindResult, DocOutline, DocRefsResult, DocShow } from "../src/doc/graph.ts";
import { parseSpecMarkdown } from "../src/spec/markdown.ts";
import {
  ADR,
  CHANGE,
  CHANGE_DIR,
  FILES,
  GUIDE,
  LIVING,
  LIVING_TEXT,
  META,
  NEW_SPEC,
  OLD_CONFIG,
  OLD_SPEC,
  REQUIREMENT,
  SRC_PATH,
  TEST_PATH,
  WORKING_CONFIG,
} from "./doc-fixture.ts";
import {
  record,
  sourceRoot,
  withSandbox,
  type Invocation,
  type Sandbox,
} from "./contract-freeze-support.ts";

function invoke(sandbox: Sandbox, ...argv: string[]): Invocation {
  return sandbox.invoke({ argv: ["--root", "$ROOT", "doc", ...argv] });
}

function successfulJson<T>(result: Invocation): T {
  if (result.code !== 0) throw new Error(`doc query failed: ${result.stdout}\n${result.stderr}`);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as T;
}

function json<T>(sandbox: Sandbox, ...argv: string[]): T {
  return successfulJson<T>(invoke(sandbox, ...argv, "--format=json"));
}

function find(sandbox: Sandbox, ...filters: string[]): DocFindResult["matches"] {
  return json<DocFindResult>(sandbox, "find", ...filters).matches;
}

function fromCwd(sandbox: Sandbox, cwd: string, ...argv: string[]): Invocation {
  const result = Bun.spawnSync(
    [
      "bun",
      "--config=" + join(sourceRoot, "bunfig.toml"),
      "--no-env-file",
      join(sourceRoot, "src/main.ts"),
      ...argv,
    ],
    { cwd, env: sandbox.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function initFixtureRepo(sandbox: Sandbox): void {
  sandbox.git(sandbox.root, "init", "--template=", "-b", "main");
  sandbox.git(sandbox.root, "add", "-A");
  sandbox.git(sandbox.root, "commit", "-m", "Same document tree");
}

/** Compare exact stdout/stderr and exit codes in all modes over the same
 * files. The checkpoint gives Git the same config as the working directory.
 */
function compareWithGit(
  sandbox: Sandbox,
  queries: readonly (readonly string[])[],
): readonly Invocation[] {
  const directory = queries.map((args) => {
    const result = invoke(sandbox, ...args);
    expect(fromCwd(sandbox, sandbox.root, "doc", ...args)).toEqual(result);
    return result;
  });
  initFixtureRepo(sandbox);
  for (const [i, args] of queries.entries()) {
    expect(invoke(sandbox, ...args)).toEqual(directory[i]!);
  }
  return directory;
}

/** Include bytes, mtime, paths and link destinations, never follow links or
 * open special files. This also detects newly created caches or repositories.
 */
function treeState(root: string): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  const walk = (prefix: string) => {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : prefix + "/" + entry.name;
      const full = join(root, path);
      const stat = lstatSync(full);
      state[path] = {
        mode: stat.mode,
        mtime: stat.mtimeMs,
        ...(entry.isFile()
          ? { digest: createHash("sha256").update(readFileSync(full)).digest("hex") }
          : {}),
        ...(entry.isSymbolicLink() ? { link: readlinkSync(full) } : {}),
      };
      if (entry.isDirectory()) walk(path);
    }
  };
  walk("");
  return state;
}

function docError(result: Invocation, code: string): Record<string, unknown> {
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("");
  const value = record(JSON.parse(result.stdout));
  expect(value.ok).toBe(false);
  const diagnostics = (value.diagnostics as unknown[]).map(record);
  expect(diagnostics[0]?.code).toBe(code);
  expect(diagnostics[0]?.severity).toBe("error");
  return value;
}

function expectRootFailure(sandbox: Sandbox, root: string, message?: RegExp): void {
  for (const args of [
    ["find"],
    ["show", "README.md"],
    ["outline", "README.md"],
    ["refs", "README.md"],
  ]) {
    const raw = sandbox.invoke({ argv: ["--root", root, "doc", ...args, "--format=json"] });
    const value = docError(raw, "DOC_ERROR");
    expect(Object.keys(value)).toEqual(["ok", "error_class", "diagnostics"]);
    expect(value.error_class).toBe("diagnostic");
    if (message !== undefined)
      expect(String((value.diagnostics as Record<string, unknown>[])[0]?.message)).toMatch(message);
  }
}

describe("read-only doc CLI", () => {
  test("schema/version retain the four read-only leaves alongside doc new and mv; human and JSON are supported", () => {
    withSandbox({ setup: "empty", files: FILES }, (sandbox) => {
      const version = sandbox.invoke({ argv: ["version", "--format=json"] });
      expect(version.code).toBe(0);
      const info = record(JSON.parse(version.stdout));
      expect(info.api_version).toBe(3);
      expect(info.features as string[]).toContain("doc-graph-v1");

      const schema = sandbox.invoke({ argv: ["schema", "doc"] });
      expect(schema.code).toBe(0);
      const group = record(JSON.parse(schema.stdout));
      expect(group.mutates).toBe(true);
      expect(group.confirmation).toBe("none");
      const leaves = (group.subcommands as unknown[]).map(record);
      expect(leaves.map((leaf) => leaf.name)).toEqual([
        "outline",
        "show",
        "find",
        "refs",
        "new",
        "mv",
      ]);
      for (const leaf of leaves) {
        const writes = leaf.name === "new" || leaf.name === "mv";
        expect(leaf.mutates).toBe(writes);
        expect(leaf.confirmation).toBe(writes ? "dry_run" : "none");
        const format = (leaf.flags as unknown[]).map(record).find((flag) => flag.name === "format");
        expect(format?.choices).toEqual(["human", "json"]);
      }
      const outline = invoke(sandbox, "outline", LIVING);
      expect(outline.code).toBe(0);
      expect(outline.stderr).toBe("");
      expect(outline.stdout).toContain("Requirements");
      expect(outline.stdout).toContain("req-a1b2c3");
      const show = invoke(sandbox, "show", "RFC-001", "--format=human");
      expect(show.code).toBe(0);
      expect(show.stdout).toContain("A fresh budget caps attempts.");
      const span = invoke(sandbox, "show", "RFC-001", "--span-only");
      expect(span.code).toBe(0);
      expect(span.stdout).not.toContain("A fresh budget caps attempts.");
      expect(span.stdout).toContain("Bound retries");
      expect(invoke(sandbox, "find", "--text=RFC-001").stdout).toContain(GUIDE);
      const refs = invoke(sandbox, "refs", TEST_PATH, "--format=human");
      expect(refs.code).toBe(0);
      for (const groupName of [
        "Markdown links",
        "Active change deltas",
        "Spec targets",
        "Verified-by anchors",
        "Covered areas",
      ])
        expect(refs.stdout).toContain(groupName);
    });
  });

  test("outline and show resolve every supported target with exact Markdown and frozen requirement spans", () => {
    withSandbox({ setup: "repo", files: FILES }, (sandbox) => {
      const outline = json<DocOutline>(sandbox, "outline", LIVING);
      expect(outline.file).toBe(LIVING);
      expect(outline.lineCount).toBe(28);
      expect(
        outline.requirements.map((block) => [
          block.id,
          block.startLine,
          block.endLine,
          block.anchorCount,
        ]),
      ).toEqual(
        parseSpecMarkdown(LIVING, LIVING_TEXT, "living").requirements.map((block) => [
          block.id,
          block.line,
          block.endLine,
          block.anchors.length,
        ]),
      );
      expect(outline.headings.map((heading) => heading.slug)).toContain("quoted-note");
      expect(json<DocShow>(sandbox, "show", LIVING).text).toBe(LIVING_TEXT);
      const req = json<DocShow>(sandbox, "show", "req-a1b2c3");
      expect(req.kind).toBe("requirement");
      expect(req.title).toBe(REQUIREMENT.title);
      expect(req.startLine).toBe(REQUIREMENT.line);
      expect(req.endLine).toBe(REQUIREMENT.endLine);
      expect(json<DocShow>(sandbox, "show", "RFC-001")).toEqual(req);
      const span = json<DocShow>(sandbox, "show", "RFC-001", "--span-only");
      const { text: _text, ...withoutText } = req;
      expect(span).toEqual(withoutText);
      expect(Object.hasOwn(span, "text")).toBe(false);

      const heading = json<DocShow>(sandbox, "show", "docs/guide%20(one).md#usage");
      expect(heading.kind).toBe("heading");
      expect(heading.file).toBe(GUIDE);
      expect(heading.startLine).toBe(12);
      expect(json<DocShow>(sandbox, "show", GUIDE + "#custom").kind).toBe("anchor");
      expect(json<DocShow>(sandbox, "show", LIVING + "#L27-L28").text).toBe(
        "## Next\r\nA closing section.",
      );
      const adr = json<DocShow>(sandbox, "show", "adr-a1b2c3");
      expect(adr.kind).toBe("adr");
      expect(adr.file).toBe(ADR);
      const chg = json<DocShow>(sandbox, "show", "chg-k9m2p4");
      expect(chg.kind).toBe("change");
      expect(chg.file).toBe(CHANGE);
      expect(chg.description).toBe("");
    });
  });

  test("show and refs distinguish missing targets, conflicts and invalid invocations", () => {
    withSandbox({ setup: "repo", files: FILES }, (sandbox) => {
      const failure = (target: string, expected: string, command = "show") => {
        const result = invoke(sandbox, command, target, "--format=json");
        expect(result.code).toBe(1);
        expect(result.stderr).toBe("");
        const value = record(JSON.parse(result.stdout));
        expect(value.ok).toBe(false);
        expect(value.error_class).toBe(expected);
        const diagnostics = (value.diagnostics as unknown[]).map(record);
        expect(diagnostics[0]?.severity).toBe("error");
        expect(diagnostics[0]?.code).toBe(
          expected === "conflict" ? "DOC_TARGET_CONFLICT" : "DOC_TARGET_NOT_FOUND",
        );
        return value;
      };
      for (const target of [
        "missing.md",
        "req-zzzzzz",
        LIVING + "#missing",
        LIVING + "#L29",
        "adr-a1b2",
      ])
        failure(target, "diagnostic");
      sandbox.write({
        "specs/domains/conflict.md": "# Conflict\n\n### req-a1b2c3: Duplicate ID\n",
        "specs/domains/alias.md": "# Alias\n\n### req-c3d4e5 (RFC-001): Duplicate alias\n",
        "specs/decisions/adr-a1b2c3-alternative.md": "# Another ADR\n",
      });
      for (const target of ["req-a1b2c3", "RFC-001", "adr-a1b2c3"]) {
        const result = failure(target, "conflict");
        expect((result.candidates as unknown[]).length).toBe(2);
        failure(target, "conflict", "refs");
      }
      expect(
        json<DocShow>(sandbox, "show", "specs/domains/conflict.md#req-a1b2c3-duplicate-id").title,
      ).toBe("Duplicate ID");
      const human = invoke(sandbox, "show", "RFC-001");
      expect(human.code).toBe(1);
      expect(human.stdout).toBe("");
      expect(human.stderr).toContain("DOC_TARGET_CONFLICT");
      expect(human.stderr).toContain(LIVING);
      for (const argv of [
        ["outline"],
        ["show", "one", "two"],
        ["refs"],
        ["find", "extra"],
        ["find", "--scope=invalid"],
        ["find", "--kind=invalid"],
        ["find", "--status=invalid"],
        ["find", "--in=invalid"],
        ["find", "--format=table"],
        ["find", "--unknown"],
      ])
        expect(invoke(sandbox, ...argv).code).toBe(2);
      for (const sub of ["outline", "show", "find", "refs"]) {
        const help = sandbox.invoke({ argv: ["--root", "$TMP/nonexistent", "doc", sub, "--help"] });
        expect(help.code).toBe(0);
        expect(help.stdout).toContain("--format=human|json");
      }
    });
  });

  test("find supports every filter, area lists, ranking and code exclusion", () => {
    withSandbox(
      { setup: "repo", files: { ...FILES, "specs/vasco-spec.ts": OLD_CONFIG } },
      (sandbox) => {
        sandbox.write({ "specs/vasco-spec.ts": WORKING_CONFIG });
        for (const text of ["REQ-A1B2C3", "RFC-001"]) {
          const matches = find(sandbox, "--text=" + text);
          expect(matches[0]?.id).toBe("req-a1b2c3");
          expect(matches[0]?.file).toBe(LIVING);
          expect(matches.some((match) => match.file === GUIDE)).toBe(true);
        }
        const specs = find(sandbox, "--scope=specs").map((match) => match.file);
        expect(specs).toContain(OLD_SPEC);
        expect(specs).toContain(NEW_SPEC);
        expect(specs).toContain(CHANGE_DIR + "/evidence/note.md");
        expect(specs).not.toContain("specs/README.md");
        const docs = find(sandbox, "--scope=docs");
        expect(docs.map((match) => match.file)).toContain("specs/README.md");
        expect(docs.every((match) => match.kind === "doc")).toBe(true);
        expect(find(sandbox, "--scope=all").length).toBe(specs.length + docs.length);
        expect(
          find(sandbox, "--kind=living", "--status=current", "--area=legacy,fresh").map(
            (match) => match.file,
          ),
        ).toEqual([NEW_SPEC, OLD_SPEC]);
        expect(
          find(sandbox, "--kind=adr", "--text=Static retry").map((match) => match.file),
        ).toEqual([ADR]);
        expect(find(sandbox, "--kind=change", "--status=draft").map((match) => match.file)).toEqual(
          [CHANGE_DIR + "/evidence/note.md", CHANGE],
        );
        expect(
          find(sandbox, "--kind=doc", "--status=deprecated").map((match) => match.file),
        ).toEqual(["docs/archive.md"]);
        expect(
          find(
            sandbox,
            "--kind=doc",
            "--status=historical",
            "--area=unknown",
            "--area=user-guide",
          ).map((match) => match.file),
        ).toEqual([GUIDE]);
        expect(find(sandbox, "--unverified", "--area=transport").map((match) => match.id)).toEqual([
          "req-d4e5f6",
          "req-b2c3d4",
        ]);
        expect(
          find(sandbox, "--in=headings", "--text=Quoted note").map((match) => match.title),
        ).toEqual(["Quoted note"]);
        expect(
          find(sandbox, "--in=requirements", "--text=fresh budget").map((match) => match.id),
        ).toEqual(["req-a1b2c3"]);
        expect(
          find(sandbox, "--in=frontmatter", "--text=Onboarding metadata").map(
            (match) => match.file,
          ),
        ).toEqual([GUIDE]);
        expect(find(sandbox, "--in=body", "--text=Onboarding metadata")).toEqual([]);
        expect(
          find(sandbox, "--in=body", "--scope=docs", "--text=casual RFC-001").map(
            (match) => match.file,
          ),
        ).toEqual([GUIDE]);
        for (const text of ["FENCED-SECRET", "HTML-SECRET", "INDENTED-SECRET", "req-z9z9z9"])
          expect(find(sandbox, "--text=" + text)).toEqual([]);
      },
    );
  });

  test("refs groups only real Markdown and spec edges for symbols, documents, headings and source paths", () => {
    withSandbox({ setup: "repo", files: FILES }, (sandbox) => {
      const req = json<DocRefsResult>(sandbox, "refs", "req-a1b2c3");
      expect(req.markdownLinks.map((link) => link.label)).toEqual(["requirement", "line"]);
      expect(req.activeChangeDeltas.map((delta) => delta.operation)).toEqual(["MODIFIED"]);
      expect(req.specTargets.map((target) => target.target)).toEqual([LIVING]);
      expect(req.verifiedByAnchors.map((anchor) => anchor.requirementId)).toEqual(["req-a1b2c3"]);
      expect(req.coveredAreas).toEqual(["transport"]);
      expect(json<DocRefsResult>(sandbox, "refs", "RFC-001").markdownLinks).toEqual(
        req.markdownLinks,
      );
      const adr = json<DocRefsResult>(sandbox, "refs", "adr-a1b2c3");
      expect(adr.markdownLinks.map((link) => link.label)).toEqual(["decision"]);
      expect(adr.specTargets.map((target) => target.relation)).toEqual(["ref"]);
      expect(
        json<DocRefsResult>(sandbox, "refs", LIVING).markdownLinks.map((link) => link.label),
      ).toEqual(["whole", "requirement", "line", "Transport"]);
      expect(
        json<DocRefsResult>(sandbox, "refs", GUIDE + "#usage").markdownLinks.map(
          (link) => link.label,
        ),
      ).toEqual(["guide"]);
      const code = json<DocRefsResult>(sandbox, "refs", SRC_PATH);
      expect(code.markdownLinks.map((link) => link.label)).toEqual(["implementation"]);
      expect(code.coveredAreas).toEqual(["transport"]);
      const testRefs = json<DocRefsResult>(sandbox, "refs", TEST_PATH);
      expect(testRefs.markdownLinks.map((link) => link.label)).toEqual(["test"]);
      expect(testRefs.verifiedByAnchors.map((anchor) => anchor.path)).toEqual([CHANGE, LIVING]);
      expect(testRefs.activeChangeDeltas.map((delta) => delta.id)).toEqual(["req-a1b2c3"]);
    });
  });

  test("Git enumeration includes non-ignored untracked and tracked Markdown, skips symlinks/deletions, and makes no writes", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          ...FILES,
          "docs/tracked-ignored.md": "# Tracked before ignore\n",
          "docs/deleted.md": "# Deleted\n",
          "docs/replaced/file.md": "# Tracked old file\n",
        },
      },
      (sandbox) => {
        sandbox.write({
          ".gitignore": "docs/ignored.md\ndocs/tracked-ignored.md\n",
          "docs/untracked.MD": "# New non-ignored\n",
          "docs/ignored.md": "# Ignored\n",
        });
        sandbox.write(
          { "outside.md": "# Outside content\n", "outer/file.md": "# Outside ancestor\n" },
          sandbox.dir,
        );
        rmSync(join(sandbox.root, "docs/deleted.md"));
        rmSync(join(sandbox.root, "docs/replaced"), { recursive: true, force: true });
        symlinkSync(join(sandbox.dir, "outside.md"), join(sandbox.root, "docs/symlink.md"));
        symlinkSync(join(sandbox.dir, "outer"), join(sandbox.root, "docs/replaced"));
        const status = sandbox.git(
          sandbox.root,
          "status",
          "--porcelain=v1",
          "--untracked-files=all",
        );
        const head = sandbox.git(sandbox.root, "rev-parse", "HEAD");
        const indexBefore = Array.from(readFileSync(join(sandbox.root, ".git/index")));
        const paths = find(sandbox).map((match) => match.file);
        expect(paths).toContain("docs/tracked-ignored.md");
        expect(paths).toContain("docs/untracked.MD");
        for (const path of [
          "docs/ignored.md",
          "docs/deleted.md",
          "docs/replaced/file.md",
          "docs/symlink.md",
          "outside.md",
        ])
          expect(paths).not.toContain(path);
        for (const path of [
          "docs/ignored.md",
          "docs/replaced/file.md",
          "docs/symlink.md",
          "../outside.md",
        ])
          expect(invoke(sandbox, "show", path, "--format=json").code).toBe(1);

        const fromSubdir = sandbox.invoke({
          argv: ["doc", "show", "docs/untracked.MD", "--root=$ROOT/docs", "--format=json"],
        });
        expect(fromSubdir.code).toBe(0);
        expect((JSON.parse(fromSubdir.stdout) as DocShow).text).toBe("# New non-ignored\n");
        json<DocOutline>(sandbox, "outline", LIVING);
        json<DocShow>(sandbox, "show", "req-a1b2c3");
        json<DocRefsResult>(sandbox, "refs", TEST_PATH);
        expect(Array.from(readFileSync(join(sandbox.root, ".git/index")))).toEqual(indexBefore);
        expect(sandbox.git(sandbox.root, "rev-parse", "HEAD")).toBe(head);
        expect(sandbox.git(sandbox.root, "status", "--porcelain=v1", "--untracked-files=all")).toBe(
          status,
        );
        expect(readFileSync(join(sandbox.root, LIVING), "utf8")).toBe(LIVING_TEXT);
      },
    );
  });

  test("pure docs in an unborn repository work without spec init, and spec index/eval-bundle remain isolated", () => {
    withSandbox(
      {
        setup: "empty",
        files: {
          "README.md": "# Docs only\n",
          "docs/guide.md":
            "---\ndescription: Legacy guide\n---\n# Guide\n\n[broken](missing.md#missing)\n\n### req-invalid\n\n<!-- vasco:auto-index:start -->\n",
        },
      },
      (sandbox) => {
        const outside = json<DocFindResult>(sandbox, "find");
        sandbox.git(sandbox.root, "init", "--template=", "-b", "main");
        expect(json<DocFindResult>(sandbox, "find")).toEqual(outside);
        expect(find(sandbox, "--scope=docs").map((match) => match.file)).toEqual([
          "README.md",
          "docs/guide.md",
        ]);
        expect(find(sandbox, "--scope=specs")).toEqual([]);
        expect(json<DocShow>(sandbox, "show", "docs/guide.md#guide").title).toBe("Guide");
        expect(json<DocOutline>(sandbox, "outline", "docs/guide.md").requirements).toEqual([]);

        const index = sandbox.invoke({
          argv: ["--root", "$ROOT", "spec", "index", "--format=json"],
        });
        expect(index.code).toBe(0);
        expect(JSON.parse(index.stdout)).toEqual({
          index: { config: { version: 1 }, livingSpecs: [], changes: [] },
          diagnostics: [],
        });
        const evalBundle = (files: Record<string, string>) =>
          sandbox.invoke({
            argv: ["spec", "eval-bundle", "--stdin"],
            stdinJson: { files },
          });
        const clean = evalBundle({});
        const withDocs = evalBundle({
          "docs/guide.md": readFileSync(join(sandbox.root, "docs/guide.md"), "utf8"),
          "README.md": "# Not a Living Spec\n",
        });
        expect(clean.code).toBe(0);
        expect(withDocs).toEqual(clean);
        expect(sandbox.git(sandbox.root, "status", "--porcelain=v1", "--untracked-files=all")).toBe(
          "?? README.md\n?? docs/guide.md",
        );
      },
    );
  });

  test("ordinary doc link/heading/marker defects never change populated spec results", () => {
    withSandbox({ setup: "repo", files: FILES }, (sandbox) => {
      const index = () =>
        sandbox.invoke({ argv: ["--root", "$ROOT", "spec", "index", "--format=json"] });
      const evalBundle = (files: Record<string, string>) =>
        sandbox.invoke({
          argv: ["spec", "eval-bundle", "--stdin"],
          stdinJson: { files },
        });
      const before = index();
      expect(before.code).toBe(0);
      const docsOnly = {
        "docs/broken.md":
          "---\nstatus: unknown\n---\n# Doc\n\n### req-invalid-heading\n\n[missing](no.md#missing)\n\n<!-- vasco:auto-index:end -->\n",
      };
      sandbox.write(docsOnly);
      expect(find(sandbox, "--scope=docs").map((match) => match.file)).toContain("docs/broken.md");
      expect(index()).toEqual(before);
      expect(evalBundle({ ...FILES, ...docsOnly })).toEqual(evalBundle(FILES));
    });
  });
});

describe("Git-less document exploration", () => {
  test("Git-less find composes filters and ranks symbols identically from cwd and --root", () => {
    withSandbox({ setup: "empty", files: FILES }, (sandbox) => {
      const [ranked, filtered, specs, metadata, unverified, deprecated, human] = compareWithGit(
        sandbox,
        [
          ["find", "--text=RFC-001", "--format=json"],
          [
            "find",
            "--scope=specs",
            "--kind=living",
            "--status=current",
            "--area=transport,fresh",
            "--in=requirements",
            "--text=fresh budget",
            "--format=json",
          ],
          ["find", "--scope=specs", "--format=json"],
          [
            "find",
            "--scope=docs",
            "--kind=doc",
            "--status=historical",
            "--area=other",
            "--area=user-guide",
            "--in=frontmatter",
            "--text=Onboarding metadata",
            "--format=json",
          ],
          ["find", "--unverified", "--area=transport", "--format=json"],
          ["find", "--scope=docs", "--status=deprecated", "--format=json"],
          ["find", "--text=RFC-001", "--format=human"],
        ],
      );
      const matches = (result: Invocation) => successfulJson<DocFindResult>(result).matches;
      expect(matches(ranked!)[0]?.id).toBe("req-a1b2c3");
      expect(matches(ranked!)[0]?.file).toBe(LIVING);
      expect(matches(ranked!).some((match) => match.file === GUIDE)).toBe(true);
      expect(matches(filtered!).map((match) => match.id)).toEqual(["req-a1b2c3"]);
      const specPaths = matches(specs!).map((match) => match.file);
      expect(specPaths).toContain(LIVING);
      expect(specPaths).toContain(NEW_SPEC);
      expect(specPaths).toContain(CHANGE_DIR + "/evidence/note.md");
      expect(specPaths).not.toContain(OLD_SPEC); // no historical area registration
      expect(specPaths).not.toContain("specs/README.md");
      expect(matches(metadata!).map((match) => match.file)).toEqual([GUIDE]);
      expect(matches(metadata!)[0]?.description).toBe("Onboarding metadata unique");
      expect(matches(metadata!)[0]?.status).toBe("historical");
      expect(matches(unverified!).map((match) => match.id)).toEqual(["req-d4e5f6", "req-b2c3d4"]);
      expect(matches(deprecated!).map((match) => match.file)).toEqual(["docs/archive.md"]);
      expect(human!.code).toBe(0);
      expect(human!.stderr).toBe("");
      expect(human!.stdout).toContain("Document matches");
      expect(human!.stdout).toContain(GUIDE);
    });
  });

  test("Git-less show, outline and refs preserve exact Markdown, normative spans and structural edges", () => {
    withSandbox({ setup: "empty", files: FILES }, (sandbox) => {
      const [
        whole,
        alias,
        span,
        heading,
        anchor,
        lines,
        adr,
        change,
        outline,
        refs,
        referenceLink,
        showHuman,
        outlineHuman,
        refsHuman,
      ] = compareWithGit(sandbox, [
        ["show", LIVING, "--format=json"],
        ["show", "RFC-001", "--format=json"],
        ["show", "RFC-001", "--span-only", "--format=json"],
        ["show", "docs/guide%20(one).md#usage", "--format=json"],
        ["show", GUIDE + "#custom", "--format=json"],
        ["show", LIVING + "#L27-L28", "--format=json"],
        ["show", "adr-a1b2c3", "--format=json"],
        ["show", "chg-k9m2p4", "--format=json"],
        ["outline", LIVING, "--format=json"],
        ["refs", "req-a1b2c3", "--format=json"],
        ["refs", "adr-a1b2c3", "--format=json"],
        ["show", "RFC-001", "--format=human"],
        ["outline", LIVING, "--format=human"],
        ["refs", "req-a1b2c3", "--format=human"],
      ]);
      const show = (result: Invocation) => successfulJson<DocShow>(result);
      expect(show(whole!).text).toBe(LIVING_TEXT);
      expect(show(whole!).file).toBe(LIVING);
      const req = show(alias!);
      expect(req.kind).toBe("requirement");
      expect(req.id).toBe(REQUIREMENT.id);
      expect(req.startLine).toBe(REQUIREMENT.line);
      expect(req.endLine).toBe(REQUIREMENT.endLine);
      const expected =
        LIVING_TEXT.split("\r\n")
          .slice(REQUIREMENT.line - 1, REQUIREMENT.endLine)
          .join("\r\n") + "\r\n";
      expect(req.text).toBe(expected);
      const { text: _text, ...withoutText } = req;
      expect(show(span!)).toEqual(withoutText);
      expect(Object.hasOwn(show(span!), "text")).toBe(false);

      const section = show(heading!);
      expect(section.file).toBe(GUIDE);
      expect(section.startLine).toBe(12);
      expect(section.kind).toBe("heading");
      expect(section.text).toBe(FILES[GUIDE]!.split("\n").slice(11).join("\n"));
      expect(show(anchor!).text).toBe('<a id="custom"></a>\n');
      expect(show(anchor!).kind).toBe("anchor");
      expect(show(lines!).text).toBe("## Next\r\nA closing section.");
      expect(show(adr!).file).toBe(ADR);
      expect(show(change!).file).toBe(CHANGE);

      const structure = successfulJson<DocOutline>(outline!);
      expect(structure.file).toBe(LIVING);
      expect(structure.lineCount).toBe(28);
      const details = structure.headings.find((item) => item.slug === "details");
      expect(details?.level).toBe(4);
      expect(details?.startLine).toBe(11);
      expect(structure.headings[0]?.level).toBe(1);
      expect(structure.headings[0]?.endLine).toBe(28);
      expect(
        structure.requirements.map(({ id, startLine, endLine, anchorCount }) => [
          id,
          startLine,
          endLine,
          anchorCount,
        ]),
      ).toEqual(
        parseSpecMarkdown(LIVING, LIVING_TEXT, "living").requirements.map((block) => [
          block.id,
          block.line,
          block.endLine,
          block.anchors.length,
        ]),
      );

      const incoming = successfulJson<DocRefsResult>(refs!);
      expect(incoming.file).toBe(LIVING);
      expect(
        incoming.markdownLinks.map(({ file, label, startLine }) => [file, label, startLine]),
      ).toEqual([
        [GUIDE, "requirement", 16],
        [GUIDE, "line", 17],
      ]);
      expect(incoming.activeChangeDeltas.map((delta) => delta.file)).toEqual([CHANGE]);
      expect(incoming.specTargets.map((target) => target.target)).toEqual([LIVING]);
      expect(incoming.verifiedByAnchors.map((item) => item.requirementId)).toEqual([
        REQUIREMENT.id,
      ]);
      expect(incoming.coveredAreas).toEqual(["transport"]);
      expect(
        successfulJson<DocRefsResult>(referenceLink!).markdownLinks.map(({ file, label }) => [
          file,
          label,
        ]),
      ).toEqual([[GUIDE, "decision"]]);
      for (const result of [showHuman!, outlineHuman!, refsHuman!]) {
        expect(result.code).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toContain(LIVING);
      }
      expect(showHuman!.stdout).toContain("A fresh budget caps attempts.");
      expect(outlineHuman!.stdout).toContain("Requirements");
      expect(refsHuman!.stdout).toContain("Verified-by anchors");
    });
  });

  test("Git-less exploration preserves missing, ambiguous and invalid invocation exits", () => {
    withSandbox(
      {
        setup: "empty",
        files: {
          ...FILES,
          "specs/domains/conflict.md": "# Conflict\n\n### req-a1b2c3: Duplicate ID\n",
          "specs/domains/alias.md": "# Alias\n\n### req-c3d4e5 (RFC-001): Duplicate alias\n",
        },
      },
      (sandbox) => {
        const results = compareWithGit(sandbox, [
          ["show", "missing.md", "--format=json"],
          ["outline", "missing.md", "--format=json"],
          ["refs", "missing.md", "--format=json"],
          ["show", "RFC-001", "--format=json"],
          ["refs", "req-a1b2c3", "--format=json"],
          ["show", "RFC-001", "--format=human"],
          ["outline", "--format=json"],
          ["show", "one", "two", "--format=json"],
          ["refs", "--format=json"],
          ["find", "extra", "--format=json"],
          ["find", "--scope=invalid", "--format=json"],
          ["find", "--kind=invalid", "--format=json"],
          ["find", "--status=invalid", "--format=json"],
          ["find", "--in=invalid", "--format=json"],
          ["find", "--format=table"],
          ["find", "--unknown"],
        ]);
        for (const result of results.slice(0, 3)) {
          const missing = docError(result, "DOC_TARGET_NOT_FOUND");
          expect(missing.error_class).toBe("diagnostic");
        }
        for (const result of results.slice(3, 5)) {
          const conflict = docError(result, "DOC_TARGET_CONFLICT");
          expect(conflict.error_class).toBe("conflict");
          expect((conflict.candidates as unknown[]).length).toBe(2);
        }
        expect(results[5]!.code).toBe(1);
        expect(results[5]!.stdout).toBe("");
        expect(results[5]!.stderr).toContain("DOC_TARGET_CONFLICT");
        for (const result of results.slice(6)) expect(result.code).toBe(2);
      },
    );
  });

  test("the selected Git-less directory is the root even when nested, and the last root flag wins", () => {
    withSandbox({ setup: "empty", files: FILES }, (sandbox) => {
      const args = ["doc", "show", "guide (one).md#custom", "--format=json"];
      const selected = sandbox.invoke({
        argv: ["--root", "$TMP/missing", ...args, "--root=$ROOT/docs"],
      });
      expect(fromCwd(sandbox, join(sandbox.root, "docs"), ...args)).toEqual(selected);
      const anchor = successfulJson<DocShow>(selected);
      expect(anchor.file).toBe("guide (one).md");
      expect(anchor.text).toBe('<a id="custom"></a>\n');
      const paths = successfulJson<DocFindResult>(
        sandbox.invoke({ argv: ["doc", "find", "--root=$ROOT/docs", "--format=json"] }),
      ).matches.map((match) => match.file);
      expect(paths).toContain("guide (one).md");
      expect(paths).not.toContain(GUIDE);
      expect(paths).not.toContain("README.md");
      expect(
        sandbox.invoke({ argv: ["doc", "show", GUIDE, "--root=$ROOT/docs", "--format=json"] }).code,
      ).toBe(1);
    });
  });

  test("directory enumeration skips symlinks, nested .git entries, special files and deletions without writes", () => {
    withSandbox(
      {
        setup: "empty",
        files: {
          "README.md": "# Root\n\n[visible](docs/visible.md)\n",
          "docs/visible.md": "# Visible\n",
          "docs/ignored.md": "# Still visible without Git\n",
          ".gitignore": "docs/ignored.md\n",
          "docs/nested/.git/hidden.md": "# Not a document\n",
          "docs/nested/.GIT/hidden.md": "# Not a document\n",
          "docs/gitfile/.git": "# Not a document\n",
          "docs/deleted.md": "# Deleted\n",
          "docs/swap/previous.md": "# Replaced directory\n",
        },
      },
      (sandbox) => {
        sandbox.write(
          { "outside.md": "# Outside file\n", "outer/file.md": "# Outside ancestor\n" },
          sandbox.dir,
        );
        rmSync(join(sandbox.root, "docs/deleted.md"));
        rmSync(join(sandbox.root, "docs/swap"), { recursive: true });
        symlinkSync(join(sandbox.dir, "outer"), join(sandbox.root, "docs/swap"));
        symlinkSync(join(sandbox.dir, "outside.md"), join(sandbox.root, "docs/link.md"));
        symlinkSync("absent", join(sandbox.root, "docs/dangling.md"));
        expect(
          Bun.spawnSync(["mkfifo", join(sandbox.root, "docs/pipe.md")], {
            env: sandbox.env,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }).exitCode,
        ).toBe(0);
        const before = treeState(sandbox.root);
        const outsideBefore = treeState(join(sandbox.dir, "outer"));
        const cwdBefore = treeState(join(sandbox.dir, "outside"));
        expect(find(sandbox).map((match) => match.file)).toEqual([
          "README.md",
          "docs/ignored.md",
          "docs/visible.md",
        ]);
        for (const path of [
          "docs/nested/.git/hidden.md",
          "docs/nested/.GIT/hidden.md",
          "docs/gitfile/.git",
          "docs/deleted.md",
          "docs/swap/file.md",
          "docs/swap/previous.md",
          "docs/link.md",
          "docs/dangling.md",
          "docs/pipe.md",
          "../outside.md",
        ]) {
          docError(invoke(sandbox, "show", path, "--format=json"), "DOC_TARGET_NOT_FOUND");
          docError(invoke(sandbox, "refs", path, "--format=json"), "DOC_TARGET_NOT_FOUND");
        }
        expect(json<DocShow>(sandbox, "show", "docs/ignored.md").title).toBe(
          "Still visible without Git",
        );
        expect(json<DocOutline>(sandbox, "outline", "README.md").file).toBe("README.md");
        expect(
          json<DocRefsResult>(sandbox, "refs", "docs/visible.md").markdownLinks.map(
            (link) => link.file,
          ),
        ).toEqual(["README.md"]);
        expect(treeState(sandbox.root)).toEqual(before);
        expect(treeState(join(sandbox.dir, "outer"))).toEqual(outsideBefore);
        expect(treeState(join(sandbox.dir, "outside"))).toEqual(cwdBefore);
        expect(readFileSync(join(sandbox.dir, "outside.md"), "utf8")).toBe("# Outside file\n");
      },
    );
  });

  test("Git-less exploration uses working spec metadata only and keeps incomplete packages inspectable", () => {
    const template = "specs/templates/feature.md";
    withSandbox(
      {
        setup: "empty",
        files: {
          ...FILES,
          "specs/vasco-spec.ts": WORKING_CONFIG.replace(
            "  areas: {",
            '  kinds: { feature: { template: "' + template + '" } },\n  areas: {',
          ),
          [template]: "# Template\n\n### req-c3d4e5: Template only\n",
        },
      },
      (sandbox) => {
        expect(find(sandbox, "--scope=specs").map((match) => match.file)).not.toContain(template);
        expect(json<DocShow>(sandbox, "show", template).scope).toBe("docs");
        expect(json<DocOutline>(sandbox, "outline", template).requirements).toEqual([]);
        expect(json<DocShow>(sandbox, "show", OLD_SPEC).scope).toBe("docs");
        expect(json<DocShow>(sandbox, "show", NEW_SPEC).scope).toBe("specs");

        // Missing change metadata and non-inert config are not blockers for
        // discovery; the invalid source must never run, even to recover data.
        const executed = join(sandbox.root, "metadata-executed");
        const invalid =
          'import { writeFileSync } from "node:fs";\nwriteFileSync(' +
          JSON.stringify(executed) +
          ', "unexpected execution");\n';
        sandbox.write({ "specs/vasco-spec.ts": invalid, [META]: invalid });
        const before = treeState(sandbox.root);
        expect(json<DocShow>(sandbox, "show", GUIDE).description).toBe(
          "Onboarding metadata unique",
        );
        expect(json<DocShow>(sandbox, "show", "req-a1b2c3").file).toBe(LIVING);
        expect(json<DocShow>(sandbox, "show", "chg-k9m2p4").file).toBe(CHANGE);
        expect(
          json<DocOutline>(sandbox, "outline", CHANGE).requirements.map((req) => req.id),
        ).toEqual(["req-a1b2c3", "req-d4e5f6"]);
        expect(find(sandbox, "--scope=specs").map((match) => match.file)).toContain(
          CHANGE_DIR + "/evidence/note.md",
        );
        expect(json<DocShow>(sandbox, "show", NEW_SPEC).scope).toBe("docs");
        expect(treeState(sandbox.root)).toEqual(before);
        rmSync(join(sandbox.root, META));
        const missingBefore = treeState(sandbox.root);
        expect(json<DocShow>(sandbox, "show", "chg-k9m2p4").file).toBe(CHANGE);
        expect(treeState(sandbox.root)).toEqual(missingBefore);
      },
    );
  });

  test("invalid and inaccessible selected roots fail before Git or directory enumeration", () => {
    withSandbox(
      {
        setup: "empty",
        files: {
          "README.md": "# Readable page\n",
          "blocked/guide.md": "# Inaccessible directory\n",
        },
      },
      (sandbox) => {
        const check = () => {
          expectRootFailure(sandbox, "$ROOT/missing", /ENOENT/);
          expectRootFailure(sandbox, "$ROOT/README.md", /ENOTDIR/);
          const blocked = join(sandbox.root, "blocked");
          // Git can discover the worktree from a searchable but unreadable
          // directory; that is not sufficient for a valid --root.
          try {
            for (const mode of [0o111, 0o400]) {
              chmodSync(blocked, mode);
              expectRootFailure(sandbox, "$ROOT/blocked", /EACCES/);
            }
          } finally {
            chmodSync(blocked, 0o755);
          }
        };
        check();
        initFixtureRepo(sandbox);
        check();
        expect(json<DocShow>(sandbox, "show", "README.md").file).toBe("README.md");
      },
    );
  });

  test("both exploration modes report unreadable Markdown instead of returning a partial graph", () => {
    withSandbox({ setup: "empty", files: { "README.md": "# Visible\n" } }, (sandbox) => {
      writeFileSync(join(sandbox.root, "invalid.md"), new Uint8Array([0xff]));
      expectRootFailure(sandbox, "$ROOT");
      initFixtureRepo(sandbox);
      expectRootFailure(sandbox, "$ROOT");
    });
  });

  test("failed root discovery and snapshot reads of identified Git worktrees never fall back", () => {
    withSandbox(
      { setup: "repo", files: { "README.md": "# Visible\n", "docs/page.md": "# Page\n" } },
      (sandbox) => {
        const linked = join(sandbox.dir, "linked");
        sandbox.git(sandbox.root, "worktree", "add", "--detach", linked, "HEAD");
        sandbox.write(
          { ".gitignore": "docs/ignored.md\n", "docs/ignored.md": "# Ignored\n" },
          linked,
        );
        const linkedFind = successfulJson<DocFindResult>(
          sandbox.invoke({
            argv: ["--root", "$TMP/linked/docs", "doc", "find", "--format=json"],
          }),
        );
        expect(linkedFind.matches.map((match) => match.file)).toEqual([
          "README.md",
          "docs/page.md",
        ]);
        expect(fromCwd(sandbox, join(linked, "docs"), "doc", "find", "--format=json").stdout).toBe(
          JSON.stringify(linkedFind, null, 2) + "\n",
        );
        // A damaged gitfile is still evidence of a worktree, not a plain tree.
        writeFileSync(join(linked, ".git"), "gitdir: absent\n");
        expectRootFailure(sandbox, "$TMP/linked/docs");

        // An identified repository without a worktree is not a plain tree.
        const bare = join(sandbox.dir, "bare");
        sandbox.git(sandbox.dir, "init", "--bare", "--template=", bare);
        sandbox.write({ "README.md": "# Not a worktree\n" }, bare);
        expectRootFailure(sandbox, "$TMP/bare");

        // Root discovery succeeds, but the detached HEAD commit is missing.
        const headPath = join(sandbox.root, ".git/HEAD");
        const validHead = readFileSync(headPath);
        writeFileSync(headPath, "f".repeat(40) + "\n");
        expect(sandbox.git(sandbox.root, "rev-parse", "--show-toplevel")).toBe(sandbox.root);
        expectRootFailure(sandbox, "$ROOT/docs");
        writeFileSync(headPath, validHead);

        // Discovery still succeeds, but the Git file enumeration fails.
        writeFileSync(join(sandbox.root, ".git/index"), "not an index\n");
        expect(sandbox.git(sandbox.root, "rev-parse", "--show-toplevel")).toBe(sandbox.root);
        const indexed = treeState(sandbox.root);
        expectRootFailure(sandbox, "$ROOT/docs");
        expect(treeState(sandbox.root)).toEqual(indexed);

        // Git itself now reports no repository, despite the .git directory.
        rmSync(join(sandbox.root, ".git/HEAD"));
        const discovery = Bun.spawnSync(
          ["git", "-C", sandbox.root, "rev-parse", "--show-toplevel"],
          {
            env: sandbox.env,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        expect(discovery.exitCode).toBe(128);
        expect(discovery.stderr.toString()).toContain("not a git repository");
        const damaged = treeState(sandbox.root);
        expectRootFailure(sandbox, "$ROOT/docs");
        expect(treeState(sandbox.root)).toEqual(damaged);
      },
    );
  });

  test("check, fix, doc mutations and live spec commands remain Git-only", () => {
    withSandbox({ setup: "empty", files: FILES }, (sandbox) => {
      const before = treeState(sandbox.root);
      const commands = [
        ["check"],
        ["check", "--only=doc,index,fmt"],
        ["fix"],
        ["fix", "--dry-run"],
        ["doc", "new", "docs/new.md", "--description=New document"],
        ["doc", "new", "docs/new.md", "--description=New document", "--dry-run"],
        ["doc", "mv", GUIDE, "docs/moved.md"],
        ["doc", "mv", GUIDE, "docs/moved.md", "--dry-run"],
        ["spec", "init"],
        ["spec", "new", "new-change", "--kind=feature"],
        ["spec", "delta-init", "chg-k9m2p4", "req-a1b2c3"],
        ["spec", "index"],
        ["spec", "context", SRC_PATH],
        ["spec", "query", "RFC-001"],
        ["spec", "status"],
        ["spec", "approve", "chg-k9m2p4", "--digest=sha256:" + "0".repeat(64)],
        ["spec", "amend", "chg-k9m2p4", "--reason=Test Git boundary"],
        ["spec", "close", "chg-k9m2p4", "--apply"],
        ["spec", "history", "chg-k9m2p4"],
        ["spec", "check", "--fix-anchors"],
        ["spec", "check-diff", "HEAD~1..HEAD"],
        ["spec", "audit"],
        ["spec", "check-anchors", "test:" + TEST_PATH + "::caps attempts"],
      ];
      for (const args of commands) {
        const result = sandbox.invoke({ argv: ["--root", "$ROOT", ...args, "--format=json"] });
        if (result.code !== 1) throw new Error(args.join(" ") + ": " + JSON.stringify(result));
        const parsed: unknown = JSON.parse(result.stdout);
        // The legacy spec diagnostics are arrays; check-anchors and the
        // document commands use their own envelopes.
        const diagnostics =
          args[0] === "spec" && args[1] !== "check-anchors"
            ? (parsed as unknown[])
            : (record(parsed).diagnostics as unknown[]);
        const expectedCode =
          args[0] === "check"
            ? "CHECK_ERROR"
            : args[0] === "spec"
              ? "SPEC_ERROR"
              : "DOC_WRITE_ERROR";
        expect(diagnostics.map(record).map((item) => item.code)).toEqual([expectedCode]);
        if (args[0] !== "check" && args[1] !== "check-anchors")
          expect(String(record(diagnostics[0]).message)).toContain("Not inside a Git worktree.");
      }
      expect(treeState(sandbox.root)).toEqual(before);
    });
  });
});
