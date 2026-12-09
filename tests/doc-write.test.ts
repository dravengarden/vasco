import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { AUTO_INDEX_END, AUTO_INDEX_START, DOC_INDEX, SPEC_MAP } from "../src/doc/auto-index.ts";
import type { DocWriteResult } from "../src/doc/fix.ts";
import { scanMarkdown } from "../src/doc/scanner.ts";
import type { SpecChange } from "../src/dsl/spec-contracts.ts";
import {
  canonicalRequirementHash,
  canonicalSpecDigest,
  normalizeSpecMarkdown,
} from "../src/spec/digest.ts";
import { renderSpecChange } from "../src/spec/lifecycle.ts";
import { parseSpecMarkdown } from "../src/spec/markdown.ts";
import { record, withSandbox, type Sandbox } from "./contract-freeze-support.ts";

const CONFIG = "specs/vasco-spec.ts";
const LIVING = "specs/domains/behavior.md";
const ADR = "specs/decisions/adr-123456-approach.md";
const DIR = "specs/changes/chg-123456-example";
const MD = DIR + "/spec.md";
const META = DIR + "/spec.ts";
const LEGACY = "docs/legacy-contract.md";
const FRESH = "docs/fresh-contract.md";
const OLD_INDEX = "docs/legacy/INDEX.md";
const NEW_INDEX = "docs/fresh/INDEX.md";
const GROUP_INDEX = "docs/guides/INDEX.md";
const GUIDE = "docs/guides/guide (one)#note.md";
const MANUAL_INDEX = "docs/manual/INDEX.md";
const EMPTY_INDEX = "docs/empty/INDEX.md";
const STALE = "- [Stale](missing.md)\n- 50 active changes\n";

function managed(before: string, body = STALE, after = "\nManual footer.\n"): string {
  return before + AUTO_INDEX_START + "\n" + body + AUTO_INDEX_END + "\n" + after;
}

function index(title: string, body = STALE): string {
  return managed(`---\ntype: docs_index\ndescription: Navigation\n---\n# ${title}\n\n`, body);
}

function page(title: string, category?: string): string {
  return `---\ndescription: Notes for ${title}\n${category === undefined ? "" : "category: " + category + "\n"}---\n# ${title}\n`;
}

function config(paths: readonly string[]): string {
  return (
    'import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig(' +
    JSON.stringify({ version: 1, areas: { example: { paths: ["src/**"], specs: paths } } }) +
    ");\n"
  );
}

function dirty(text: string): string {
  return "\uFEFF" + text.trimEnd().replace(/\n/g, "  \r\n") + "\t\r\n\r\n";
}

function read(sandbox: Sandbox, path: string): string {
  return readFileSync(join(sandbox.root, path), "utf8");
}

function run(sandbox: Sandbox, ...argv: string[]) {
  return sandbox.invoke({ argv: ["--root", "$ROOT", ...argv] });
}

function fixed(sandbox: Sandbox, ...flags: string[]): DocWriteResult {
  const result = run(sandbox, "fix", "--format=json", ...flags);
  if (result.code !== 0) throw new Error(result.stdout + result.stderr);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as DocWriteResult;
}

function newDoc(sandbox: Sandbox, path: string, ...flags: string[]): DocWriteResult {
  const result = run(sandbox, "doc", "new", path, "--format=json", ...flags);
  if (result.code !== 0) throw new Error(result.stdout + result.stderr);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as DocWriteResult;
}

function conflict(sandbox: Sandbox, path: string, ...flags: string[]): void {
  const result = run(
    sandbox,
    "doc",
    "new",
    path,
    "--description=Description",
    "--format=json",
    ...flags,
  );
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("");
  const parsed = record(JSON.parse(result.stdout));
  expect(parsed.ok).toBe(false);
  expect(parsed.error_class).toBe("conflict");
}

function managedBytes(source: string): string {
  return source.slice(
    source.indexOf(AUTO_INDEX_START) + AUTO_INDEX_START.length,
    source.indexOf(AUTO_INDEX_END),
  );
}

function outsideBytes(source: string): string {
  return (
    source.slice(0, source.indexOf(AUTO_INDEX_START) + AUTO_INDEX_START.length) +
    source.slice(source.indexOf(AUTO_INDEX_END))
  );
}

