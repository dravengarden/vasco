import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UnifiedCheckResult } from "../src/cli/check.ts";
import { renderManagedGitignoreBlock } from "../src/core/context.ts";
import type { Diagnostic } from "../src/dsl/diagnostics.ts";
import type { CheckSpecResult } from "../src/spec/check.ts";
import { sourceRoot, withSandbox, type Sandbox } from "./cli-sandbox.ts";

const INDEX = "docs/INDEX.md";
const LIVING = "specs/domains/behavior.md";
const CONFIG = "specs/vasco-spec.ts";
const MAP = "specs/README.md";
const CHANGE = "specs/changes/chg-123456-behavior";
const META = CHANGE + "/spec.ts";

function index(body = ""): string {
  return ("---\ntype: docs_index\ndescription: Navigation\n---\n# Index\n\n" + body).replace(
    /\n*$/,
    "\n",
  );
}

function page(body = "", fields = ""): string {
  return ("---\ndescription: Sample page\n" + fields + "---\n# Guide\n\n" + body).replace(
    /\n*$/,
    "\n",
  );
}

function living(body = ""): string {
  return "# Behavior\n\n### req-123456: Behavior\n\nA requirement.\n" + body;
}

function config(specs: readonly string[], required = false): string {
  return (
    'import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig(' +
    JSON.stringify({
      version: 1,
      areas: { behavior: { paths: ["src/**"], specs, requireSpec: required } },
    }) +
    ");\n"
  );
}

function run(sandbox: Sandbox, argv: readonly string[]) {
  return sandbox.invoke({ argv: ["--root", "$ROOT", ...argv] });
}

function check(sandbox: Sandbox, expectedCode: number, ...flags: string[]): UnifiedCheckResult {
  const result = run(sandbox, ["check", "--format=json", ...flags]);
  if (result.code !== expectedCode)
    throw new Error("Unexpected check exit: " + result.code + "\n" + result.stdout + result.stderr);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(expectedCode);
  const parsed = JSON.parse(result.stdout) as UnifiedCheckResult;
  expect(parsed.ok).toBe(expectedCode === 0);
  expect(Array.isArray(parsed.advisories)).toBe(true);
  return parsed;
}

function specCheck(sandbox: Sandbox, expectedCode: number, ...flags: string[]): CheckSpecResult {
  const result = run(sandbox, ["spec", "check", "--format=json", ...flags]);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(expectedCode);
  const parsed = JSON.parse(result.stdout) as CheckSpecResult;
  expect(parsed.ok).toBe(expectedCode === 0);
  return parsed;
}

function codes(result: { readonly diagnostics: readonly Diagnostic[] }): string[] {
  return result.diagnostics.map((d) => d.code);
}

function filesWith(result: UnifiedCheckResult, code: string): string[] {
  return result.diagnostics.filter((d) => d.code === code).map((d) => d.file);
}

function commit(sandbox: Sandbox, message: string): void {
  sandbox.git(sandbox.root, "add", "-A");
  sandbox.git(sandbox.root, "commit", "-m", message);
}

