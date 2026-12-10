import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UnifiedCheckResult } from "../src/cli/check.ts";
import { anchorFileHint, isAnchorSource, validateAnchors } from "../src/spec/anchors.ts";
import type { CheckAnchorsResult, CheckSpecResult } from "../src/spec/check.ts";
import type { Anchor } from "../src/spec/model.ts";
import { withSandbox, type Sandbox } from "./contract-freeze-support.ts";

const PYTHON = "tests/test_behavior.py";
const SWIFT = "Tests/BehaviorTests.swift";
const NODE = "tests/behavior.test.js";
const BUN = "tests/behavior.test.ts";
const LIVING = "specs/domains/behavior.md";

const sources = {
  [PYTHON]: [
    "# def test_comment(): pass",
    '"""',
    "def test_docstring(): pass",
    '"""',
    "raw = r'''",
    "def test_raw(): pass",
    "'''",
    'formatted = f"""',
    "def test_fstring(): pass",
    '{fn("def test_field(): pass")}',
    '"""',
    "single = rf\"{fn('def test_single(): pass')}\"",
    "def helper():",
    "    def test_nested(): pass",
    "",
    "@pytest.mark.skip",
    "def test_skip(): pass",
    "",
    "@pytest.mark.skipif(",
    '    True, reason="fixture"',
    ")",
    "@another_decorator",
    "async def test_skipif(): pass",
    "",
    '@unittest.skip("fixture")',
    "def test_unittest_skip(): pass",
    "",
    "@pytest.mark.skip",
    "class TestSkipped:",
    "    def test_skipped_class(self): pass",
    "",
    "def test_top_level(): pass",
    "async def test_async(): pass",
    '@pytest.mark.parametrize("case", [1, 2])',
    "def test_parameter(case): pass",
    "",
    "class TestFirst:",
    "    def test_shared(self): pass",
    "    @pytest.mark.skip",
    "    def test_skipped_method(self): pass",
    "    @pytest.mark.asyncio",
    "    async def test_method(self): pass",
    "    class Inner:",
    "        def test_inner(self): pass",
    "",
    "class TestSecond:",
    "    def test_shared(self): pass",
    "",
    "def test_after_classes(): pass",
    "",
  ].join("\n"),
  [SWIFT]: [
    "// @Test func lineComment() {}",
    "/* outer /* @Test func nestedComment() {} */",
    "func testStillComment() {} */",
    'let raw = #"@Test func rawString() { "interior" }"#',
    'let multi = """',
    "func testMultiline() {}",
    '"""',
    'let extended = ##"""',
    "@Test func extendedString() {}",
    '"""##',
    'let interpolation = "\\(format("func testInterpolation() {}"))"',
    "func helper() {}",
    "func testXCTest() {}",
    "@Test",
    "func annotated() async throws {}",
    '@Test("descriptive label")',
    "@MainActor",
    "private func selected() {}",
    '@Test(.disabled("fixture"))',
    "func testDisabled() {}",
    '@Test("label",',
    '    .disabled("fixture"))',
    "private func disabledAnnotated() {}",
    '@Test("not a .disabled trait")',
    "func afterDisabled() {}",
    "func testAfterDisabled() {}",
    "",
  ].join("\n"),
  [NODE]: [
    'import { test } from "node:test";',
    'test("node accepts spaces", () => {});',
    'test("node::accepts spaces :: multiple", () => {});',
    'test("name::contains.ts::suffix", () => {});',
    'test.skip("node::skipped", () => {});',
    "",
  ].join("\n"),
  [BUN]: [
    'import { test } from "bun:test";',
    'test("bun accepts spaces", () => {});',
    'test("bun::accepts spaces", () => {});',
    'it("nested.ts::is part of name", () => {});',
    "",
  ].join("\n"),
};

function anchor(value: string, i: number): Anchor {
  return { kind: "test", value, path: LIVING, line: i + 1 };
}

