import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { AUTO_INDEX_END, AUTO_INDEX_START } from "../src/doc/auto-index.ts";
import type { DocMoveResult } from "../src/doc/move.ts";
import type { SpecChange } from "../src/dsl/spec-contracts.ts";
import {
  canonicalRequirementHash,
  canonicalSpecDigest,
  deriveSpecState,
} from "../src/spec/digest.ts";
import { renderSpecChange } from "../src/spec/lifecycle.ts";
import { parseSpecMarkdown } from "../src/spec/markdown.ts";
import { parseSpecConfig } from "../src/spec/pure.ts";
import { withSandbox, type Files, type Sandbox } from "./contract-freeze-support.ts";

const OLD = "docs/guides/old.md";
const NEW = "docs/tutorials/deep/new.md";
const CONFIG = "specs/vasco-spec.ts";
const LIVE = "specs/domains/behavior.md";
const DIR = "specs/changes/chg-123456-example";
const MD = DIR + "/spec.md";
const META = DIR + "/spec.ts";
const ROOT_INDEX = "docs/INDEX.md";

function page(title: string, body = ""): string {
  return (
    "---\ndescription: " + title + "\n---\n# " + title + "\n" + (body ? "\n" + body + "\n" : "")
  );
}

function index(title: string, manual = "Manual navigation."): string {
  return (
    "---\ntype: docs_index\ndescription: " +
    title +
    "\n---\n# " +
    title +
    "\n\n" +
    manual +
    "\n\n" +
    AUTO_INDEX_START +
    "\n" +
    AUTO_INDEX_END +
    "\n\nKeep this footer.\n"
  );
}

function config(paths: readonly string[]): string {
  return (
    'import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig(' +
    JSON.stringify({ version: 1, areas: { example: { paths: ["src/**"], specs: paths } } }) +
    ");\n"
  );
}

function read(sandbox: Sandbox, path: string): string {
  return readFileSync(join(sandbox.root, path), "utf8");
}

function git(sandbox: Sandbox, ...args: string[]): string {
  return sandbox.git(sandbox.root, ...args);
}

function status(sandbox: Sandbox): string {
  return git(sandbox, "status", "--porcelain=v1", "--untracked-files=all");
}

function run(sandbox: Sandbox, ...args: string[]) {
  return sandbox.invoke({ argv: ["--root", "$ROOT", ...args] });
}