describe("unified read-only check", () => {
  test("full check shares graph traversal, resolves local paths and anchors, and is read-only", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("## Reading order\n\n[Topic](topic/INDEX.md)\n"),
          "docs/topic/INDEX.md": page("[Guide](guide%20(one).md)\n"),
          "docs/topic/guide (one).md": page(
            [
              "## Repeated title",
              "",
              "## Repeated title",
              "",
              '<a id="custom"></a> <a name="legacy"></a>',
              "",
              "[slug](#repeated-title-1) [id](#custom) [name](#legacy) [lines](#L1-L3)",
              "[code][code-ref] [absolute](/src/example.ts#L2) [directory](../../src/)",
              "[index](../INDEX.md#reading-order) [root](../../)",
              "[encoded name](../hash%23page.md#target)",
              "[web](https://example.invalid/home/help#fragment)",
              "![illustration](../asset.png)",
              "",
              "[code-ref]: ../../src/example.ts#L1-L2",
              "",
              "~~~md",
              "[example only](unavailable.md)",
              "~~~",
              "",
            ].join("\n"),
          ),
          "docs/hash#page.md": "---\ndescription: Encoded target\n---\n# Target\n",
          "docs/asset.png": "not inspected as text",
          "src/example.ts": "export const one = 1;\r\nexport const two = 2;\r\n",
        },
      },
      (sandbox) => {
        const head = sandbox.git(sandbox.root, "rev-parse", "HEAD");
        expect(check(sandbox, 0, "--strict")).toEqual({
          ok: true,
          diagnostics: [],
          advisories: [],
        });
        expect(run(sandbox, ["check"]).stdout).toBe("check ok\n");
        expect(check(sandbox, 0, "--only=doc,index,fmt").diagnostics).toEqual([]);
        expect(sandbox.git(sandbox.root, "status", "--porcelain=v1", "--untracked-files=all")).toBe(
          "",
        );
        expect(sandbox.git(sandbox.root, "rev-parse", "HEAD")).toBe(head);
        const help = run(sandbox, ["check", "--help"]);
        expect(help.code).toBe(0);
        expect(help.stdout).toContain("CI gates must run full vasco check, never --changed");
        for (const args of [
          ["--only="],
          ["--only=spec,unknown"],
          ["--only=doc,,index"],
          ["--format=table"],
          ["extra"],
        ])
          expect(run(sandbox, ["check", ...args]).code).toBe(2);
      },
    );
  });

  test("doc check reports broken local links, malformed fragments, leaked paths and unclosed fences", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Guide](guide.md)\n"),
          "docs/guide.md": page(
            [
              "[missing](missing.md)",
              "[escaping](../../outside.md)",
              "[not a directory](../src/file.ts/)",
              "[slug](#nonexistent)",
              "[line](../src/file.ts#L3)",
              "[reversed](../src/file.ts#L2-L1)",
              "[code slug](../src/file.ts#nonexistent)",
              "[zero](#L0)",
              "[encoded host](%2Fhome%2Fsample-user%2Fnote.md)",
              "",
              "User directory: /Users/sample-user/work",
              "Absolute example: C:\\Users\\sample-user\\work",
              "Local URL: file:///tmp/sample-note.md",
              "",
              "> ~~~markdown",
              "> [ignored link](inside-fence.md)",
              "",
              "Outside the quote.",
              "",
              "\x60\x60\x60md",
              "No closing marker.",
              "",
            ].join("\n"),
          ),
          "src/file.ts": "one\r\ntwo\n",
        },
      },
      (sandbox) => {
        // The doc graph is fully evaluated even if this is the only selected rule.
        const result = check(sandbox, 1, "--only=doc");
        expect(filesWith(result, "DOC_BROKEN_LINK").length).toBe(3);
        expect(filesWith(result, "DOC_BROKEN_ANCHOR").length).toBe(5);
        expect(filesWith(result, "DOC_HOST_PATH").length).toBe(4);
        expect(filesWith(result, "DOC_UNCLOSED_FENCE").length).toBe(2);
        expect(result.diagnostics.every((d) => d.line !== undefined)).toBe(true);
        expect(JSON.stringify(result)).not.toContain("sample-user");
        expect(JSON.stringify(result)).not.toContain("inside-fence.md");
        expect(check(sandbox, 0, "--only=index").diagnostics).toEqual([]);
      },
    );
  });

  test("missing descriptions warn by default and become errors only under strict", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Guide](guide.md)\n[Empty](blank.md)\n"),
          "docs/guide.md": "# Guide\n",
          "docs/blank.md": '---\ndescription: " "\n---\n# Blank\n',
          "README.md": "# No frontmatter requirement outside docs\n",
        },
      },
      (sandbox) => {
        const normal = check(sandbox, 0);
        expect(filesWith(normal, "DOC_DESCRIPTION_MISSING")).toEqual([
          "docs/blank.md",
          "docs/guide.md",
        ]);
        expect(normal.diagnostics.every((d) => d.severity === "warning")).toBe(true);
        const strict = check(sandbox, 1, "--strict");
        expect(strict.diagnostics).toEqual(
          normal.diagnostics.map((d) => ({ ...d, severity: "error" })),
        );
        expect(check(sandbox, 0, "--only=index,fmt", "--strict").diagnostics).toEqual([]);
      },
    );
  });

  test("strict warning allowances retain findings, preserve errors and never block advisories", () => {
    const metadata = [
      'import { defineSpecChange } from "vasco/dsl";',
      "export default defineSpecChange({",
      '  version: 1, id: "chg-123456", kind: "other", title: "Behavior",',
      '  areas: [], targets: [], created: "2000-01-01T00:00:00Z",',
      "});",
      "",
    ].join("\n");
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Guide](guide.md)\n"),
          "docs/guide.md": "# Guide\n",
          "AGENTS.md": "# Agent guide\n" + "line\n".repeat(150),
          [META]: metadata,
          [CHANGE + "/spec.md"]: "# Waiting change\n",
        },
      },
      (sandbox) => {
        const normal = check(sandbox, 0);
        expect(normal.diagnostics.map((d) => [d.code, d.severity])).toEqual([
          ["DOC_DESCRIPTION_MISSING", "warning"],
          ["STALE_CHANGE", "warning"],
        ]);
        expect(normal.advisories.map((a) => a.code)).toEqual(["AGENTS_OVER_LINE_BUDGET"]);
        const strict = check(sandbox, 1, "--strict");
        expect(strict.diagnostics).toEqual(
          normal.diagnostics.map((d) => ({ ...d, severity: "error" })),
        );
        expect(check(sandbox, 1, "--strict", "--allow-warning=UNKNOWN_7")).toEqual(strict);

        const staleAllowed = check(sandbox, 1, "--strict", "--allow-warning=STALE_CHANGE");
        expect(staleAllowed.diagnostics).toEqual(
          normal.diagnostics.map((d) =>
            d.code === "STALE_CHANGE" ? d : { ...d, severity: "error" },
          ),
        );
        expect(staleAllowed.advisories).toEqual(normal.advisories);
        const selfCheck = () =>
          Bun.spawnSync(["bash", join(sourceRoot, "scripts/check-self.sh"), "--format=json"], {
            cwd: sandbox.root,
            env: sandbox.env,
            stdout: "pipe",
            stderr: "pipe",
          });
        const failedGate = selfCheck();
        expect(failedGate.exitCode).toBe(1);
        expect(failedGate.stderr.toString()).toBe("");
        expect(JSON.parse(failedGate.stdout.toString())).toEqual(staleAllowed);
        sandbox.write({ "docs/guide.md": page() });
        const passedGate = selfCheck();
        expect(passedGate.exitCode).toBe(0);
        expect(passedGate.stderr.toString()).toBe("");
        expect(JSON.parse(passedGate.stdout.toString())).toEqual({
          ...normal,
          diagnostics: normal.diagnostics.filter((d) => d.code === "STALE_CHANGE"),
        });
        sandbox.write({ "docs/guide.md": "# Guide\n" });
        expect(
          check(
            sandbox,
            1,
            "--strict",
            "--allow-warning=STALE_CHANGE",
            "--allow-warning",
            "STALE_CHANGE",
          ),
        ).toEqual(staleAllowed);
        const allowed = [
          "--allow-warning=STALE_CHANGE",
          "--allow-warning",
          "DOC_DESCRIPTION_MISSING",
          "--allow-warning=STALE_CHANGE",
          "--allow-warning=UNKNOWN_7",
          "--allow-warning=AGENTS_OVER_LINE_BUDGET",
        ];
        expect(check(sandbox, 0, "--strict", ...allowed)).toEqual(normal);
        expect(check(sandbox, 0, ...allowed)).toEqual(normal);
        expect(check(sandbox, 0, "--allow-warning=UNKNOWN_7")).toEqual(normal);

        const failed = run(sandbox, ["check", "--strict", "--allow-warning=STALE_CHANGE"]);
        const passed = run(sandbox, ["check", "--strict", ...allowed]);
        expect(failed.code).toBe(1);
        expect(failed.stdout).toBe("check failed\n");
        expect(passed.code).toBe(0);
        expect(passed.stdout).toBe("check ok\n");
        for (const human of [failed, passed]) {
          expect(human.stderr).toContain("[STALE_CHANGE]");
          expect(human.stderr).toContain("[DOC_DESCRIPTION_MISSING]");
          expect(human.stderr).toContain("Advisories (non-blocking)");
          expect(human.stderr).toContain("[AGENTS_OVER_LINE_BUDGET]");
        }

        sandbox.write({ "docs/guide.md": "# Guide\n\n[Broken](missing.md)\n" });
        const errors = check(sandbox, 1, "--allow-warning=DOC_BROKEN_LINK");
        expect(errors.diagnostics.find((d) => d.code === "DOC_BROKEN_LINK")?.severity).toBe(
          "error",
        );
        expect(
          check(sandbox, 1, "--strict", ...allowed, "--allow-warning=DOC_BROKEN_LINK"),
        ).toEqual(errors);
        expect(errors.advisories).toEqual(normal.advisories);
        const humanError = run(sandbox, [
          "check",
          "--strict",
          ...allowed,
          "--allow-warning=DOC_BROKEN_LINK",
        ]);
        expect(humanError.code).toBe(1);
        expect(humanError.stdout).toBe("check failed\n");
        expect(humanError.stderr).toContain("[DOC_BROKEN_LINK]");

        // spec check has its own unchanged strict behavior.
        const specStrict = specCheck(sandbox, 1, "--strict");
        expect(specStrict.diagnostics.map((d) => [d.code, d.severity])).toEqual([
          ["STALE_CHANGE", "warning"],
        ]);
      },
    );
  });

  test("warning allowances reject empty, comma-separated, wildcard and malformed codes with usage errors", () => {
    withSandbox({ setup: "empty" }, (sandbox) => {
      // Argument validation precedes Git or graph inspection, even without strict.
      for (const value of [
        "",
        "STALE_CHANGE,DOC_DESCRIPTION_MISSING",
        "*",
        "STALE_*",
        "stale_change",
        "STALE_Change",
        "STALE-CHANGE",
        "7STALE",
        "_STALE",
        " STALE_CHANGE",
        "STALE_CHANGE ",
        "STALE_CHANGE\n",
      ]) {
        for (const flags of [
          ["--allow-warning=" + value],
          ["--allow-warning=STALE_CHANGE", "--allow-warning", value],
        ]) {
          const result = run(sandbox, ["check", "--format=json", ...flags]);
          expect(result.code).toBe(2);
          expect(result.stderr).toBe("");
          const parsed = JSON.parse(result.stdout) as UnifiedCheckResult;
          expect(parsed.ok).toBe(false);
          expect(codes(parsed)).toEqual(["INVALID_CHECK_ARGUMENT"]);
          expect(parsed.diagnostics[0]?.message).toContain("--allow-warning");
          expect(parsed.diagnostics[0]?.fix).toContain("vasco check");
        }
      }
      const missing = run(sandbox, ["check", "--allow-warning"]);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("MISSING_FLAG_VALUE");
      const human = run(sandbox, ["check", "--strict", "--allow-warning=*"]);
      expect(human.code).toBe(2);
      expect(human.stdout).toBe("check failed\n");
      expect(human.stderr).toContain("[INVALID_CHECK_ARGUMENT]");
      expect(human.stderr).toContain("--allow-warning");
    });
  });

  test("reachability is transitive, requires actual links, and rejects stale/misclassified index entries", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index(
            [
              "## Reading order",
              "[Draft](draft.md)",
              "[Group](category/INDEX.md)",
              "",
              "## History",
              "[History](history.md)",
              "[Directory](cycle/)",
              "Orphan mention: orphan.md",
              "",
              "\x60\x60\x60md",
              "[Fake](orphan.md)",
              "\x60\x60\x60",
              "![Image](orphan.md)",
              "[Stale](removed.md)",
              "",
            ].join("\n"),
          ),
          "docs/category/INDEX.md": page(
            "## Normative contracts\n\n### Subgroup\n\n[History](../history.md)\n[Relay](relay.md)\n[Spec](../transitional.md)\n",
          ),
          "docs/category/relay.md": page("[Leaf](leaf.md)\n"),
          "docs/category/leaf.md": page("[Cycle](relay.md)\n"),
          "docs/cycle/a.md": page("[B](b.md)\n"),
          "docs/cycle/b.md": page("[A](a.md)\n"),
          "docs/orphan.md": page(),
          "docs/draft.md": page("", "status: draft\n"),
          "docs/history.md": page("", "status: historical\n"),
          "docs/transitional.md": "---\nstatus: draft\n---\n# Living spec\n",
          [CONFIG]: config(["docs/transitional.md"]),
        },
      },
      (sandbox) => {
        const result = check(sandbox, 1, "--only=index");
        expect(filesWith(result, "INDEX_UNREACHABLE")).toEqual([
          "docs/cycle/a.md",
          "docs/cycle/b.md",
          "docs/orphan.md",
        ]);
        expect(filesWith(result, "INDEX_STALE_LINK")).toEqual([INDEX]);
        expect(filesWith(result, "INDEX_STATUS_MISCLASSIFICATION")).toEqual([
          INDEX,
          "docs/category/INDEX.md",
        ]);
        expect(
          result.diagnostics
            .filter((d) => d.code === "INDEX_STATUS_MISCLASSIFICATION")
            .map((d) => d.message),
        ).not.toContain("docs/transitional.md");
        // No direct root link to the leaf, but a genuine path through two pages.
        expect(result.diagnostics.some((d) => d.file === "docs/category/leaf.md")).toBe(false);
        expect(
          check(sandbox, 1, "--only=doc").diagnostics.every((d) => !d.code.startsWith("INDEX_")),
        ).toBe(true);
      },
    );
  });

  test("spec map opts into durable Spec Set reachability only with paired auto-index markers", () => {
    const marker = "<!-- vasco:auto-index:start -->\n";
    const end = "<!-- vasco:auto-index:end -->\n";
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Transitional](contract.md)\n"),
          [MAP]: "# Specs\n\n" + marker + "Plain mention: domains/behavior.md\n",
          "docs/contract.md": "# Transitional\n",
          [LIVING]: living(),
          [CHANGE + "/spec.md"]: "# Change\n",
          [CONFIG]: config(["docs/contract.md"]),
        },
      },
      (sandbox) => {
        expect(check(sandbox, 0, "--only=index").diagnostics).toEqual([]);
        sandbox.write({ [MAP]: "# Specs\n\n" + marker + end });
        expect(filesWith(check(sandbox, 1, "--only=index"), "INDEX_UNREACHABLE")).toEqual([
          "docs/contract.md",
          LIVING,
        ]);
        sandbox.write({ [MAP]: "# Specs\n\n" + marker + "[Living](domains/behavior.md)\n" + end });
        sandbox.write({
          [LIVING]: living("[Contract](../../docs/contract.md)\n"),
        });
        expect(check(sandbox, 0, "--only=index").diagnostics).toEqual([]);
      },
    );
  });

  test("fmt excludes the HEAD/current dynamic Spec Set, validates inert metadata, and checks the map", () => {
    const metadata = [
      "// Comment from a formatter-independent author.",
      "import type { SpecChange as Change } from 'vasco/dsl'",
      "import { defineSpecChange } from 'vasco/dsl'",
      "export const spec = defineSpecChange({refs: [],",
      "  version: 1, id: 'chg-123456', kind: 'other', title: 'Behavior',",
      "  areas: [], targets: [], created: '2026-01-01T00:00:00Z'})",
      "",
    ].join("\n");
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Legacy](legacy.md)\n[New](new.md)\n"),
          [CONFIG]: config(["docs/legacy.md", "specs/"]),
          "docs/legacy.md": "\uFEFF# Legacy  \r\n\r\n",
          "docs/new.md": "# New\t",
          [LIVING]: living(),
          [MAP]: "# Map\n",
          [CHANGE + "/spec.md"]: "# Delta \r",
          [CHANGE + "/notes.md"]: "# Evidence\n\n",
          [CHANGE + "/evidence.txt"]: "Text evidence with trailing spaces \r\n",
          [META]: metadata,
        },
      },
      (sandbox) => {
        sandbox.write({ [CONFIG]: config(["docs/new.md", "specs/"]) });
        writeFileSync(join(sandbox.root, CHANGE, "evidence.bin"), new Uint8Array([0xff, 0x00]));
        const result = check(sandbox, 0, "--only=doc,fmt", "--strict");
        expect(result.diagnostics).toEqual([]);
        expect(result.advisories.map((a) => [a.code, a.file])).toEqual([
          ["SPEC_WHITESPACE", "docs/legacy.md"],
          ["SPEC_WHITESPACE", "docs/new.md"],
          ["SPEC_WHITESPACE", CHANGE + "/evidence.txt"],
          ["SPEC_WHITESPACE", CHANGE + "/notes.md"],
          ["SPEC_WHITESPACE", CHANGE + "/spec.md"],
        ]);
        sandbox.write({ [MAP]: "# Map \r\n\r\n", "docs/normal.md": "\uFEFF" + page() + " \r\n" });
        const dirty = check(sandbox, 1, "--only=fmt", "--strict");
        expect(filesWith(dirty, "DOC_WHITESPACE")).toEqual(["docs/normal.md", MAP]);
        expect(dirty.advisories).toEqual(result.advisories);
        sandbox.write({ [META]: metadata.replace("areas: []", "areas: computeAreas()") });
        expect(
          check(sandbox, 1, "--only=fmt").diagnostics.some(
            (d) => d.file === META && d.severity === "error",
          ),
        ).toBe(true);
        // Formatting is read-only: neither normative source nor comments are rewritten.
        expect(readFileSync(join(sandbox.root, "docs/legacy.md"), "utf8")).toBe(
          "\uFEFF# Legacy  \r\n\r\n",
        );
      },
    );
  });

  test("budget and Spec Set whitespace advisories never acquire a severity or fail strict", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Page](page.md)\n" + "line\n".repeat(144)),
          "docs/page.md": page(),
          "AGENTS.md": "# Agent guide\n" + "line\n".repeat(150),
          "src/AGENTS.md": "# Another guide\n" + "line\n".repeat(149),
          [LIVING]: "\uFEFF" + living().replace(/\n/g, "\r\n"),
        },
      },
      (sandbox) => {
        const strict = check(sandbox, 0, "--strict");
        expect(strict.diagnostics).toEqual([]);
        expect(strict.advisories.map((a) => [a.code, a.file])).toEqual([
          ["AGENTS_OVER_LINE_BUDGET", "AGENTS.md"],
          ["INDEX_OVER_LINE_BUDGET", INDEX],
          ["SPEC_WHITESPACE", LIVING],
        ]);
        expect(strict.advisories.every((a) => !Object.hasOwn(a, "severity"))).toBe(true);
        expect(check(sandbox, 0, "--changed", "--strict").advisories).toEqual(strict.advisories);
        const human = run(sandbox, ["check", "--strict"]);
        expect(human.code).toBe(0);
        expect(human.stderr).toContain("Advisories (non-blocking)");
      },
    );
  });
});