function status(sandbox: Sandbox): string {
  return sandbox.git(sandbox.root, "status", "--porcelain=v1", "--untracked-files=all");
}

function assertBytes(sandbox: Sandbox, files: Readonly<Record<string, string>>): void {
  for (const [path, source] of Object.entries(files)) expect(read(sandbox, path)).toBe(source);
}

const LIVE_TEXT =
  "# Behavior\n\n### req-123456: Behavior\n\nNormative requirement.\n" +
  "- Verified-by: test:tests/old.test.ts::checks behavior\n";
const CHANGE_TEXT = dirty("# Change\n\n## Verification\n- Verified-by: manual:Review receipt\n");
const CHANGE_META: SpecChange = {
  version: 1,
  id: "chg-123456",
  title: "Ongoing private change",
  kind: "other",
  areas: [],
  targets: [LIVING],
  created: "2026-01-01T00:00:00Z",
};
const CHANGE_DIGEST = canonicalSpecDigest(CHANGE_TEXT, CHANGE_META);
const APPROVED_META = {
  ...CHANGE_META,
  approved: {
    digest: CHANGE_DIGEST,
    blob: "a".repeat(40),
    at: "2026-01-02T00:00:00Z",
    by: "Fixture Reviewer",
  },
};
const PACKAGE = {
  [MD]: CHANGE_TEXT,
  [META]: dirty(renderSpecChange(APPROVED_META)),
  [DIR + "/evidence/note.md"]: dirty("# Evidence\n"),
  [DIR + "/evidence/receipt.txt"]: "Receipt \r\n\r\n",
};