function mv(sandbox: Sandbox, from = OLD, to = NEW, ...flags: string[]): DocMoveResult {
  const result = run(sandbox, "doc", "mv", from, to, "--format=json", ...flags);
  expect(result.stderr).toBe("");
  if (result.stdout === "") throw new Error("No JSON output from doc mv.");
  const plan = JSON.parse(result.stdout) as DocMoveResult;
  expect(result.code).toBe(plan.ok ? 0 : 1);
  expect(plan.plan_digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(plan.move.from).toBe(from.replaceAll("$TMP", sandbox.dir));
  expect(plan.move.to).toBe(to.replaceAll("$TMP", sandbox.dir));
  if (plan.ok) expect(plan.conflicts).toEqual([]);
  else {
    expect(plan.error_class).toBe("conflict");
    expect(plan.conflicts.length).toBeGreaterThan(0);
  }
  return plan;
}

function refused(sandbox: Sandbox, from = OLD, to = NEW, ...flags: string[]): DocMoveResult {
  const before = status(sandbox);
  const stage = git(sandbox, "ls-files", "--stage");
  const plan = mv(sandbox, from, to, ...flags);
  expect(plan.ok).toBe(false);
  expect(status(sandbox)).toBe(before);
  expect(git(sandbox, "ls-files", "--stage")).toBe(stage);
  return plan;
}

function assertBytes(sandbox: Sandbox, files: Files): void {
  for (const [path, text] of Object.entries(files)) expect(read(sandbox, path)).toBe(text);
}

function outsideMarkers(source: string): string {
  return (
    source.slice(0, source.indexOf(AUTO_INDEX_START) + AUTO_INDEX_START.length) +
    source.slice(source.indexOf(AUTO_INDEX_END))
  );
}

const META_BASE: SpecChange = {
  version: 1,
  id: "chg-123456",
  title: "Navigation fixture",
  kind: "other",
  areas: [],
  targets: [],
  created: "2026-01-01T00:00:00Z",
};

function receipt(meta: SpecChange, text: string): SpecChange {
  return {
    ...meta,
    approved: {
      digest: canonicalSpecDigest(text, meta),
      blob: "a".repeat(40),
      at: "2026-01-02T00:00:00Z",
      by: "Fixture Reviewer",
    },
  };
}

function line(text: string, needle: string): number {
  const lineIndex = text.split("\n").findIndex((value) => value.includes(needle));
  if (lineIndex < 0) throw new Error("Missing fixture line " + needle);
  return lineIndex + 1;
}

describe("doc mv transaction and Markdown destinations", () => {
  test("tracked move with exact dry-run digest, self-relative links, both ancestor indexes, and clean full check", () => {
    const oldIndex = "docs/guides/INDEX.md";
    const newIndex = "docs/tutorials/INDEX.md";
    const untouchedIndex = "docs/other/INDEX.md";
    const files = {
      [ROOT_INDEX]: index("Documentation", "[Manual guide](guides/old.md#usage)"),
      [oldIndex]: index("Guides"),
      [newIndex]: index("Tutorials"),
      [untouchedIndex]: index("Other"),
      [OLD]: page(
        "Guide",
        [
          "## Usage",
          "",
          "[Home](../../README.md#home \"Home title\") [Sibling](sibling.md#topic 'Sibling title')",
          "[Self](old.md#L1-L3) [Local](#usage) [Root](/docs/guides/old.md#usage)",
          "[Directory](../guides/) [Query](sibling.md?mode=one#topic)",
          "[Ref][sibling]",
          "",
          "[sibling]: <sibling.md#topic> (Reference title)",
        ].join("\n"),
      ),
      "docs/guides/sibling.md": page("Sibling", "## Topic\n\n[Guide](old.md#usage)"),
      "docs/tutorials/deep/keep.md": page("Keep"),
      "docs/other/page.md": page("Other page"),
      "README.md": '# Home\n\n[Guide](docs/guides/old.md#usage "Read the guide")\n',
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      expect(run(sandbox, "fix", "--only=index", "--format=json").code).toBe(0);
      git(sandbox, "add", "-A");
      git(sandbox, "commit", "-m", "Index checkpoint");
      const baseline = Object.fromEntries(
        Object.keys(files).map((path) => [path, read(sandbox, path)]),
      );
      expect(run(sandbox, "check", "--format=json").code).toBe(0);
      const dry = mv(sandbox, OLD, NEW, "--dry-run");
      expect(dry.ok).toBe(true);
      expect(dry.dryRun).toBe(true);
      expect(dry.move.method).toBe("git mv");
      expect(dry.indexUpdates).toEqual([ROOT_INDEX, oldIndex, newIndex]);
      expect(dry.editorialTrailerHint).toBe(null);
      expect(dry.unrewrittenMentions).toEqual([]);
      expect(mv(sandbox, OLD, NEW, "--dry-run")).toEqual(dry);
      expect(existsSync(join(sandbox.root, NEW))).toBe(false);
      assertBytes(sandbox, baseline);
      expect(status(sandbox)).toBe("");

      const real = mv(sandbox, OLD, NEW, "--plan-digest", dry.plan_digest);
      expect(real).toEqual({ ...dry, dryRun: false });
      expect(existsSync(join(sandbox.root, OLD))).toBe(false);
      expect(read(sandbox, NEW)).toBe(
        files[OLD]
          .replace("../../README.md#home", "../../../README.md#home")
          .replaceAll("sibling.md", "../../guides/sibling.md")
          .replace("old.md#L1-L3", "new.md#L1-L3")
          .replace("/docs/guides/old.md#usage", "/docs/tutorials/deep/new.md#usage")
          .replace("[Directory](../guides/)", "[Directory](../../guides/)"),
      );
      expect(read(sandbox, "README.md")).toBe(files["README.md"].replace(OLD, NEW));
      expect(read(sandbox, "docs/guides/sibling.md")).toContain(
        "[Guide](../tutorials/deep/new.md#usage)",
      );
      expect(read(sandbox, ROOT_INDEX)).toContain("[Manual guide](tutorials/deep/new.md#usage)");
      expect(read(sandbox, ROOT_INDEX)).toContain("[Guide](tutorials/deep/new.md)");
      expect(read(sandbox, oldIndex)).not.toContain("old.md");
      expect(read(sandbox, oldIndex)).not.toContain("new.md");
      expect(read(sandbox, newIndex)).toContain("[Guide](deep/new.md)");
      for (const path of [oldIndex, newIndex])
        expect(outsideMarkers(read(sandbox, path))).toBe(outsideMarkers(baseline[path]!));
      expect(read(sandbox, untouchedIndex)).toBe(baseline[untouchedIndex]!);
      expect(git(sandbox, "diff", "--cached", "--name-status", "-M")).toBe(
        "R100\t" + OLD + "\t" + NEW,
      );
      const check = run(sandbox, "check", "--format=json");
      if (check.code !== 0) throw new Error(check.stdout + check.stderr);
      expect(check.code).toBe(0);
    });
  });

  test("untracked source and untracked inbound links; skip unstaged deletions and leave Git index untouched", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          "README.md": "# Intro\n\n[Guide](docs/guides/old.md)\n",
          "docs/deleted.md": "[Guide](guides/old.md)\n",
        },
      },
      (sandbox) => {
        rmSync(join(sandbox.root, "docs/deleted.md"));
        sandbox.write({
          [OLD]: page("Guide", "[Home](../../README.md)"),
          "outside.md": "[Untracked](docs/guides/old.md#L1)\n",
        });
        const stage = git(sandbox, "ls-files", "--stage");
        const dry = mv(sandbox, OLD, NEW, "--dry-run");
        expect(dry.ok).toBe(true);
        expect(dry.move.method).toBe("rename");
        expect(existsSync(join(sandbox.root, "docs/tutorials"))).toBe(false);
        expect(dry.edits.map((edit) => edit.path)).not.toContain("docs/deleted.md");
        expect(mv(sandbox, OLD, NEW, "--plan-digest=" + dry.plan_digest)).toEqual({
          ...dry,
          dryRun: false,
        });
        expect(read(sandbox, "outside.md")).toBe("[Untracked](docs/tutorials/deep/new.md#L1)\n");
        expect(read(sandbox, NEW)).toBe(page("Guide", "[Home](../../../README.md)"));
        expect(git(sandbox, "ls-files", "--stage")).toBe(stage);
        expect(status(sandbox)).toContain("?? " + NEW);
        expect(existsSync(join(sandbox.root, OLD))).toBe(false);
        expect(existsSync(join(sandbox.root, "docs/deleted.md"))).toBe(false);
      },
    );
  });

  test("surgical original offsets in heading/list/quote/multiline/reference links, with BOM/CRLF and literal lookalikes", () => {
    const source =
      "\uFEFF" +
      [
        "# [Heading](/docs/guides/old.md#L1) ###",
        "",
        "> - [Multiline](",
        ">     </docs/guides/old.md#L2>",
        '>     "Title with docs/guides/old.md")',
        ">   [Again][guide] and [collapsed][] and [shortcut]",
        "",
        "- [Image inside link ![image](/docs/guides/old.md)](/docs/guides/old.md)",
        "[angle](<docs/guides/old.md?x=1#L3> 'Title') [encoded](docs/guides/%6Fld.md#L4)",
        "[entity](docs/guides/old.md&#35;L1) [escaped](docs/guides/old.md\\#L2)",
        "",
        "[guide]:",
        "  <docs/guides/old.md#L1>",
        '  "Reference title"',
        "[collapsed]: /docs/guides/old.md",
        "[shortcut]: docs/guides/old.md",
        "[unused]: docs/guides/old.md",
        "",
        "`[literal](docs/guides/old.md)` [real](docs/guides/old.md)  ",
        "",
        "    [indented](docs/guides/old.md)",
        "",
        "```md",
        "[fence](docs/guides/old.md)",
        "[fake]: docs/guides/old.md",
        "```",
        "",
        "<div>",
        "[html](docs/guides/old.md)",
        "</div>",
        "",
        "<!-- [comment](docs/guides/old.md) -->",
        "[remote](https://example.invalid/docs/guides/old.md)",
        "[not the same](Docs/guides/old.md)",
        "Bare docs/guides/old.md.",
      ].join("\r\n") +
      "\r\n";
    const to = "docs/a path (one)#note.md";
    const encoded = "docs/a%20path%20%28one%29%23note.md";
    const expected = source
      .split("\r\n")
      .map((text, i) => {
        if ([0, 3, 7, 8, 9, 12, 14, 15, 16].includes(i))
          return text.replaceAll(OLD, encoded).replace("docs/guides/%6Fld.md", encoded);
        if (i === 18) return text.replace("[real](" + OLD, "[real](" + encoded);
        return text;
      })
      .join("\r\n");
    withSandbox(
      {
        setup: "repo",
        files: {
          [OLD]: page("Guide"),
          "notes.md": source,
        },
      },
      (sandbox) => {
        const plan = mv(sandbox, OLD, to);
        if (!plan.ok) throw new Error(JSON.stringify(plan.conflicts));
        expect(read(sandbox, "notes.md")).toBe(expected);
        expect(read(sandbox, to)).toBe(page("Guide"));
        expect(plan.unrewrittenMentions.some((m) => m.file === "notes.md" && m.line === 5)).toBe(
          true,
        ); // title
        for (const n of [19, 21, 24, 25, 29, 32, 33, 35])
          expect(plan.unrewrittenMentions.some((m) => m.file === "notes.md" && m.line === n)).toBe(
            true,
          );
      },
    );
  });
});