describe("changed-file scope after full evaluation", () => {
  test("marker-enabled spec map is retained on a changed page's navigation chain", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index(),
          [MAP]:
            "# Map\n\n<!-- vasco:auto-index:start -->\n[Domain](domains/INDEX.md)\n[Stale](stale.md)\n<!-- vasco:auto-index:end -->\n",
          "specs/domains/INDEX.md": "# Domain\n\n[Behavior](behavior.md)\n[Stale](gone.md)\n",
          [LIVING]: living(),
        },
      },
      (sandbox) => {
        expect(check(sandbox, 0, "--changed", "--only=index").diagnostics).toEqual([]);
        sandbox.write({ [LIVING]: living("Modified text.\n") });
        const result = check(sandbox, 1, "--changed", "--only=index");
        expect(filesWith(result, "INDEX_STALE_LINK")).toEqual([MAP, "specs/domains/INDEX.md"]);
      },
    );
  });

  test("includes direct incoming links and index ancestors, not unrelated errors", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index(
            "[Topic](topic/INDEX.md)\n[Unrelated](unrelated.md)\n[Bad](root-missing.md)\n",
          ),
          "docs/topic/INDEX.md": page("[Relay](relay.md)\n[Bad](index-missing.md)\n"),
          "docs/topic/relay.md": page("[Leaf](leaf.md)\n[Bad](relay-missing.md)\n"),
          "docs/topic/leaf.md": page(),
          "docs/unrelated.md": page("[Bad](unrelated-missing.md)\n"),
          "README.md": "# Repo\n\n[Leaf](docs/topic/leaf.md)\n[Bad](root-readme-missing.md)\n",
          "src/code.ts": "export const x = 0;\n",
          "guides/code.md": "# Code\n\n[Source](../src/code.ts#L1)\n[Bad](missing.md)\n",
        },
      },
      (sandbox) => {
        expect(check(sandbox, 1).diagnostics.some((d) => d.file === "docs/unrelated.md")).toBe(
          true,
        );
        expect(check(sandbox, 0, "--changed").diagnostics).toEqual([]);
        sandbox.write({
          "docs/topic/leaf.md": page("[Bad](leaf-missing.md)\n"),
          "docs/untracked.md": "# Newly added page\n",
          "src/code.ts": "export const x = 1;\n",
        });
        sandbox.git(sandbox.root, "add", "src/code.ts");
        const changed = check(sandbox, 1, "--changed");
        expect(filesWith(changed, "DOC_BROKEN_LINK")).toEqual([
          "README.md",
          INDEX,
          "docs/topic/INDEX.md",
          "docs/topic/leaf.md",
          "docs/topic/relay.md",
          "guides/code.md",
        ]);
        expect(filesWith(changed, "INDEX_UNREACHABLE")).toEqual(["docs/untracked.md"]);
        expect(filesWith(changed, "DOC_DESCRIPTION_MISSING")).toEqual(["docs/untracked.md"]);
        expect(changed.diagnostics.some((d) => d.file === "docs/unrelated.md")).toBe(false);
        // Deletions must keep link diagnostics on still-unchanged incoming pages.
        rmSync(join(sandbox.root, "docs/topic/leaf.md"));
        const deleted = check(sandbox, 1, "--only=doc", "--changed");
        expect(
          deleted.diagnostics.filter((d) => d.got?.includes("leaf.md")).map((d) => d.file),
        ).toEqual(["README.md", "docs/topic/relay.md"]);
      },
    );
  });

  test("base includes committed branch changes and former index chains for deleted pages", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index("[Topic](topic/INDEX.md)\n[Other](other.md)\n"),
          "docs/topic/INDEX.md": page("[Relay](relay.md)\n[Stale](stale.md)\n"),
          "docs/topic/relay.md": page("[Leaf](leaf.md)\n"),
          "docs/topic/leaf.md": page(),
          "docs/other.md": page("[unrelated](missing.md)\n"),
        },
      },
      (sandbox) => {
        sandbox.git(sandbox.root, "branch", "upstream");
        // Detach a category from the root and delete a deep page. The category
        // index is unchanged and only on the *old* navigation chain.
        sandbox.write({ [INDEX]: index("[Other](other.md)\n") });
        rmSync(join(sandbox.root, "docs/topic/leaf.md"));
        commit(sandbox, "Remove leaf");
        sandbox.git(sandbox.root, "switch", "upstream");
        sandbox.write({ "docs/other.md": page("Upstream-only edit.\n") });
        commit(sandbox, "Upstream edit");
        sandbox.git(sandbox.root, "switch", "main");
        expect(check(sandbox, 0, "--changed").diagnostics).toEqual([]);
        const result = check(sandbox, 1, "--base", "upstream", "--changed");
        expect(filesWith(result, "INDEX_STALE_LINK")).toEqual(["docs/topic/INDEX.md"]);
        expect(filesWith(result, "DOC_BROKEN_LINK")).toEqual([
          "docs/topic/INDEX.md",
          "docs/topic/relay.md",
        ]);
        expect(result.diagnostics.some((d) => d.file === "docs/other.md")).toBe(false);
        expect(codes(check(sandbox, 1, "--only=doc", "--changed", "--base=unknown-ref"))).toContain(
          "SPEC_GIT_ERROR",
        );
      },
    );
  });

  test("full spec graph catches a changed requirement's collision with an unchanged spec", () => {
    withSandbox({ setup: "repo", files: { [INDEX]: index(), [LIVING]: living() } }, (sandbox) => {
      sandbox.write({ "specs/domains/duplicate.md": living() });
      const result = check(sandbox, 1, "--only=spec", "--changed");
      expect(filesWith(result, "DUPLICATE_REQUIREMENT_ID")).toEqual(["specs/domains/duplicate.md"]);
      expect(filesWith(check(sandbox, 1, "--only=spec"), "DUPLICATE_REQUIREMENT_ID")).toEqual([
        LIVING,
        "specs/domains/duplicate.md",
      ]);
      // File hints count as incoming references to changed evidence.
      sandbox.write({
        [LIVING]: living("- Verified-by: \x60test:tests/sample.py::test_read\x60\n"),
        "tests/sample.py": "def test_read(): pass\n",
      });
      rmSync(join(sandbox.root, "specs/domains/duplicate.md"));
      commit(sandbox, "Anchor declaration");
      rmSync(join(sandbox.root, "tests/sample.py"));
      expect(
        filesWith(check(sandbox, 1, "--only=spec", "--changed"), "MISSING_TEST_ANCHOR"),
      ).toEqual([LIVING]);
    });
  });

  test("repo-level missing root, spec config and workspace validation survive a clean changed scope", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [CONFIG]: config(["specs/"]).replace('"version":1', '"version":2'),
          "vasco.config.ts":
            'import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({version:2,name:"sample",runtimes:[],projects:{}});\n',
        },
      },
      (sandbox) => {
        const full = check(sandbox, 1);
        const changed = check(sandbox, 1, "--changed");
        expect(changed).toEqual(full);
        expect(codes(changed)).toContain("INDEX_ROOT_MISSING");
        expect(changed.diagnostics.some((d) => d.file === CONFIG && d.severity === "error")).toBe(
          true,
        );
        expect(
          changed.diagnostics.some((d) => d.file === "vasco.config.ts" && d.severity === "error"),
        ).toBe(true);
        const validate = run(sandbox, ["validate", "--format=json"]);
        expect(validate.code).toBe(1);
        for (const diagnostic of JSON.parse(validate.stdout) as Diagnostic[])
          expect(
            changed.diagnostics.some((d) => JSON.stringify(d) === JSON.stringify(diagnostic)),
          ).toBe(true);
      },
    );
  });

  test("valid workspace parity is checked without mutating stale generated files", () => {
    const ws = {
      version: 1 as const,
      name: "sample",
      runtimes: ["codex" as const],
      projects: {
        app: {
          source: "clone" as const,
          repo: "https://example.invalid/org/app.git",
          description: "Sample clone.",
        },
      },
    };
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index(),
          "vasco.config.ts":
            'import { defineWorkspace } from "vasco/dsl";\nexport default defineWorkspace({version:1,name:"sample",runtimes:["codex"],projects:{app:{source:"clone",repo:"https://example.invalid/org/app.git",description:"Sample clone."}}});\n',
          ".gitignore": `${renderManagedGitignoreBlock(ws)}\n`,
        },
      },
      (sandbox) => {
        expect(check(sandbox, 0, "--strict").diagnostics).toEqual([]);
        sandbox.write({ ".gitignore": "# stale\n" });
        commit(sandbox, "Stale managed gitignore");
        const result = check(sandbox, 1, "--changed", "--only=spec");
        expect(result.diagnostics.some((d) => d.file === ".gitignore")).toBe(true);
        expect(readFileSync(join(sandbox.root, ".gitignore"), "utf8")).toBe("# stale\n");
      },
    );
  });
});