describe("fix managed durable indexes", () => {
  test("dry run and index-only refresh preserve bytes outside markers, group metadata and never catalog active changes", () => {
    const originals = {
      [DOC_INDEX]: "\uFEFF" + index("Root").replaceAll("\n", "\r\n"),
      [GROUP_INDEX]: index("Guides"),
      [EMPTY_INDEX]: index("Empty"),
      [MANUAL_INDEX]: "# Manual index\n\nManual prose.\n",
      [OLD_INDEX]: index("Legacy protected index"),
      [NEW_INDEX]: index("Fresh protected index"),
      [SPEC_MAP]: managed("# Map\n\n", "- [Draft](" + MD.slice(6) + ")\n"),
      [GUIDE]: dirty(page("Read the guide", "tutorials")),
      "docs/guides/another.md": page("Other guide", "tutorials"),
      "docs/manual/page.md": page("Manual page"),
      "docs/no-index/note.md": page("No category index"),
      [LEGACY]: "# Legacy\n",
      [FRESH]: "# Fresh\n",
      [LIVING]: LIVE_TEXT,
      [ADR]: page("Chosen approach", "decisions"),
      ...PACKAGE,
    };
    withSandbox(
      {
        setup: "repo",
        files: { ...originals, [CONFIG]: config([LEGACY, OLD_INDEX, "specs/"]) },
      },
      (sandbox) => {
        sandbox.write({ [CONFIG]: config([FRESH, NEW_INDEX, "specs/"]) });
        // Tracked deletion and new durable document both affect the catalog.
        rmSync(join(sandbox.root, "docs/guides/another.md"));
        sandbox.write({ "docs/guides/fresh.md": page("Fresh guide", "tutorials") });
        const before: Record<string, string> = {
          ...originals,
          "docs/guides/fresh.md": page("Fresh guide", "tutorials"),
        };
        delete before["docs/guides/another.md"];
        const gitBefore = status(sandbox);
        const dry = fixed(sandbox, "--only=index", "--include-protected", "--dry-run");
        expect(dry.ok).toBe(true);
        expect(dry.dryRun).toBe(true);
        expect(dry.edits.map((edit) => edit.path)).toEqual([
          DOC_INDEX,
          EMPTY_INDEX,
          GROUP_INDEX,
          SPEC_MAP,
        ]);
        expect(dry.skipped.map((item) => item.file)).toEqual([NEW_INDEX, OLD_INDEX]);
        expect(dry.trailerHint).toBe(undefined);
        assertBytes(sandbox, before);
        expect(status(sandbox)).toBe(gitBefore);
        const applied = fixed(sandbox, "--only=index", "--include-protected");
        expect(applied).toEqual({ ...dry, dryRun: false });

        for (const path of [DOC_INDEX, GROUP_INDEX, EMPTY_INDEX, SPEC_MAP]) {
          const actual = read(sandbox, path);
          expect(outsideBytes(actual)).toBe(outsideBytes(before[path]!));
          const block = managedBytes(actual);
          expect(block).not.toContain("active changes");
          expect(block).not.toContain("missing.md");
          expect(block).not.toContain("chg-123456");
          expect(block).not.toContain("Evidence");
          expect(block).not.toContain("req-123456");
        }
        const rootBlock = managedBytes(read(sandbox, DOC_INDEX));
        expect(rootBlock).toContain(
          "[Read the guide](guides/guide%20%28one%29%23note.md) — Notes for Read the guide",
        );
        expect(rootBlock).toContain("[Guides](guides/INDEX.md)");
        expect(rootBlock).toContain("## tutorials");
        expect(rootBlock).toContain("## docs/manual"); // directory fallback
        expect(rootBlock).not.toContain("another.md");
        expect(rootBlock).toContain("[Fresh guide](guides/fresh.md)");
        const groupBlock = managedBytes(read(sandbox, GROUP_INDEX));
        expect(groupBlock).toContain("[Read the guide](guide%20%28one%29%23note.md)");
        expect(groupBlock).not.toContain("legacy-contract.md");
        const mapBlock = managedBytes(read(sandbox, SPEC_MAP));
        expect(mapBlock).toContain("[Legacy](../docs/legacy-contract.md)");
        expect(mapBlock).toContain("[Fresh](../docs/fresh-contract.md)");
        expect(mapBlock).toContain("[Behavior](domains/behavior.md)");
        expect(mapBlock).toContain("[Chosen approach](decisions/adr-123456-approach.md)");
        for (const [path, source] of Object.entries(before))
          if (!applied.edits.some((edit) => edit.path === path))
            expect(read(sandbox, path)).toBe(source);
        expect(existsSync(join(sandbox.root, "docs/no-index/INDEX.md"))).toBe(false);
        expect(existsSync(join(sandbox.root, EMPTY_INDEX))).toBe(true);
        const checked = run(sandbox, "check", "--only=index", "--format=json");
        // The protected indexes still carry their original stale links; the
        // generated navigation itself has no unreachable pages or bad links.
        expect(checked.code).toBe(1);
        const diagnostics = (
          JSON.parse(checked.stdout) as { diagnostics: { code: string; file: string }[] }
        ).diagnostics;
        expect(diagnostics.map((d) => [d.file, d.code])).toEqual([
          [NEW_INDEX, "INDEX_STALE_LINK"],
          [OLD_INDEX, "INDEX_STALE_LINK"],
        ]);
        expect(fixed(sandbox, "--only=index").edits).toEqual([]);
      },
    );
  });

  test("markerless, literal and ambiguous markers do not authorize replacing unrelated prose", () => {
    const literal =
      "# Literal\n\n```md\n" + AUTO_INDEX_START + "\nExample\n" + AUTO_INDEX_END + "\n```\n";
    const ambiguous = managed(
      "# Ambiguous\n\n",
      AUTO_INDEX_START + "\nNested\n" + AUTO_INDEX_END + "\n",
    );
    const files = {
      [DOC_INDEX]: index("Root"),
      [GROUP_INDEX]: literal,
      [MANUAL_INDEX]: ambiguous,
      "docs/page.md": page("Page"),
      "docs/manual/page.md": page("Manual"),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const result = fixed(sandbox, "--only=index");
      expect(result.edits.map((edit) => edit.path)).toEqual([DOC_INDEX]);
      expect(result.skipped.map((item) => [item.file, item.code])).toEqual([
        [MANUAL_INDEX, "DOC_INDEX_MARKERS"],
      ]);
      expect(read(sandbox, GROUP_INDEX)).toBe(literal);
      expect(read(sandbox, MANUAL_INDEX)).toBe(ambiguous);
    });
  });
});