describe("doc mv protected scope and inbound links", () => {
  test("refuse endpoints in HEAD/worktree Spec Set or any specs/ path, missing, wrong case, existing, directories, traversal and same path", () => {
    const headOnly = "docs/legacy/contract.md";
    const worktreeOnly = "docs/fresh/contract.md";
    const files = {
      [OLD]: page("Guide"),
      [headOnly]: "# Legacy\n",
      [worktreeOnly]: "# Fresh\n",
      [CONFIG]: config(["docs/legacy/"]),
      "specs/README.md": "# Spec map\n",
      "specs/archive/note.md": "# Archive\n",
      "specs/template.md": "# Template\n",
      "docs/occupied.md": "",
      "docs/deleted.md": "# Deleted\n",
      "docs/deleted-folder.md/note.md": "# Deleted folder\n",
      "docs/deleted-parent.md": "# Deleted parent\n",
      "docs/dir.md/child.md": "# Child\n",
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ [CONFIG]: config(["docs/fresh/"]) });
      rmSync(join(sandbox.root, "docs/deleted.md"));
      rmSync(join(sandbox.root, "docs/deleted-folder.md"), { recursive: true });
      rmSync(join(sandbox.root, "docs/deleted-parent.md"));
      symlinkSync("missing.md", join(sandbox.root, "docs/dangling.md"));
      symlinkSync("guides", join(sandbox.root, "docs/linked"));
      const before = status(sandbox);
      for (const path of [
        headOnly,
        worktreeOnly,
        "specs/README.md",
        "specs/archive/note.md",
        "specs/template.md",
      ])
        expect(
          refused(sandbox, path, NEW).conflicts.some((d) => d.code === "DOC_MOVE_SPEC_SET"),
        ).toBe(true);
      for (const path of [
        "docs/legacy/new.md",
        "docs/fresh/new.md",
        "specs/new.md",
        "specs/changes/chg-123456-example/note.md",
        "specs/archive/new.md",
      ])
        expect(
          refused(sandbox, OLD, path, "--dry-run").conflicts.some(
            (d) => d.code === "DOC_MOVE_SPEC_SET",
          ),
        ).toBe(true);
      for (const path of [
        "docs/guides/Old.md",
        "docs/deleted.md",
        "docs/dir.md",
        "docs/dangling.md",
        "../escape.md",
        "$TMP/outside.md",
        "docs/linked/old.md",
      ])
        refused(sandbox, path, NEW);
      for (const path of [
        OLD,
        "docs/occupied.md",
        "docs/deleted.md",
        "docs/deleted-folder.md",
        "docs/deleted-parent.md/new.md",
        "docs/dir.md",
        "docs/dangling.md",
        "docs/linked/new.md",
        "../escape.md",
        "$TMP/outside.md",
        ".git/new.md",
      ])
        refused(sandbox, OLD, path, "--dry-run");
      expect(read(sandbox, OLD)).toBe(files[OLD]);
      expect(status(sandbox)).toBe(before);
      expect(existsSync(join(sandbox.root, NEW))).toBe(false);
    });
  });

  test("active change targets and path-valued refs (invalid under the frozen contract) fail closed, even for ignored packages", () => {
    withSandbox(
      { setup: "repo", files: { [OLD]: page("Guide"), ".gitignore": "specs/changes/\n" } },
      (sandbox) => {
        sandbox.write({
          [MD]: "# Draft\n",
          [META]: renderSpecChange({ ...META_BASE, targets: [OLD] }),
        });
        const target = refused(sandbox);
        expect(
          target.conflicts.some((d) => d.file === META && d.code === "DOC_MOVE_CHANGE_REFERENCE"),
        ).toBe(true);
        // A path-valued ref cannot be parsed as a v1 change/ADR ref. Do not
        // silently omit the package from the safety inventory in that case.
        sandbox.write({ [META]: renderSpecChange({ ...META_BASE, refs: [OLD] }) });
        const ref = refused(sandbox, OLD, NEW, "--dry-run");
        expect(ref.conflicts.some((d) => d.file === META && d.message.includes("refs"))).toBe(true);
        // A local ADR identity is also a conservative reference conflict
        // when a similarly named page is being moved outside the Spec Set.
        const decision = "docs/adr-123456-guide.md";
        sandbox.write({
          [decision]: page("Decision"),
          [META]: renderSpecChange({ ...META_BASE, refs: ["adr-123456"] }),
        });
        expect(
          refused(sandbox, decision, NEW).conflicts.some(
            (d) => d.file === META && d.code === "DOC_MOVE_CHANGE_REFERENCE",
          ),
        ).toBe(true);
        expect(read(sandbox, OLD)).toBe(page("Guide"));
      },
    );
  });

  test("all Approved/Amended and frozen RequirementBlock link locations are reported, including reference uses and definitions", () => {
    const amendedDir = "specs/changes/chg-234567-amended";
    const amended = { ...META_BASE, id: "chg-234567" };
    const approvedText =
      "# Approved\n\n[One](/" + OLD + ")\n[Two][ref]\n\n[ref]: /" + OLD + "#L1\n";
    const amendedText = "# Amended\n\n[Three](/" + OLD + ")\n";
    const amendedMeta = receipt(amended, "# Before amendment\n");
    expect(deriveSpecState(amendedMeta, canonicalSpecDigest(amendedText, amendedMeta))).toBe(
      "Amended",
    );
    const livingText =
      [
        "# Behavior",
        "",
        "[external definition]: /" + OLD,
        "",
        "### req-123456: Requirement",
        "",
        "> [Direct](/" + OLD + "#L1)",
        "> [Use][external definition]",
        "",
        "[inside definition]: /" + OLD,
        "",
        "## Appendix",
        "",
        "[Outside][inside definition]",
      ].join("\n") + "\n";
    const evidence = DIR + "/evidence/notes.md";
    const files = {
      [OLD]: page("Guide"),
      [LIVE]: livingText,
      [MD]: approvedText,
      [META]: renderSpecChange(receipt(META_BASE, approvedText)),
      [amendedDir + "/spec.md"]: amendedText,
      [amendedDir + "/spec.ts"]: renderSpecChange(amendedMeta),
      ".gitignore": "**/evidence/\n",
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const evidenceText = "[Evidence](/" + OLD + ")\n";
      sandbox.write({ [evidence]: evidenceText });
      const dry = refused(sandbox, OLD, NEW, "--dry-run");
      const locations = dry.conflicts.map((d) => [d.file, d.line, d.code]);
      expect(locations).toEqual([
        [evidence, 1, "DOC_MOVE_APPROVED_LINK"],
        [MD, 3, "DOC_MOVE_APPROVED_LINK"],
        [MD, 4, "DOC_MOVE_APPROVED_LINK"],
        [MD, 6, "DOC_MOVE_APPROVED_LINK"],
        [amendedDir + "/spec.md", 3, "DOC_MOVE_APPROVED_LINK"],
        [LIVE, line(livingText, "[Direct]"), "DOC_MOVE_REQUIREMENT_LINK"],
        [LIVE, line(livingText, "[Use]"), "DOC_MOVE_REQUIREMENT_LINK"],
        [LIVE, line(livingText, "[inside definition]:"), "DOC_MOVE_REQUIREMENT_LINK"],
      ]);
      const real = refused(sandbox);
      expect(real.conflicts).toEqual(dry.conflicts);
      const human = run(sandbox, "doc", "mv", OLD, NEW, "--dry-run");
      expect(human.code).toBe(1);
      for (const [file, n] of locations) expect(human.stderr).toContain(file + ":" + n);
      assertBytes(sandbox, { ...files, [evidence]: evidenceText });
      expect(existsSync(join(sandbox.root, NEW))).toBe(false);
    });
  });

  test("Draft navigation and Living Spec prose are allowed, with editorial hint, unchanged requirement hashes and approval digests", () => {
    const legacy = "docs/legacy.md";
    const draftDir = "specs/changes/chg-234567-draft";
    const draftMd = draftDir + "/spec.md";
    const draftMeta = renderSpecChange({ ...META_BASE, id: "chg-234567" });
    const approvedText = "# Approved\n\nReviewed behavior.\n";
    const approved = receipt(META_BASE, approvedText);
    const live =
      [
        "# Behavior",
        "",
        "[Intro](/" + OLD + "#L1)",
        "",
        "### req-123456: Stable requirement",
        "",
        "Keep this requirement. `[literal](/" + OLD + ")`",
        "",
        "## Appendix",
        "",
        "[Appendix][guide]",
        "",
        "[guide]: /" + OLD + "#L2",
      ].join("\n") + "\n";
    const draft = "# Draft\n\n[Context](/" + OLD + ")\n";
    const files = {
      [OLD]: page("Guide"),
      [LIVE]: live,
      [legacy]: "# Legacy\n\n[Prose](/" + OLD + ")\n",
      [CONFIG]: config([legacy, "specs/"]),
      [MD]: approvedText,
      [META]: renderSpecChange(approved),
      [draftMd]: draft,
      [draftDir + "/spec.ts"]: draftMeta,
      [draftDir + "/notes.md"]: "# Notes\n\n[Context](/" + OLD + ")\n",
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ [CONFIG]: config(["specs/"]) }); // legacy is protected only by HEAD
      const dry = mv(sandbox, OLD, NEW, "--dry-run");
      expect(dry.ok).toBe(true);
      expect(dry.editorialTrailerHint).toContain("Vasco-Editorial:");
      const human = run(sandbox, "doc", "mv", OLD, NEW, "--dry-run");
      expect(human.code).toBe(0);
      expect(human.stdout).toContain("Vasco-Editorial:");
      expect(mv(sandbox, OLD, NEW, "--plan-digest", dry.plan_digest).ok).toBe(true);
      const hashes = (source: string) =>
        parseSpecMarkdown(LIVE, source, "living").requirements.map((block) =>
          canonicalRequirementHash(block.markdown),
        );
      expect(hashes(read(sandbox, LIVE))).toEqual(hashes(live));
      expect(read(sandbox, LIVE)).toBe(
        live
          .replace("[Intro](/" + OLD, "[Intro](/" + NEW)
          .replace("[guide]: /" + OLD, "[guide]: /" + NEW),
      );
      expect(read(sandbox, legacy)).toBe(files[legacy]!.replace(OLD, NEW));
      expect(read(sandbox, draftMd)).toBe(draft.replace(OLD, NEW));
      expect(read(sandbox, draftDir + "/notes.md")).toBe(
        files[draftDir + "/notes.md"]!.replace(OLD, NEW),
      );
      expect(read(sandbox, draftDir + "/spec.ts")).toBe(draftMeta);
      expect(read(sandbox, META)).toBe(files[META]!);
      expect(read(sandbox, MD)).toBe(approvedText);
      expect(canonicalSpecDigest(read(sandbox, MD), approved)).toBe(approved.approved!.digest);
    });
  });

  test("affected protected marker-enabled INDEX refuses the entire move even without an inbound link", () => {
    const protectedIndex = "docs/tutorials/INDEX.md";
    const files = {
      [OLD]: page("Guide"),
      [ROOT_INDEX]: index("Root"),
      [protectedIndex]: index("Protected"),
      [CONFIG]: config([protectedIndex]),
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ [CONFIG]: config([]) });
      const dry = refused(sandbox, OLD, NEW, "--dry-run");
      expect(
        dry.conflicts.some(
          (d) => d.file === protectedIndex && d.code === "DOC_MOVE_PROTECTED_INDEX",
        ),
      ).toBe(true);
      refused(sandbox);
      expect(read(sandbox, protectedIndex)).toBe(files[protectedIndex]!);
      expect(read(sandbox, ROOT_INDEX)).toBe(files[ROOT_INDEX]);
      expect(read(sandbox, OLD)).toBe(files[OLD]);
      expect(existsSync(join(sandbox.root, NEW))).toBe(false);
    });
  });

  test("an opted-in repository-root INDEX refreshes without cataloging active change packages", () => {
    const files = {
      [OLD]: page("Guide"),
      "INDEX.md": index("Navigation"),
      [MD]: "# Active\n",
      [META]: renderSpecChange(META_BASE),
      [DIR + "/notes.md"]: "# Evidence\n",
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const plan = mv(sandbox);
      expect(plan.ok).toBe(true);
      expect(plan.indexUpdates).toEqual(["INDEX.md"]);
      const actual = read(sandbox, "INDEX.md");
      expect(actual).toContain("[Guide](" + NEW + ")");
      expect(actual).not.toContain("specs/changes");
      expect(outsideMarkers(actual)).toBe(outsideMarkers(files["INDEX.md"]));
      expect(read(sandbox, MD)).toBe(files[MD]!);
      expect(read(sandbox, META)).toBe(files[META]!);
    });
  });
});