describe("live spec root policy and navigation-only spec map", () => {
  test("root is optional without baseline files; require-specs checks absence even on an unborn branch", () => {
    withSandbox({ setup: "empty", files: { [INDEX]: index() } }, (sandbox) => {
      sandbox.git(sandbox.root, "init", "--template=", "-b", "main");
      expect(specCheck(sandbox, 0).diagnostics).toEqual([]);
      expect(codes(specCheck(sandbox, 1, "--require-specs"))).toEqual(["SPEC_ROOT_MISSING"]);
      expect(codes(check(sandbox, 1, "--require-specs", "--changed"))).toEqual([
        "SPEC_ROOT_MISSING",
      ]);
      mkdirSync(join(sandbox.root, "specs"));
      expect(specCheck(sandbox, 0, "--require-specs").diagnostics).toEqual([]);
      expect(check(sandbox, 0, "--require-specs").diagnostics).toEqual([]);
    });
  });

  test("removed root is based on any tracked file, not parsed specs; only live checks emit it", () => {
    withSandbox(
      { setup: "repo", files: { [INDEX]: index(), [MAP]: "# Map only\n" } },
      (sandbox) => {
        const base = sandbox.git(sandbox.root, "rev-parse", "HEAD");
        rmSync(join(sandbox.root, "specs"), { recursive: true });
        expect(codes(specCheck(sandbox, 1))).toEqual(["SPEC_ROOT_REMOVED"]);
        expect(codes(check(sandbox, 1, "--changed"))).toEqual(["SPEC_ROOT_REMOVED"]);
        expect(codes(specCheck(sandbox, 1, "--require-specs"))).toEqual([
          "SPEC_ROOT_MISSING",
          "SPEC_ROOT_REMOVED",
        ]);
        mkdirSync(join(sandbox.root, "specs/empty/nested"), { recursive: true });
        expect(codes(specCheck(sandbox, 1, "--require-specs"))).toEqual(["SPEC_ROOT_REMOVED"]);
        // A new non-spec file still makes the physical tree nonempty.
        sandbox.write({ "specs/empty/nested/evidence.txt": "untracked\n" });
        expect(specCheck(sandbox, 0).diagnostics).toEqual([]);
        rmSync(join(sandbox.root, "specs"), { recursive: true });
        commit(sandbox, "Remove map");
        expect(specCheck(sandbox, 0).diagnostics).toEqual([]);
        expect(codes(specCheck(sandbox, 1, "--base=" + base))).toEqual(["SPEC_ROOT_REMOVED"]);
        expect(codes(check(sandbox, 1, "--changed", "--base=" + base))).toEqual([
          "SPEC_ROOT_REMOVED",
        ]);
        sandbox.write({ "docs/broken.md": "# Irrelevant\n\n[bad](none.md)\n" });
        const indexResult = run(sandbox, ["spec", "index", "--json"]);
        expect(indexResult.code).toBe(0);
        expect(JSON.parse(indexResult.stdout)).toEqual({
          index: { config: { version: 1 }, livingSpecs: [], changes: [] },
          diagnostics: [],
        });
        const bundle = sandbox.invoke({
          argv: ["spec", "eval-bundle", "--stdin"],
          stdinJson: {
            files: { "docs/broken.md": "# Broken\n\n[missing](none.md)\n" },
            headFiles: { [MAP]: "# Map\n" },
          },
        });
        expect(bundle.code).toBe(0);
        expect(JSON.parse(bundle.stdout).diagnostics).toEqual([]);
      },
    );
  });

  test("explicit base supersedes HEAD for root removal", () => {
    withSandbox({ setup: "repo", files: { [INDEX]: index() } }, (sandbox) => {
      const before = sandbox.git(sandbox.root, "rev-parse", "HEAD");
      sandbox.write({ "specs/.gitkeep": "" });
      commit(sandbox, "Add root placeholder");
      rmSync(join(sandbox.root, "specs"), { recursive: true });
      expect(codes(specCheck(sandbox, 1))).toContain("SPEC_ROOT_REMOVED");
      expect(specCheck(sandbox, 0, "--base=" + before).diagnostics).toEqual([]);
    });
  });

  test("specs/README.md is neither a protected write-barrier path nor a contract touch", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          [INDEX]: index(),
          [CONFIG]: config(["specs/"], true),
          [LIVING]: living(),
          [MAP]: "# Specs\n",
        },
      },
      (sandbox) => {
        const base = sandbox.git(sandbox.root, "rev-parse", "HEAD");
        sandbox.write({ [MAP]: "# Updated map\n\n[Behavior](domains/behavior.md)\n" });
        expect(specCheck(sandbox, 0, "--strict").diagnostics).toEqual([]);
        commit(sandbox, "Edit map without a lifecycle trailer");
        expect(specCheck(sandbox, 0, "--strict", "--base=" + base).diagnostics).toEqual([]);
        expect(check(sandbox, 0, "--strict", "--base=" + base).diagnostics).toEqual([]);
        const diff = run(sandbox, ["spec", "check-diff", base + "..HEAD", "--json"]);
        expect(diff.code).toBe(0);
        expect(JSON.parse(diff.stdout).diagnostics).toEqual([]);
        sandbox.write({ [LIVING]: living("Modified behavior.\n") });
        // Living-Spec-First: direct Living Spec edits without multi-file uncovered source changes are valid.
        expect(specCheck(sandbox, 0, "--strict").diagnostics).toEqual([]);
        commit(sandbox, "Edit protected contract without a lifecycle trailer");
        // Range-native spec check --base accepts direct Living Spec edits (Squash & Merge compatible).
        expect(specCheck(sandbox, 0, "--strict", "--base=" + base).diagnostics).toEqual([]);
        // Explicit spec check-diff still enforces the legacy per-commit write barrier.
        const barrier = run(sandbox, ["spec", "check-diff", base + "..HEAD", "--json"]);
        expect(barrier.code).toBe(1);
        expect(
          (JSON.parse(barrier.stdout) as { diagnostics: { code: string }[] }).diagnostics.map(
            (d) => d.code,
          ),
        ).toContain("SPEC_WRITE_BARRIER");
      },
    );
  });
});