const enabled = [
  PYTHON + "::test_top_level",
  PYTHON + "::test_async",
  PYTHON + "::test_parameter",
  PYTHON + "::TestFirst::test_shared",
  PYTHON + "::TestSecond::test_shared",
  PYTHON + "::TestFirst::test_method",
  PYTHON + "::TestFirst::Inner::test_inner",
  PYTHON + "::test_after_classes",
  "TestFirst::test_method",
  SWIFT + "::testXCTest",
  SWIFT + "::annotated",
  SWIFT + "::selected",
  SWIFT + "::afterDisabled",
  SWIFT + "::testAfterDisabled",
  NODE + "::node accepts spaces",
  NODE + "::node::accepts spaces :: multiple",
  NODE + "::name::contains.ts::suffix",
  "node::accepts spaces :: multiple",
  "name::contains.ts::suffix",
  BUN + "::bun accepts spaces",
  BUN + "::bun::accepts spaces",
  BUN + "::nested.ts::is part of name",
  "bun::accepts spaces",
];

const disabled = [
  ...[
    "test_comment",
    "test_docstring",
    "test_raw",
    "test_fstring",
    "test_field",
    "test_single",
    "test_nested",
    "test_skip",
    "test_skipif",
    "test_unittest_skip",
    "TestSkipped::test_skipped_class",
    "TestFirst::test_skipped_method",
    "test_parameter[1]",
  ].map((name) => PYTHON + "::" + name),
  ...[
    "lineComment",
    "nestedComment",
    "testStillComment",
    "rawString",
    "testMultiline",
    "extendedString",
    "testInterpolation",
    "helper",
    "testDisabled",
    "disabledAnnotated",
  ].map((name) => SWIFT + "::" + name),
  NODE + "::node::skipped",
];

describe("Python, Swift, Node and Bun lexical anchors", () => {
  test("source discovery and only first :: after an extension is a file hint", () => {
    for (const path of Object.keys(sources)) expect(isAnchorSource(path)).toBe(true);
    expect(isAnchorSource("docs/example.md")).toBe(false);
    expect(anchorFileHint(BUN + "::a::b")).toEqual({ path: BUN, name: "a::b" });
    expect(anchorFileHint("package::nested.ts::name")).toBe(undefined);
    expect(anchorFileHint("plain::test name")).toBe(undefined);
    expect(anchorFileHint(PYTHON + "::TestFirst::test_shared")).toEqual({
      path: PYTHON,
      name: "TestFirst::test_shared",
    });
  });

  test("resolves enabled declarations and skips comments, strings and disabled tests", () => {
    expect(validateAnchors(enabled.map(anchor), sources)).toEqual({ diagnostics: [], fixes: [] });
    const result = validateAnchors(disabled.map(anchor), sources);
    expect(result.diagnostics.length).toBe(disabled.length);
    expect(
      result.diagnostics.every((d) => d.code === "MISSING_TEST_ANCHOR" && d.severity === "error"),
    ).toBe(true);
    expect(result.fixes).toEqual([]);
  });

  test("class methods disambiguate within a file and retain qualification on relocation", () => {
    expect(
      validateAnchors([anchor(PYTHON + "::test_shared", 0)], sources).diagnostics[0]?.code,
    ).toBe("AMBIGUOUS_TEST_ANCHOR");
    const from = "tests/old.py::TestFirst::test_method";
    const relocated = validateAnchors([anchor(from, 0)], sources);
    expect(relocated.diagnostics[0]?.code).toBe("RELOCATED_TEST_ANCHOR");
    expect(relocated.fixes).toEqual([
      {
        path: LIVING,
        line: 1,
        from: "test:" + from,
        to: "test:" + PYTHON + "::TestFirst::test_method",
      },
    ]);
  });
});

function invoke(sandbox: Sandbox, ...argv: string[]) {
  return sandbox.invoke({ argv: ["--root", "$ROOT", ...argv] });
}

function anchorsCheck(sandbox: Sandbox, expected: number, ...values: string[]): CheckAnchorsResult {
  const raw = invoke(sandbox, "spec", "check-anchors", "--format=json", ...values);
  expect(raw.code).toBe(expected);
  expect(raw.stderr).toBe("");
  const result = JSON.parse(raw.stdout) as CheckAnchorsResult;
  expect(result.ok).toBe(expected === 0);
  return result;
}