describe("doc mv symlinks and inert paths", () => {
  test("report every pointing symlink, including tracked deleted blobs, worktree chains and dangling targets", () => {
    const tracked = "docs/tracked.md";
    const changed = "docs/changed.md";
    const untracked = "docs/untracked.md";
    const chain = "docs/chain.md";
    const trackedChain = "docs/tracked-chain.md";
    withSandbox({ setup: "repo", files: { [OLD]: page("Guide") } }, (sandbox) => {
      symlinkSync("guides/old.md", join(sandbox.root, tracked));
      symlinkSync("guides/old.md", join(sandbox.root, changed));
      symlinkSync("tracked.md", join(sandbox.root, trackedChain));
      git(sandbox, "add", tracked, changed, trackedChain);
      git(sandbox, "commit", "-m", "Symlink checkpoint");
      rmSync(join(sandbox.root, tracked));
      rmSync(join(sandbox.root, changed));
      sandbox.write({ [changed]: "# Replacement\n" });
      symlinkSync(join(sandbox.root, OLD), join(sandbox.root, untracked));
      symlinkSync("untracked.md", join(sandbox.root, chain));
      const blockers = [chain, changed, tracked, trackedChain, untracked].toSorted();
      for (const flags of [[], ["--dry-run"]]) {
        const plan = refused(sandbox, OLD, NEW, ...flags);
        expect(
          plan.conflicts.filter((d) => d.code === "DOC_MOVE_SYMLINK").map((d) => d.file),
        ).toEqual(blockers);
      }
      expect(readlinkSync(join(sandbox.root, chain))).toBe("untracked.md");
      expect(read(sandbox, OLD)).toBe(page("Guide"));
      rmSync(join(sandbox.root, OLD));
      const dangling = refused(sandbox);
      expect(
        dangling.conflicts.filter((d) => d.code === "DOC_MOVE_SYMLINK").map((d) => d.file),
      ).toEqual(blockers);
    });
  });

  test("unrelated symlinks and symlink ancestors are not followed or rewritten", () => {
    const text = "[Link](/" + OLD + ")\n";
    withSandbox(
      {
        setup: "repo",
        files: {
          [OLD]: page("Guide"),
          "docs/redirect.md": text,
          "docs/redirect-dir/note.md": text,
          "README.md": text,
        },
      },
      (sandbox) => {
        const outside = join(sandbox.dir, "outside-files");
        sandbox.write({ "note.md": text }, outside);
        rmSync(join(sandbox.root, "docs/redirect.md"));
        rmSync(join(sandbox.root, "docs/redirect-dir"), { recursive: true });
        symlinkSync(join(outside, "note.md"), join(sandbox.root, "docs/redirect.md"));
        symlinkSync(outside, join(sandbox.root, "docs/redirect-dir"));
        symlinkSync(join(outside, "note.md"), join(sandbox.root, "untracked-link.md"));
        const result = mv(sandbox);
        expect(result.ok).toBe(true);
        expect(result.edits.map((edit) => edit.path)).toEqual(["README.md"]);
        expect(readFileSync(join(outside, "note.md"), "utf8")).toBe(text);
        expect(lstatSync(join(sandbox.root, "docs/redirect.md")).isSymbolicLink()).toBe(true);
        expect(lstatSync(join(sandbox.root, "docs/redirect-dir")).isSymbolicLink()).toBe(true);
      },
    );
  });

  test("only kinds.*.template tokens change; report literal app source, comments and non-template contract fields", () => {
    const template = "docs/templates/example.md";
    const to = "docs/templates/renamed (one).md";
    const source =
      [
        'import type { Example } from "' + template + '";',
        'import { defineSpecConfig } from "vasco/dsl";',
        "export default defineSpecConfig({",
        "  version: 1,",
        "  // template: '" + template + "'",
        "  areas: { example: { paths: ['" + template + "'], specs: ['specs/'] } },",
        "  kinds: {",
        "    other: { template /* keep comment */: '" + template + "', requireApproval: false },",
        '    "custom": { "tem\\u0070late": `' + template + "` },",
        '    untouched: { template: "docs/templates/other.md" },',
        "  },",
        "});",
      ].join("\n") + "\n";
    const app = 'export const template = "' + template + '";\n';
    const files = {
      [template]: page("Template"),
      "docs/templates/other.md": page("Other template"),
      [CONFIG]: source,
      "src/app.ts": app,
      "README.md": "[Template](" + template + ")\n",
    };
    withSandbox({ setup: "repo", files }, (sandbox) => {
      sandbox.write({ "src/untracked.ts": app });
      expect(parseSpecConfig(source).diagnostics).toEqual([]);
      const dry = mv(sandbox, template, to, "--dry-run");
      expect(dry.ok).toBe(true);
      expect(dry.unrewrittenMentions).toEqual([
        { file: CONFIG, line: 1 },
        { file: CONFIG, line: 5 },
        { file: CONFIG, line: 6 },
        { file: "src/app.ts", line: 1 },
        { file: "src/untracked.ts", line: 1 },
      ]);
      assertBytes(sandbox, { ...files, "src/untracked.ts": app });
      expect(mv(sandbox, template, to, "--plan-digest", dry.plan_digest).ok).toBe(true);
      const after = source
        .replace("template /* keep comment */: '" + template, "template /* keep comment */: '" + to)
        .replace("`" + template + "`", "`" + to + "`");
      expect(read(sandbox, CONFIG)).toBe(after);
      expect(parseSpecConfig(after).config.kinds?.other?.template).toBe(to);
      expect(parseSpecConfig(after).config.kinds?.custom?.template).toBe(to);
      expect(read(sandbox, "src/app.ts")).toBe(app);
      expect(read(sandbox, "src/untracked.ts")).toBe(app);
      expect(read(sandbox, "README.md")).toBe(
        "[Template](docs/templates/renamed%20%28one%29.md)\n",
      );
    });
  });
});