test("the index gate shares reachability in Git and Git-less source snapshots", () => {
  for (const setup of ["repo", "empty"] as const) {
    withSandbox(
      {
        setup,
        files: {
          [INDEX]: index("[Category](group/INDEX.md)\n"),
          "docs/group/INDEX.md": page("[Guide](guide.md)\n"),
          "docs/group/guide.md": page("[Relay](../relay.md)\n"),
          "docs/relay.md": page(),
        },
      },
      (sandbox) => {
        const gate = () =>
          Bun.spawnSync(["bash", join(sourceRoot, "scripts/check-docs-index.sh")], {
            cwd: sandbox.root,
            env: sandbox.env,
            stdout: "pipe",
            stderr: "pipe",
          });
        expect(gate().exitCode).toBe(0);
        // A filename mention inside a reachable document cannot cover a page.
        writeFileSync(join(sandbox.root, "docs/hidden.md"), page(), "utf8");
        sandbox.write({ "docs/relay.md": page("Mention hidden.md\n") });
        const failed = gate();
        expect(failed.exitCode).toBe(1);
        expect(failed.stderr.toString()).toContain("[INDEX_UNREACHABLE] docs/hidden.md");
        sandbox.write({ "docs/relay.md": page("[Hidden](hidden.md)\n") });
        expect(gate().exitCode).toBe(0);
        sandbox.write({ [INDEX]: index().replace("type: docs_index", "type: wrong") });
        expect(gate().stderr.toString()).toContain("INDEX_INVALID_TYPE");
      },
    );
  }
});