describe("digest-safe formatter", () => {
  test("default fmt touches only ordinary docs/map; explicit opt-in preserves requirements, receipts, raw checkpoints and anchors", () => {
    const protectedFiles = {
      [LEGACY]: dirty("# Legacy\n\n### req-234567: Legacy\nKeep.\n"),
      [FRESH]: dirty("# Fresh\n\n### req-345678: Fresh\nKeep.\n"),
      [LIVING]: dirty(LIVE_TEXT),
      [ADR]: dirty(page("Decision")),
    };
    const ordinaryFiles = {
      [GUIDE]: dirty(page("Guide")),
      [SPEC_MAP]: dirty(managed("# Map\n\n")),
      [DOC_INDEX]: dirty(index("Root")),
    };
    const files = {
      ...ordinaryFiles,
      ...protectedFiles,
      ...PACKAGE,
      "README.md": dirty("# Outside docs\n"),
      "docs/spec.ts": "const untouched = true; \r\n\r\n",
      "tests/new.test.ts": 'import { test } from "bun:test";\ntest("checks behavior", () => {});\n',
      [CONFIG]: config([LEGACY, "specs/"]),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ [CONFIG]: config([FRESH, "specs/"]) });
      const beforeStatus = status(sandbox);
      // Prove there is an actual relocation suggestion which the formatter
      // must never act on, even when running the default index+fmt command.
      const check = run(sandbox, "spec", "check", "--json");
      expect(check.stdout).toContain("RELOCATED_TEST_ANCHOR");
      const dry = fixed(sandbox, "--only=fmt", "--dry-run");
      expect(dry.edits.map((e) => e.path)).toEqual(Object.keys(ordinaryFiles).toSorted());
      expect(dry.trailerHint).toBe(undefined);
      for (const path of [...Object.keys(protectedFiles), ...Object.keys(PACKAGE)])
        expect(dry.skipped.some((d) => d.file === path && d.code === "DOC_WRITE_PROTECTED")).toBe(
          true,
        );
      expect(status(sandbox)).toBe(beforeStatus);
      assertBytes(sandbox, { ...ordinaryFiles, ...protectedFiles, ...PACKAGE });
      const applied = fixed(sandbox, "--only=fmt");
      expect(applied).toEqual({ ...dry, dryRun: false });
      for (const [path, source] of Object.entries(ordinaryFiles))
        expect(read(sandbox, path)).toBe(normalizeSpecMarkdown(source));
      assertBytes(sandbox, protectedFiles);
      assertBytes(sandbox, PACKAGE);
      expect(read(sandbox, "README.md")).toBe(files["README.md"]);
      expect(read(sandbox, "docs/spec.ts")).toBe(files["docs/spec.ts"]);

      const editorialDry = fixed(sandbox, "--only=fmt", "--include-protected", "--dry-run");
      expect(editorialDry.edits.map((edit) => edit.path)).toEqual(
        Object.keys(protectedFiles).toSorted(),
      );
      expect(editorialDry.trailerHint).toContain("Vasco-Editorial:");
      const human = run(sandbox, "fix", "--only=fmt", "--include-protected", "--dry-run");
      expect(human.code).toBe(0);
      expect(human.stdout).toContain("Planned edits");
      expect(human.stdout).toContain("Skipped files");
      expect(human.stdout).toContain("Vasco-Editorial:");
      assertBytes(sandbox, protectedFiles);
      expect(fixed(sandbox, "--only=fmt", "--include-protected")).toEqual({
        ...editorialDry,
        dryRun: false,
      });
      for (const [path, before] of Object.entries(protectedFiles)) {
        const after = read(sandbox, path);
        expect(after).toBe(normalizeSpecMarkdown(before));
        const hashes = (text: string) =>
          parseSpecMarkdown(path, text, "living").requirements.map((block) =>
            canonicalRequirementHash(block.markdown),
          );
        expect(hashes(after)).toEqual(hashes(before));
      }
      assertBytes(sandbox, PACKAGE);
      expect(canonicalSpecDigest(read(sandbox, MD), APPROVED_META)).toBe(CHANGE_DIGEST);
      expect(sandbox.git(sandbox.root, "diff", "--name-only", "HEAD", "--", DIR)).toBe("");
      expect(read(sandbox, LIVING)).toContain("test:tests/old.test.ts::checks behavior");
      expect(fixed(sandbox, "--include-protected").trailerHint).toBe(undefined);
      expect(read(sandbox, LIVING)).toContain("test:tests/old.test.ts::checks behavior");
      assertBytes(sandbox, PACKAGE);
    });
  });

  test("skip one protected file whose whitespace would change parser recognition, then apply independent safe files", () => {
    // Trailing whitespace on the otherwise empty list item changes whether
    // the indented req heading belongs to that list in the frozen parser.
    const bad = "# Behavior\n\n-  \n  ### req-123456: Hidden requirement\n";
    const badPath = "specs/domains/unsafe.md";
    const good = dirty("# Another\n\n### req-456789: Stable\nKeep.\n");
    expect(parseSpecMarkdown(badPath, bad, "living").requirements.length).toBe(0);
    expect(
      parseSpecMarkdown(badPath, normalizeSpecMarkdown(bad), "living").requirements.length,
    ).toBe(1);
    withSandbox(
      {
        setup: "repo",
        files: { [badPath]: bad, [LIVING]: good, [GUIDE]: dirty(page("Guide")) },
      },
      (sandbox) => {
        const dry = fixed(sandbox, "--only=fmt", "--include-protected", "--dry-run");
        expect(dry.skipped.map((d) => [d.file, d.code])).toEqual([
          [badPath, "DOC_WRITE_REQUIREMENTS"],
        ]);
        expect(dry.edits.map((e) => e.path)).toEqual([GUIDE, LIVING]);
        expect(fixed(sandbox, "--only=fmt", "--include-protected")).toEqual({
          ...dry,
          dryRun: false,
        });
        expect(read(sandbox, badPath)).toBe(bad);
        expect(read(sandbox, LIVING)).toBe(normalizeSpecMarkdown(good));
        expect(read(sandbox, GUIDE)).toBe(page("Guide"));
      },
    );
  });

  test("unverifiable package approval skips only editorial candidates; scoped fix leaves other files alone", () => {
    const files = {
      [LIVING]: dirty(LIVE_TEXT),
      [GUIDE]: dirty(page("Guide")),
      "docs/other.md": dirty(page("Other")),
      [MD]: "# Package\n",
      [META]: "invalid metadata\n",
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const result = fixed(sandbox, "--only=fmt", "--include-protected", "docs/guides/", LIVING);
      expect(result.edits.map((e) => e.path)).toEqual([GUIDE]);
      expect(result.skipped.map((d) => [d.file, d.code])).toEqual([
        [LIVING, "DOC_WRITE_APPROVALS"],
      ]);
      expect(result.trailerHint).toBe(undefined);
      expect(read(sandbox, "docs/other.md")).toBe(files["docs/other.md"]);
      expect(read(sandbox, LIVING)).toBe(files[LIVING]);
      expect(read(sandbox, META)).toBe(files[META]!);
    });
  });

  test("symlink file, symlink ancestor and symlinked index are refused without preventing safe writes", () => {
    const files = {
      [GUIDE]: dirty(page("Guide")),
      "docs/link.md": dirty(page("Link")),
      "docs/linked/page.md": dirty(page("Page")),
      "docs/linked/INDEX.md": index("Index"),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const outside = join(sandbox.dir, "outside");
      sandbox.write(
        {
          "page.md": dirty(page("Page")),
          "INDEX.md": index("Outside"),
        },
        outside,
      );
      rmSync(join(sandbox.root, "docs/link.md"));
      symlinkSync(join(outside, "page.md"), join(sandbox.root, "docs/link.md"));
      rmSync(join(sandbox.root, "docs/linked"), { recursive: true });
      symlinkSync(outside, join(sandbox.root, "docs/linked"));
      const result = fixed(sandbox, "--include-protected");
      expect(result.edits.map((e) => e.path)).toEqual([GUIDE]);
      expect(result.skipped.map((d) => d.file)).toEqual([
        "docs/link.md",
        "docs/linked/INDEX.md",
        "docs/linked/page.md",
      ]);
      expect(
        result.skipped.every((d) => d.code === "DOC_WRITE_PATH" && /symlink/i.test(d.message)),
      ).toBe(true);
      expect(readlinkSync(join(sandbox.root, "docs/linked"))).toBe(outside);
      expect(readFileSync(join(outside, "page.md"), "utf8")).toBe(dirty(page("Page")));
      expect(readFileSync(join(outside, "INDEX.md"), "utf8")).toBe(index("Outside"));
      expect(fixed(sandbox, "--only=fmt", "docs/linked/page.md").skipped[0]?.file).toBe(
        "docs/linked/page.md",
      );
    });
  });

  test("invalid flags and traversal selectors cannot accidentally select the whole repository", () => {
    withSandbox({ setup: "repo", files: { [GUIDE]: dirty(page("Guide")) } }, (sandbox) => {
      for (const flags of [
        ["--only="],
        ["--only=index,,fmt"],
        ["--only=doc"],
        ["--format=table"],
        ["--fix-anchors"],
      ])
        expect(run(sandbox, "fix", ...flags).code).toBe(2);
      expect(fixed(sandbox, "../outside/page.md").edits).toEqual([]);
      expect(fixed(sandbox, "../outside/page.md").skipped.length).toBe(1);
      expect(read(sandbox, GUIDE)).toBe(dirty(page("Guide")));
      expect(status(sandbox)).toBe("");
    });
  });
});