describe("spec check-anchors preflight and safe evidence reads", () => {
  test("preflight validates multiple proposed anchors without consulting or writing specs", () => {
    withSandbox(
      {
        setup: "repo",
        files: {
          ...sources,
          "specs/vasco-spec.ts": "invalid spec config",
          "stories/Behavior.tsx": "export const Example = {};\n",
          justfile: "verify:\n    touch should-not-exist\n",
          "package.json": '{"scripts":{"test":"touch should-not-exist"}}',
        },
      },
      (sandbox) => {
        const proposed = [
          ...enabled.map((value) => "test:" + value),
          "story:stories/Behavior.tsx::Example",
          "check:verify",
          "check:test",
          "manual:Inspect output",
        ];
        const before = sandbox.git(sandbox.root, "rev-parse", "HEAD");
        expect(anchorsCheck(sandbox, 0, ...proposed)).toEqual({
          ok: true,
          diagnostics: [],
          anchorFixes: [],
        });
        const failed = anchorsCheck(sandbox, 1, ...disabled.map((v) => "test:" + v));
        expect(failed.diagnostics.length).toBe(disabled.length);
        expect(
          failed.diagnostics.every((d) => d.file === "<argv>" && d.code === "MISSING_TEST_ANCHOR"),
        ).toBe(true);
        const malformed = anchorsCheck(sandbox, 2, "typo:value", "manual:", "test:" + enabled[0]);
        expect(malformed.diagnostics.map((d) => d.code)).toEqual([
          "INVALID_ANCHOR",
          "INVALID_ANCHOR",
        ]);
        const moved = anchorsCheck(sandbox, 0, "test:tests/old.py::TestFirst::test_method");
        expect(moved.diagnostics[0]?.severity).toBe("warning");
        expect(moved.anchorFixes[0]?.to).toBe("test:" + PYTHON + "::TestFirst::test_method");
        expect(moved.diagnostics[0]?.fix).toContain("proposed anchor");
        expect(invoke(sandbox, "spec", "check-anchors").code).toBe(2);
        expect(
          invoke(sandbox, "spec", "check-anchors", "--format=table", "manual:inspect").code,
        ).toBe(2);
        expect(invoke(sandbox, "spec", "check-anchors", "--strict", "manual:inspect").code).toBe(2);
        expect(invoke(sandbox, "spec", "check-anchors", "manual:inspect").stdout).toBe(
          "check ok\n",
        );
        expect(existsSync(join(sandbox.root, "should-not-exist"))).toBe(false);
        expect(sandbox.git(sandbox.root, "rev-parse", "HEAD")).toBe(before);
        expect(sandbox.git(sandbox.root, "status", "--porcelain=v1", "--untracked-files=all")).toBe(
          "",
        );
      },
    );
  });

  test("all supported source extensions skip unreadable/non-UTF-8/symlink evidence as advisories, even in strict", () => {
    const ext = ["rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "py", "swift"];
    withSandbox(
      {
        setup: "repo",
        files: {
          "docs/INDEX.md": "---\ntype: docs_index\ndescription: Docs\n---\n# Index\n",
          [LIVING]:
            "# Behavior\n\n### req-123456: Check\n\n- Verified-by: \x60test:tests/good.py::test_good\x60\n",
          "tests/good.py": "def test_good(): pass\n",
          "tests/swap/probe.py": "def test_old(): pass\n",
          "tests/no-read.swift": "func testUnreadable() {}\n",
          "stories/real.tsx": "export const Primary = {};\n",
          justfile: "verify:\n    echo ok\n",
        },
      },
      (sandbox) => {
        const invalid = ext.map(
          (extension) =>
            "tests/invalid_" + extension + (extension === "go" ? "_test.go" : "." + extension),
        );
        for (const [i, file] of invalid.entries()) {
          const prefix =
            i === ext.indexOf("py")
              ? new TextEncoder().encode("def test_invalid_utf8(): pass\n")
              : [];
          writeFileSync(join(sandbox.root, file), Uint8Array.from([...prefix, 0xff]));
        }
        sandbox.write(
          {
            "outside.py": "def test_outside_file(): pass\n",
            "outside-dir/probe.py": "def test_outside_parent(): pass\n",
            "outside.tsx": "export const External = {};\n",
            "outside-package.json": '{"scripts":{"outside":"echo ok"}}',
          },
          sandbox.dir,
        );
        symlinkSync(join(sandbox.dir, "outside.py"), join(sandbox.root, "tests/linked.py"));
        rmSync(join(sandbox.root, "tests/swap"), { recursive: true });
        symlinkSync(join(sandbox.dir, "outside-dir"), join(sandbox.root, "tests/swap"));
        symlinkSync(join(sandbox.dir, "outside.tsx"), join(sandbox.root, "stories/linked.tsx"));
        symlinkSync(join(sandbox.dir, "outside-package.json"), join(sandbox.root, "package.json"));
        chmodSync(join(sandbox.root, "tests/no-read.swift"), 0);
        const expectedSkipped = [
          ...invalid,
          "tests/linked.py",
          "tests/swap/probe.py",
          "tests/no-read.swift",
          "stories/linked.tsx",
          "package.json",
        ].toSorted();
        try {
          const raw = invoke(sandbox, "spec", "check", "--strict", "--json");
          expect(raw.code).toBe(0);
          expect(raw.stderr).toBe("");
          const checked = JSON.parse(raw.stdout) as CheckSpecResult;
          expect(checked.diagnostics).toEqual([]);
          expect(checked.advisories?.map((a) => a.file)).toEqual(expectedSkipped);
          expect(
            checked.advisories?.every(
              (a) => a.code === "ANCHOR_SOURCE_SKIPPED" && !Object.hasOwn(a, "severity"),
            ),
          ).toBe(true);
          const unified = invoke(sandbox, "check", "--strict", "--format=json");
          expect(unified.code).toBe(0);
          const result = JSON.parse(unified.stdout) as UnifiedCheckResult;
          expect(result.diagnostics).toEqual([]);
          expect(result.advisories).toEqual(checked.advisories ?? []);
          const preflight = anchorsCheck(sandbox, 0, "test:tests/good.py::test_good");
          expect(preflight.advisories).toEqual(checked.advisories);
          const missing = anchorsCheck(
            sandbox,
            1,
            "test:test_invalid_utf8",
            "test:tests/linked.py::test_outside_file",
            "test:tests/swap/probe.py::test_outside_parent",
            "test:testUnreadable",
            "story:stories/linked.tsx::External",
            "check:outside",
          );
          expect(missing.diagnostics.length).toBe(6);
          expect(
            missing.diagnostics.every(
              (d) => d.severity === "error" && d.code.startsWith("MISSING_"),
            ),
          ).toBe(true);
          expect(missing.advisories?.map((a) => a.file)).toEqual(expectedSkipped);
          // Also exercise the explicit-only story and check discovery branches.
          const storyOnly = anchorsCheck(sandbox, 1, "story:stories/linked.tsx::External");
          expect(storyOnly.advisories?.map((a) => a.file)).toEqual(["stories/linked.tsx"]);
          const checkOnly = anchorsCheck(sandbox, 1, "check:outside");
          expect(checkOnly.advisories?.map((a) => a.file)).toEqual(["package.json"]);
          const valid = anchorsCheck(sandbox, 0, "story:stories/real.tsx::Primary", "check:verify");
          expect(valid.diagnostics).toEqual([]);
          // spec index does not collect evidence or consume advisory findings.
          const indexed = invoke(sandbox, "spec", "index", "--json");
          expect(indexed.code).toBe(0);
          expect(JSON.parse(indexed.stdout).diagnostics).toEqual([]);
          expect(JSON.parse(indexed.stdout).advisories).toBe(undefined);
        } finally {
          chmodSync(join(sandbox.root, "tests/no-read.swift"), 0o600);
        }
      },
    );
  });

  test("Living Specs and spec.ts retain strict UTF-8 and symlink failures", () => {
    const metadata = "specs/changes/chg-123456-behavior/spec.ts";
    withSandbox(
      {
        setup: "repo",
        files: {
          "docs/INDEX.md": "---\ntype: docs_index\ndescription: Docs\n---\n# Index\n",
          [LIVING]: "# Behavior\n",
          "specs/changes/chg-123456-behavior/spec.md": "# Change\n",
          [metadata]:
            'import {defineSpecChange} from "vasco/dsl";\nexport default defineSpecChange({ version:1, id:"chg-123456",title:"Change",kind:"other",areas:[],targets:[],created:"2026-01-01T00:00:00Z"});\n',
        },
      },
      (sandbox) => {
        writeFileSync(join(sandbox.root, LIVING), new Uint8Array([0xff]));
        writeFileSync(join(sandbox.root, metadata), new Uint8Array([0xff]));
        const spec = invoke(sandbox, "spec", "check", "--strict", "--json");
        expect(spec.code).toBe(1);
        const checked = JSON.parse(spec.stdout) as CheckSpecResult;
        expect(
          checked.diagnostics.filter((d) => d.code === "SPEC_FILE_ERROR").map((d) => d.file),
        ).toEqual([metadata, LIVING]);
        expect(checked.advisories).toBe(undefined);
        const fmt = invoke(sandbox, "check", "--only=fmt", "--format=json");
        expect(fmt.code).toBe(1);
        expect(
          (JSON.parse(fmt.stdout) as UnifiedCheckResult).diagnostics.some(
            (d) => d.file === metadata && d.code === "SPEC_FILE_ERROR",
          ),
        ).toBe(true);
        sandbox.write({ "outside.ts": "export const fake = {};\n" }, sandbox.dir);
        rmSync(join(sandbox.root, metadata));
        symlinkSync(join(sandbox.dir, "outside.ts"), join(sandbox.root, metadata));
        const linked = invoke(sandbox, "spec", "index", "--json");
        expect(linked.code).toBe(1);
        expect(
          JSON.parse(linked.stdout).diagnostics.some(
            (d: { code: string; file: string }) =>
              d.code === "SPEC_FILE_ERROR" && d.file === metadata,
          ),
        ).toBe(true);
        expect(invoke(sandbox, "check", "--only=fmt", "--format=json").code).toBe(1);
      },
    );
  });
});

test("all anchor inventory counts occurrences, ignores literals, and fails unresolved rows", () => {
  const change = "specs/changes/chg-123456-example/spec.md";
  withSandbox(
    {
      setup: "repo",
      files: {
        "specs/vasco-spec.ts":
          'import { defineSpecConfig } from "vasco/dsl";\nexport default defineSpecConfig({version:1, areas:{legacy:{paths:["src/**"],specs:["legacy/"]}}});\n',
        "legacy/contract.md":
          "# Legacy\n\n### req-123456: Contract\n- Verified-by: manual:inspect\n- Verified-by: manual:inspect\n\n```md\n- Verified-by: nope\n```\n- Verified-by: invalid\n- Verified-by: test:old.ts::unique\n- Verified-by: test:shared\n- Verified-by: check:missing\n",
        [change]: "# Change\n\n## Verification\n- Verified-by: manual:review\n",
        [change.replace(".md", ".ts")]:
          'import { defineSpecChange } from "vasco/dsl";\nexport default defineSpecChange({version:1,id:"chg-123456",title:"Example",kind:"other",areas:[],targets:[],created:"2026-12-09T00:00:00Z"});\n',
        "tests/a.test.ts":
          'import { test } from "bun:test";\ntest("unique",()=>{});\ntest("shared",()=>{});\n',
        "tests/b.test.ts": 'import { test } from "bun:test";\ntest("shared",()=>{});\n',
        "docs/example.md": "# Example\n- Verified-by: invalid\n",
      },
    },
    (sandbox) => {
      const before = sandbox.git(sandbox.root, "status", "--porcelain");
      const raw = invoke(sandbox, "spec", "check-anchors", "--all", "--format=json");
      expect(raw.code).toBe(1);
      const result = JSON.parse(raw.stdout);
      expect(result.anchors).toEqual([
        {
          anchor: "manual:inspect",
          file: "legacy/contract.md",
          line: 4,
          reqId: "req-123456",
          ok: true,
        },
        {
          anchor: "manual:inspect",
          file: "legacy/contract.md",
          line: 5,
          reqId: "req-123456",
          ok: true,
        },
        { anchor: "invalid", file: "legacy/contract.md", line: 10, reqId: "req-123456", ok: false },
        {
          anchor: "test:old.ts::unique",
          file: "legacy/contract.md",
          line: 11,
          reqId: "req-123456",
          ok: false,
        },
        {
          anchor: "test:shared",
          file: "legacy/contract.md",
          line: 12,
          reqId: "req-123456",
          ok: false,
        },
        {
          anchor: "check:missing",
          file: "legacy/contract.md",
          line: 13,
          reqId: "req-123456",
          ok: false,
        },
        { anchor: "manual:review", file: change, line: 4, reqId: null, ok: true },
      ]);
      expect(result.summary).toEqual({ total: 7, passed: 3, failed: 4 });
      expect(result.anchorFixes.length).toBe(1);
      expect(invoke(sandbox, "spec", "check-anchors", "--all").stdout).toContain(
        "7 total, 3 passed, 4 failed",
      );
      expect(invoke(sandbox, "spec", "check-anchors", "--all", "manual:review").code).toBe(2);
      expect(invoke(sandbox, "spec", "check-anchors").code).toBe(2);
      expect(sandbox.git(sandbox.root, "status", "--porcelain")).toBe(before);
      chmodSync(join(sandbox.root, "legacy/contract.md"), 0);
      expect(invoke(sandbox, "spec", "check-anchors", "--all").code).toBe(1);
      chmodSync(join(sandbox.root, "legacy/contract.md"), 0o644);
      rmSync(join(sandbox.root, "legacy/contract.md"));
      symlinkSync("../docs/example.md", join(sandbox.root, "legacy/contract.md"));
      expect(invoke(sandbox, "spec", "check-anchors", "--all").code).toBe(1);
    },
  );
  withSandbox({ setup: "repo" }, (sandbox) => {
    const result = invoke(sandbox, "spec", "check-anchors", "--all", "--format=json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: true,
      diagnostics: [],
      anchorFixes: [],
      anchors: [],
      summary: { total: 0, passed: 0, failed: 0 },
    });
  });
});