test("strict-specs gates spec warnings without gating brownfield docs", () => {
  withSandbox(
    {
      setup: "repo",
      files: {
        ...Object.fromEntries(
          Array.from({ length: 501 }, (_, i) => [`docs/legacy-${i}.md`, "# Legacy\n"]),
        ),
        [CONFIG]: config(["specs/domains/missing.md"]),
      },
    },
    (sandbox) => {
      const result = check(sandbox, 1, "--strict-specs", "--only=spec,doc");
      expect(
        result.diagnostics.filter(
          (d) => d.code === "DOC_DESCRIPTION_MISSING" && d.severity === "warning",
        ).length,
      ).toBe(501);
      expect(result.diagnostics.find((d) => d.code === "MISSING_AREA_SPEC")?.severity).toBe(
        "error",
      );
      check(sandbox, 0, "--strict-specs=false", "--only=spec,doc");
      check(sandbox, 0, "--strict-specs", "--only=doc");
      check(
        sandbox,
        0,
        "--strict-specs",
        "--only=spec,doc",
        "--allow-warning=MISSING_AREA_SPEC",
        "--allow-warning",
        "MISSING_AREA_SPEC",
      );
      expect(
        check(sandbox, 1, "--strict-specs", "--strict", "--only=spec,doc").diagnostics.every(
          (d) => d.severity === "error",
        ),
      ).toBe(true);
      check(sandbox, 1, "--strict", "--only=spec,doc");
      check(sandbox, 1, "--strict-specs", "--changed", "--base=HEAD", "--only=spec,doc");
      sandbox.write({ "docs/broken.md": "# Broken\n[missing](no.md)\n" });
      check(sandbox, 1, "--strict-specs", "--only=doc", "--allow-warning=DOC_BROKEN_LINK");
    },
  );
});