describe("doc new", () => {
  test("dry run and atomic nearest-index scaffold; use quoted YAML data, a single H1 and default current status", () => {
    const files = {
      [DOC_INDEX]: index("Root", "- [Guides](guides/INDEX.md)\n"),
      [GROUP_INDEX]: index("Guides"),
      "docs/guides/deeper/INDEX.md": page("Unmanaged"),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const path = "docs/guides/deeper/new-dir/read [notes].md";
      const description = 'A "quoted": description # literal.';
      const flags = [
        "--description=" + description,
        "--category=research & help",
        "--title=Read [notes] & paths",
        "--status=draft",
      ];
      const dry = newDoc(sandbox, path, ...flags, "--dry-run");
      expect(dry.edits).toEqual([
        { path, actions: ["create"] },
        { path: GROUP_INDEX, actions: ["index"] },
      ]);
      expect(dry.dryRun).toBe(true);
      expect(existsSync(join(sandbox.root, "docs/guides/deeper/new-dir"))).toBe(false);
      assertBytes(sandbox, files);
      expect(status(sandbox)).toBe("");
      expect(newDoc(sandbox, path, ...flags)).toEqual({ ...dry, dryRun: false });
      const text = read(sandbox, path);
      expect(text).toBe(normalizeSpecMarkdown(text));
      const ast = scanMarkdown(text);
      expect(ast.frontmatter?.fields).toEqual({
        description,
        status: "draft",
        category: "research & help",
      });
      expect(ast.headings.map((h) => [h.level, h.text])).toEqual([[1, "Read [notes] & paths"]]);
      const group = read(sandbox, GROUP_INDEX);
      expect(group).toContain("[Read \\[notes\\] \\& paths](deeper/new-dir/read%20%5Bnotes%5D.md)");
      expect(group).toContain("## research \\& help");
      expect(outsideBytes(group)).toBe(outsideBytes(files[GROUP_INDEX]));
      expect(read(sandbox, DOC_INDEX)).toBe(files[DOC_INDEX]);
      expect(read(sandbox, "docs/guides/deeper/INDEX.md")).toBe(
        files["docs/guides/deeper/INDEX.md"],
      );
      const fallback = newDoc(
        sandbox,
        "docs/no-index/getting-started.md",
        "--description=Start here",
      );
      expect(fallback.edits.map((e) => e.path)).toEqual([
        "docs/no-index/getting-started.md",
        DOC_INDEX,
      ]);
      const created = scanMarkdown(read(sandbox, "docs/no-index/getting-started.md"));
      expect(created.frontmatter?.fields.status).toBe("current");
      expect(created.headings[0]?.text).toBe("Getting started");
      expect(existsSync(join(sandbox.root, "docs/no-index/INDEX.md"))).toBe(false);
      const checked = run(sandbox, "check", "--only=index,fmt", "--format=json");
      expect(checked.code).toBe(0);
    });
  });

  test("no managed index: create only the requested document, not missing indexes", () => {
    withSandbox({ setup: "repo", files: { [DOC_INDEX]: page("Unmanaged") } }, (sandbox) => {
      const result = newDoc(sandbox, "docs/topic/page.md", "--description=Page");
      expect(result.edits).toEqual([{ path: "docs/topic/page.md", actions: ["create"] }]);
      expect(read(sandbox, DOC_INDEX)).toBe(page("Unmanaged"));
      expect(existsSync(join(sandbox.root, "docs/topic/INDEX.md"))).toBe(false);
    });
  });

  test("refuses registered paths under either config, all specs paths, existing files and traversal", () => {
    const files = {
      [DOC_INDEX]: index("Root"),
      "docs/existing.md": "",
      [CONFIG]: config(["docs/legacy/"]),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ [CONFIG]: config(["docs/fresh/"]) });
      const before = status(sandbox);
      for (const path of [
        "docs/legacy/new.md",
        "docs/fresh/new.md",
        SPEC_MAP,
        "specs/archive/note.md",
        "specs/changes/chg-123456-example/evidence.md",
        "specs/template.md",
        "docs/existing.md",
        "../escape.md",
        "$TMP/escape.md",
        "docs/../../escape.md",
        ".git/new.md",
        "docs/spec.ts",
      ]) {
        conflict(sandbox, path);
        conflict(sandbox, path, "--dry-run");
      }
      expect(status(sandbox)).toBe(before);
      expect(read(sandbox, DOC_INDEX)).toBe(files[DOC_INDEX]);
      expect(read(sandbox, "docs/existing.md")).toBe("");
      expect(existsSync(join(sandbox.dir, "escape.md"))).toBe(false);
      expect(existsSync(join(sandbox.root, "docs/legacy"))).toBe(false);
      expect(existsSync(join(sandbox.root, "docs/fresh"))).toBe(false);
    });
  });

  test("protected nearest index (including HEAD-only) or symlink refuses the entire transaction", () => {
    const files = {
      [DOC_INDEX]: index("Root"),
      [GROUP_INDEX]: index("Protected"),
      [CONFIG]: config([GROUP_INDEX]),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ [CONFIG]: config([]) });
      conflict(sandbox, "docs/guides/new.md");
      conflict(sandbox, "docs/guides/new.md", "--dry-run");
      expect(existsSync(join(sandbox.root, "docs/guides/new.md"))).toBe(false);
      expect(read(sandbox, GROUP_INDEX)).toBe(files[GROUP_INDEX]);

      const outside = join(sandbox.dir, "outside");
      sandbox.write({ "INDEX.md": index("External"), "existing.md": page("External") }, outside);
      symlinkSync(join(outside, "existing.md"), join(sandbox.root, "docs/symlink.md"));
      symlinkSync(outside, join(sandbox.root, "docs/linked"));
      mkdirSync(join(sandbox.root, "docs/other"));
      symlinkSync(join(outside, "INDEX.md"), join(sandbox.root, "docs/other/INDEX.md"));
      for (const path of ["docs/symlink.md", "docs/linked/new.md", "docs/other/new.md"]) {
        conflict(sandbox, path);
        conflict(sandbox, path, "--dry-run");
      }
      expect(readFileSync(join(outside, "INDEX.md"), "utf8")).toBe(index("External"));
      expect(readFileSync(join(outside, "existing.md"), "utf8")).toBe(page("External"));
      expect(existsSync(join(outside, "new.md"))).toBe(false);
      expect(existsSync(join(sandbox.root, "docs/other/new.md"))).toBe(false);
      expect(read(sandbox, DOC_INDEX)).toBe(files[DOC_INDEX]);
    });
  });

  test("missing description, invalid metadata values and extra arguments do not create files", () => {
    withSandbox({ setup: "repo" }, (sandbox) => {
      for (const args of [
        ["docs/new.md"],
        ["docs/new.md", "--description="],
        ["docs/new.md", "--description=Page", "--status=invalid"],
        ["docs/new.md", "--description=Page", "--title=\n# Injected heading"],
        ["docs/new.md", "--description=Page", "--format=table"],
        ["docs/new.md", "extra", "--description=Page"],
      ])
        expect(run(sandbox, "doc", "new", ...args).code).toBe(2);
      expect(status(sandbox)).toBe("");
    });
  });
});