test("all anchor inventory includes active packages regardless of approval state and reports parse errors", () => {
  withSandbox({ setup: "repo" }, (sandbox) => {
    const draft = invoke(sandbox, "spec", "new", "draft", "--kind=other", "--json");
    expect(draft.code).toBe(0);
    const approved = invoke(sandbox, "spec", "new", "approved", "--kind=other", "--json");
    expect(approved.code).toBe(0);
    const amended = invoke(sandbox, "spec", "new", "amended", "--kind=other", "--json");
    expect(amended.code).toBe(0);
    const changes = [draft, approved, amended].map((result) => JSON.parse(result.stdout));
    for (const change of changes)
      sandbox.write({
        [change.markdownPath]: "# Change\n\n## Verification\n- Verified-by: manual:review\n",
      });
    const status = JSON.parse(invoke(sandbox, "spec", "status", "--json").stdout).status;
    for (const change of changes.slice(1)) {
      const digest = status.find((row: { id: string }) => row.id === change.meta.id).digest;
      expect(
        invoke(sandbox, "spec", "approve", change.meta.id, "--digest=" + digest, "--by=reviewer")
          .code,
      ).toBe(0);
    }
    expect(invoke(sandbox, "spec", "amend", changes[2].meta.id, "--reason=fixture").code).toBe(0);
    const result = invoke(sandbox, "spec", "check-anchors", "--all", "--format=json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).summary).toEqual({ total: 3, passed: 3, failed: 0 });
    sandbox.write({ [changes[0].metadataPath]: "not a contract" });
    const invalid = invoke(sandbox, "spec", "check-anchors", "--all", "--format=json");
    expect(invalid.code).toBe(1);
    expect(JSON.parse(invalid.stdout).summary.total).toBe(3);
  });
});