// Fault injection stays outside production: proxy only the fixture repository's
// Git subprocesses. Use the real Git for every ordinary query, and fail at
// known transaction boundaries to exercise real disk and index rollback.
function gitProxy(sandbox: Sandbox, script: string, vars: Record<string, string> = {}): void {
  const found = Bun.spawnSync(["sh", "-c", "command -v git"], {
    env: sandbox.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(found.exitCode).toBe(0);
  const gitPath = found.stdout.toString().trim();
  const bin = join(sandbox.dir, "proxy-bin");
  sandbox.write({ git: "#!/bin/sh\nset -eu\n" + script + '\nexec "$REAL_GIT" "$@"\n' }, bin);
  chmodSync(join(bin, "git"), 0o755);
  Object.assign(sandbox.env, {
    PATH: bin + ":" + sandbox.env.PATH,
    REAL_GIT: gitPath,
    TEST_REPO: sandbox.root,
    TEST_STATE: join(sandbox.dir, "transaction-state"),
    TEST_FROM: OLD,
    TEST_TO: NEW,
    ...vars,
  });
}

describe("doc mv compare-and-swap and rollback", () => {
  const files = {
    [OLD]: page("Guide", "[Home](../../README.md)"),
    "README.md": "# Home\n\n[Guide](" + OLD + ")\n",
    [ROOT_INDEX]: index("Root"),
    "src/unrelated.ts": "export const value = 1;\n",
  };

  test("stale digest is rejected when bytes change, even when planned edit paths are identical", () => {
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const dry = mv(sandbox, OLD, NEW, "--dry-run");
      expect(dry.ok).toBe(true);
      const changed = files["README.md"] + "\nExternal note.\n";
      sandbox.write({ "README.md": changed });
      const bad = refused(sandbox, OLD, NEW, "--plan-digest", dry.plan_digest);
      expect(bad.conflicts.some((d) => d.code === "DOC_MOVE_PLAN_DIGEST")).toBe(true);
      expect(bad.plan_digest).not.toBe(dry.plan_digest);
      assertBytes(sandbox, { ...files, "README.md": changed });
      expect(existsSync(join(sandbox.root, NEW))).toBe(false);
      const fresh = mv(sandbox, OLD, NEW, "--dry-run");
      expect(mv(sandbox, OLD, NEW, "--plan-digest", fresh.plan_digest).ok).toBe(true);
      expect(read(sandbox, "README.md")).toBe(changed.replace(OLD, NEW));
    });
  });

  test("refuse a concurrent edit after planning instead of overwriting it", () => {
    withSandbox({ setup: "repo", files }, (sandbox) => {
      gitProxy(
        sandbox,
        [
          'case " $* " in',
          '  *" ls-files --stage -z -- "*)',
          '    if [ -f "$TEST_STATE" ]; then',
          '      if [ "$(cat "$TEST_STATE")" = first ]; then',
          '        printf second > "$TEST_STATE"',
          '        printf "\\nConcurrent note.\\n" >> "$TEST_REPO/README.md"',
          "      fi",
          '    else printf first > "$TEST_STATE"; fi ;;',
          "esac",
        ].join("\n"),
      );
      const plan = mv(sandbox);
      expect(plan.ok).toBe(false);
      expect(
        plan.conflicts.some((d) => d.file === "README.md" && d.code === "DOC_MOVE_SNAPSHOT"),
      ).toBe(true);
      expect(read(sandbox, "README.md")).toBe(files["README.md"] + "\nConcurrent note.\n");
      expect(read(sandbox, OLD)).toBe(files[OLD]);
      expect(read(sandbox, ROOT_INDEX)).toBe(files[ROOT_INDEX]);
      expect(existsSync(join(sandbox.root, "docs/tutorials"))).toBe(false);
      expect(status(sandbox)).toBe("M README.md");
    });
  });

  test("rollback a tracked move and every applied edit when git mv reports failure after changing disk and index", () => {
    withSandbox({ setup: "repo", files }, (sandbox) => {
      const stagedSource = files[OLD] + "\nStaged source note.\n";
      const stagedReadme = files["README.md"] + "\nStaged readme note.\n";
      sandbox.write({
        [OLD]: stagedSource,
        "README.md": stagedReadme,
        "src/unrelated.ts": "export const value = 2;\n",
      });
      git(sandbox, "add", OLD, "README.md", "src/unrelated.ts");
      const unstagedSource = stagedSource + "\nUnstaged source note.\n";
      const unstagedReadme = stagedReadme + "\nUnstaged readme note.\n";
      sandbox.write({ [OLD]: unstagedSource, "README.md": unstagedReadme });
      const beforeStatus = status(sandbox);
      const beforeStage = git(sandbox, "ls-files", "--stage");
      gitProxy(
        sandbox,
        [
          'case " $* " in',
          '  *" mv -- $TEST_FROM $TEST_TO "*)',
          '    "$REAL_GIT" "$@"',
          '    test -f "$TEST_REPO/$TEST_TO"',
          '    grep -F "$TEST_TO" "$TEST_REPO/README.md" > /dev/null',
          '    printf moved > "$TEST_STATE"',
          '    echo "simulated failure after git mv" >&2',
          "    exit 1 ;;",
          "esac",
        ].join("\n"),
      );
      const failed = mv(sandbox);
      expect(failed.ok).toBe(false);
      expect(failed.conflicts.some((d) => d.code === "DOC_MOVE_GIT")).toBe(true);
      expect(readFileSync(join(sandbox.dir, "transaction-state"), "utf8")).toBe("moved");
      assertBytes(sandbox, {
        ...files,
        [OLD]: unstagedSource,
        "README.md": unstagedReadme,
        "src/unrelated.ts": "export const value = 2;\n",
      });
      expect(status(sandbox)).toBe(beforeStatus);
      expect(git(sandbox, "ls-files", "--stage")).toBe(beforeStage);
      expect(existsSync(join(sandbox.root, NEW))).toBe(false);
      expect(existsSync(join(sandbox.root, "docs/tutorials"))).toBe(false);
    });
  });

  test("rollback partial git mv (disk renamed before index commit) and an untracked rename on post-move failure", () => {
    for (const tracked of [true, false]) {
      withSandbox(
        {
          setup: "repo",
          files: tracked
            ? files
            : {
                "README.md": files["README.md"],
                [ROOT_INDEX]: files[ROOT_INDEX],
              },
        },
        (sandbox) => {
          if (!tracked) sandbox.write({ [OLD]: files[OLD] });
          const before = status(sandbox);
          const stage = git(sandbox, "ls-files", "--stage");
          gitProxy(
            sandbox,
            tracked
              ? [
                  'case " $* " in',
                  '  *" mv -- $TEST_FROM $TEST_TO "*)',
                  '    mv "$TEST_REPO/$TEST_FROM" "$TEST_REPO/$TEST_TO"',
                  '    printf partial > "$TEST_STATE"',
                  '    echo "simulated index write failure" >&2',
                  "    exit 1 ;;",
                  "esac",
                ].join("\n")
              : [
                  'case " $* " in',
                  '  *" ls-files --stage -z -- $TEST_FROM $TEST_TO "*)',
                  '    if [ -f "$TEST_REPO/$TEST_TO" ] && [ ! -f "$TEST_STATE" ]; then',
                  '      printf partial > "$TEST_STATE"',
                  '      echo "simulated post-move inspection failure" >&2',
                  "      exit 1",
                  "    fi ;;",
                  "esac",
                ].join("\n"),
          );
          const result = mv(sandbox);
          expect(result.ok).toBe(false);
          expect(result.conflicts.some((d) => d.code === "DOC_MOVE_ROLLBACK")).toBe(false);
          expect(readFileSync(join(sandbox.dir, "transaction-state"), "utf8")).toBe("partial");
          assertBytes(sandbox, {
            [OLD]: files[OLD],
            "README.md": files["README.md"],
            [ROOT_INDEX]: files[ROOT_INDEX],
          });
          expect(status(sandbox)).toBe(before);
          expect(git(sandbox, "ls-files", "--stage")).toBe(stage);
          expect(existsSync(join(sandbox.root, "docs/tutorials"))).toBe(false);
        },
      );
    }
  });

  test("invalid CLI arity or format cannot mutate", () => {
    withSandbox({ setup: "repo", files }, (sandbox) => {
      for (const args of [[], [OLD], [OLD, NEW, "extra"], [OLD, NEW, "--format=table"]])
        expect(run(sandbox, "doc", "mv", ...args).code).toBe(2);
      expect(status(sandbox)).toBe("");
      assertBytes(sandbox, files);
    });
  });
});