test("docRules suppress only host findings on matching documents", () => {
  withSandbox(
    {
      setup: "repo",
      files: {
        [CONFIG]:
          'import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig({version:1,docRules:{allowHostPaths:["docs/ops/**"]}});\n',
        "docs/ops/host.md":
          "# Host\n/root/example-fixture/path\n[host](file:///root/example-fixture/path)\n[missing](missing.md)\n[fragment](#nope)  \n",
        "docs/neighbor.md":
          "# Neighbor\n/root/example-fixture/path\n[host](file:///root/example-fixture/path)\n",
      },
    },
    (sandbox) => {
      const result = check(sandbox, 1, "--only=doc,fmt", "--strict");
      expect(filesWith(result, "DOC_HOST_PATH")).toEqual(["docs/neighbor.md", "docs/neighbor.md"]);
      for (const code of [
        "DOC_DESCRIPTION_MISSING",
        "DOC_WHITESPACE",
        "DOC_BROKEN_LINK",
        "DOC_BROKEN_ANCHOR",
      ])
        expect(filesWith(result, code)).toContain("docs/ops/host.md");
      sandbox.write({
        "docs/ops/host.md": "# Host\n/root/example-fixture/path\n[missing](missing.md)\n",
      });
      const changed = check(sandbox, 1, "--only=doc,fmt", "--changed");
      expect(filesWith(changed, "DOC_HOST_PATH")).toEqual([]);
      expect(filesWith(changed, "DOC_BROKEN_LINK")).toEqual(["docs/ops/host.md"]);
    },
  );
});

