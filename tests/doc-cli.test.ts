import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync, symlinkSync } from "node:fs";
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
  NEW_SPEC,
  OLD_CONFIG,
  OLD_SPEC,
  REQUIREMENT,
  SRC_PATH,
  TEST_PATH,
  WORKING_CONFIG,
} from "./doc-fixture.ts";
import { record, withSandbox, type Invocation, type Sandbox } from "./contract-freeze-support.ts";

function invoke(sandbox: Sandbox, ...argv: string[]): Invocation {
  return sandbox.invoke({ argv: ["--root", "$ROOT", "doc", ...argv] });
}

function json<T>(sandbox: Sandbox, ...argv: string[]): T {
  const result = invoke(sandbox, ...argv, "--format=json");
  if (result.code !== 0)
    throw new Error(`doc ${argv.join(" ")} failed: ${result.stdout}\n${result.stderr}`);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as T;
}

function find(sandbox: Sandbox, ...filters: string[]): DocFindResult["matches"] {
  return json<DocFindResult>(sandbox, "find", ...filters).matches;
}

describe("read-only doc CLI", () => {
  test("schema/version retain the four read-only leaves alongside doc new and mv; human and JSON are supported", () => {
    withSandbox({ setup: "repo", files: FILES }, (sandbox) => {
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
        const outside = invoke(sandbox, "find", "--format=json");
        expect(outside.code).toBe(1);
        expect(record(JSON.parse(outside.stdout)).error_class).toBe("diagnostic");
        sandbox.git(sandbox.root, "init", "--template=", "-b", "main");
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