test("init placeholders are clean but nonempty placeholders and empty documents still get whitespace findings", () => {
  withSandbox({ setup: "empty" }, (sandbox) => {
    sandbox.git(sandbox.root, "init", "--template=", "-b", "main");
    sandbox.write({ [INDEX]: index() });
    expect(run(sandbox, ["spec", "init"]).code).toBe(0);
    expect(check(sandbox, 0, "--only=fmt").advisories).toEqual([]);
    commit(sandbox, "Track scaffold");
    for (let pass = 0; pass < 2; pass++) {
      expect(check(sandbox, 0).advisories).toEqual([]);
      expect(run(sandbox, ["fix"]).code).toBe(0);
      expect(readFileSync(join(sandbox.root, "specs/changes/.gitkeep")).length).toBe(0);
      expect(sandbox.git(sandbox.root, "status", "--porcelain")).toBe("");
    }
    sandbox.write({
      "specs/domains/.gitkeep": " ",
      "docs/.gitkeep": "",
      "docs/empty.md": "",
      "specs/domains/empty.md": "",
    });
    const result = check(sandbox, 1, "--only=fmt");
    expect(filesWith(result, "DOC_WHITESPACE")).toEqual(["docs/empty.md"]);
    expect(
      result.advisories.filter((d) => d.code === "SPEC_WHITESPACE").map((d) => d.file),
    ).toEqual(["specs/domains/.gitkeep", "specs/domains/empty.md"]);
    sandbox.write({ "docs/.gitkeep": " " });
    expect(filesWith(check(sandbox, 1, "--only=fmt"), "DOC_WHITESPACE")).toContain("docs/.gitkeep");
  });
});
