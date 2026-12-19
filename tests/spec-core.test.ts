import { describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { gitReadOut, runReadOnlyGit, runReadOnlyGitBytes } from "../src/core/git.ts";
import { AUTO_INDEX_START, AUTO_INDEX_END, SPEC_MAP } from "../src/doc/auto-index.ts";
import { scanMarkdown as scanDocMarkdown } from "../src/doc/scanner.ts";
import { loadWriteGuard } from "../src/doc/write-guard.ts";
import { applyTextEdits } from "../src/spec/edits.ts";
import { hasDiagnosticErrors, type Diagnostic } from "../src/dsl/diagnostics.ts";
import {
  SPEC_CHANGE_ID_PATTERN,
  type SpecChange,
  type SpecConfig,
} from "../src/dsl/spec-contracts.ts";
import {
  BUILTIN_SPEC_TEMPLATES,
  amendSpec,
  approveSpec,
  auditSpecs,
  canonicalRequirementHash,
  canonicalSpecDigest,
  SPEC_DIFF_MARKDOWN_MARKER,
  checkDiff,
  checkSpecs,
  closeSpec,
  diffSpecs,
  dropSpec,
  formatSpecDiffMarkdown,
  previewClose,
  computeDigest,
  context,
  contextForIndex,
  deltaInit,
  deriveSpecState,
  evalBundle,
  indexBundle,
  indexSpecs,
  initSpecs,
  matchSpecGlob,
  newSpec,
  normalizeSpecMarkdown,
  parseChangeSpec,
  parseLivingSpec,
  parseSpecConfig,
  query,
  renderSpecChange,
  specDiff,
  specHistory,
  specStatus,
  verifyClosedArchive,
  type ChangePackage,
  type SpecBundle,
} from "../src/spec/index.ts";

const CREATED = "2026-12-09T03:00:00Z";
const TARGET = "specs/domains/behavior.md";
const ID = "chg-ab12cd";
const REQ = "req-ab12cd";
const DIR = `specs/changes/${ID}-example`;
const OLD = `# Behavior\n\n### ${REQ} (CR-13): Stable behavior\nOld contract.\n`;
const BASELINE = parseLivingSpec(TARGET, OLD).spec.requirements[0]?.hash ?? "";
const MODIFIED = `# Change\n\n## Delta\n\n### MODIFIED ${REQ} @ sha256:${BASELINE}: Stable behavior\nNew contract.\n`;
const INTEGRATED = OLD.replace("Old contract.", "New contract.");
const META: SpecChange = {
  version: 1,
  id: ID,
  title: "Example change",
  kind: "feature",
  areas: ["domains"],
  targets: [TARGET],
  created: CREATED,
};

function configText(config: SpecConfig): string {
  return `import { defineSpecConfig } from "../.vasco/dsl/spec-contracts.ts";\nexport default defineSpecConfig(${JSON.stringify(config)});\n`;
}

function packageFiles(meta: SpecChange, text: string, slug = "example"): Record<string, string> {
  const dir = `specs/changes/${meta.id}-${slug}`;
  return { [dir + "/spec.md"]: text, [dir + "/spec.ts"]: renderSpecChange(meta) };
}

function codes(result: { readonly diagnostics: readonly Diagnostic[] }): string[] {
  return result.diagnostics.map((diagnostic) => diagnostic.code);
}

function noErrors(result: { readonly diagnostics: readonly Diagnostic[] }): void {
  if (hasDiagnosticErrors(result.diagnostics))
    throw new Error(JSON.stringify(result.diagnostics, null, 2));
}

function requireValue<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected fixture value.");
  return value;
}

function fixtureBundle(
  files: Readonly<Record<string, string>>,
  options: Partial<SpecBundle> = {},
): SpecBundle {
  return { files, headFiles: {}, now: CREATED, ...options };
}

describe("SDD canonical digest and inert contracts", () => {
  test("matches an independent SHA-256 vector and normalizes only allowed whitespace", () => {
    const meta: SpecChange = {
      ...META,
      kind: "feature",
      areas: ["ui", "api"],
      targets: ["specs/z.md", "specs/a.md"],
      refs: ["chg-123456", "adr-ab12cd"],
    };
    const text = "\uFEFF# Café  \r\nBody\t\r\r\n";
    const digest = canonicalSpecDigest(new TextEncoder().encode(text), meta);
    expect(digest).toBe("sha256:2a54a9f8a50fcd71c45660b62e7416b9507fe2ab83c0f34586a3cdb5f0778ec9");
    expect(
      computeDigest("# Café\nBody\n", {
        ...meta,
        areas: ["api", "ui"],
        targets: ["specs/a.md", "specs/z.md"],
        refs: ["adr-ab12cd", "chg-123456"],
      }),
    ).toBe(digest);
    expect(canonicalRequirementHash("### req-ab12cd: One\r\nBody   \n\n")).toBe("09000d14c46a");
    expect(normalizeSpecMarkdown("\uFEFF\uFEFFtext\u00a0\t\r\n\r")).toBe("\uFEFFtext\u00a0\n");
    expect(normalizeSpecMarkdown("a \u2028b\t")).toBe("a \u2028b\n");
    expect(canonicalSpecDigest("Cafe\u0301", meta)).not.toBe(canonicalSpecDigest("Café", meta));
    expect(canonicalSpecDigest("\uFEFF\uFEFFCafé", meta)).not.toBe(
      canonicalSpecDigest("Café", meta),
    );
    expect(() => canonicalSpecDigest(new Uint8Array([0xc3, 0x28]), meta)).toThrow();
    expect(() => canonicalSpecDigest("\ud800", meta)).toThrow();
  });

  test("all governance fields affect approval; non-governance receipt fields do not", () => {
    const digest = canonicalSpecDigest(MODIFIED, META);
    const approved: SpecChange = {
      ...META,
      approved: { digest, blob: "a".repeat(40), at: CREATED, by: "reviewer" },
    };
    expect(deriveSpecState(META, digest)).toBe("Draft");
    expect(deriveSpecState(approved, digest)).toBe("Approved");
    const nonGovernanceEdit: SpecChange = {
      ...approved,
      title: "Different title",
      created: "2026-12-10T00:00:00Z",
    };
    expect(canonicalSpecDigest(MODIFIED, nonGovernanceEdit)).toBe(digest);
    for (const edits of [
      { id: "chg-123456" },
      { kind: "bug" },
      { areas: ["ui"] },
      { targets: ["specs/ui/a.md"] },
      { refs: ["adr-ab12cd"] },
    ]) {
      expect(canonicalSpecDigest(MODIFIED, { ...approved, ...edits })).not.toBe(digest);
    }
    expect(canonicalSpecDigest(MODIFIED, { ...META, refs: [] })).toBe(digest);
    expect(deriveSpecState(approved, canonicalSpecDigest(MODIFIED + "Extra\n", META))).toBe(
      "Amended",
    );
    const amended: SpecChange = {
      ...approved,
      amendments: [{ reason: "Clarify", at: CREATED, priorDigest: digest }],
    };
    expect(canonicalSpecDigest(MODIFIED, amended)).toBe(digest);
    expect(deriveSpecState(amended, digest)).toBe("Amended");
    expect(
      deriveSpecState(
        {
          ...amended,
          approved: { ...requireValue(approved.approved), at: "2026-12-09T03:00:01Z" },
        },
        digest,
      ),
    ).toBe("Approved");
  });

  test("rejects executable or noncanonical metadata imports and mismatched IDs", () => {
    const text = renderSpecChange(META, "../../../.vasco/dsl/index.ts", "change");
    const parsed = parseChangeSpec(DIR, MODIFIED, text);
    noErrors(parsed);
    expect(parsed.change?.meta.id).toBe(ID);
    expect(parsed.change?.exportName).toBe("change");
    expect(
      codes(
        parseChangeSpec(DIR, MODIFIED, text.replace("../../../.vasco/dsl/index.ts", "./driver.ts")),
      ),
    ).toContain("UNTRUSTED_HELPER_IMPORT");
    expect(
      hasDiagnosticErrors(parseChangeSpec(DIR, MODIFIED, text + "\nconsole.log(1);").diagnostics),
    ).toBe(true);
    expect(
      codes(parseChangeSpec(DIR, MODIFIED, renderSpecChange({ ...META, id: "chg-123456" }))),
    ).toContain("SPEC_ID_MISMATCH");
    expect(
      codes(
        parseSpecConfig(
          'import { defineSpecConfig } from "vasco/dsl"; export default defineSpecConfig({version: 1, status: "Draft"});',
        ),
      ),
    ).toContain("UNKNOWN_KEY");
  });

  test("renders idiomatic inert TypeScript, omits empty refs, and preserves digest and receipts", () => {
    const meta: SpecChange = {
      ...META,
      title: 'Quoted "version": 1 in a title',
      refs: [],
      approved: {
        digest: canonicalSpecDigest(MODIFIED, META),
        blob: "a".repeat(40),
        at: CREATED,
        by: "Fixture Reviewer",
      },
      amendments: [
        {
          reason: 'Clarify "version": 1,\n  with a tab\tand a backslash \\.',
          at: CREATED,
          priorDigest: canonicalSpecDigest(MODIFIED, META),
        },
      ],
    };
    const rendered = renderSpecChange(meta);
    expect(rendered).toContain("\n  version: 1,\n");
    expect(rendered).toContain('\n  areas: ["domains"],\n');
    expect(rendered).toContain("\n  approved: {\n    digest:");
    expect(rendered).toContain("\n      priorDigest:");
    expect(rendered).not.toMatch(/^\s+"[A-Za-z_$][A-Za-z0-9_$]*":/m);
    expect(rendered).not.toMatch(/^\s+refs:/m);
    const parsed = parseChangeSpec(DIR, MODIFIED, rendered);
    noErrors(parsed);
    const { refs: _refs, ...expected } = meta;
    expect(parsed.change?.meta).toEqual(expected);
    expect(parsed.change?.digest).toBe(canonicalSpecDigest(MODIFIED, meta));

    const withRefs = { ...meta, refs: ["adr-123456", "peer:chg-234567"] };
    const withRefsText = renderSpecChange(withRefs, "../../../.vasco/dsl/index.ts", "change");
    expect(withRefsText).toContain('refs: ["adr-123456", "peer:chg-234567"],');
    const parsedRefs = parseChangeSpec(DIR, MODIFIED, withRefsText);
    noErrors(parsedRefs);
    expect(parsedRefs.change?.meta).toEqual(withRefs);
    expect(parsedRefs.change?.digest).toBe(canonicalSpecDigest(MODIFIED, withRefs));
    // Non-identifier keys remain quoted (the schema still rejects unknown keys).
    const extra = { ...META, "non-identifier": "value" };
    const extraText = renderSpecChange(extra);
    expect(extraText).toContain('"non-identifier": "value"');
    expect(codes(parseChangeSpec(DIR, MODIFIED, extraText))).toContain("UNKNOWN_KEY");
  });
});

describe("CommonMark-aware requirement and delta block parser", () => {
  test("skips fences with mismatched closing markers/lengths, indentation, containers, and all HTML block classes", () => {
    const example = "### req-123456: Example only";
    const doc =
      [
        "# Real document",
        "",
        "   ````md",
        example,
        "```",
        example,
        "~~~~",
        example,
        "   `````  ",
        "",
        "~~~markdown",
        example,
        "```",
        example,
        "~~~~  ",
        "",
        "    " + example,
        "\t" + example,
        "",
        "- ```md",
        "  " + example,
        "  - Verified-by: `check:fake`",
        "  ```",
        "",
        "- Parent",
        "  - Child",
        "  " + example,
        "",
        "> " + example,
        "",
        "<!--",
        example,
        "-->",
        "",
        '<pre class="example">',
        example,
        "</pre>",
        "",
        "<?sample",
        example,
        "?>",
        "",
        "<![CDATA[",
        example,
        "]]>",
        "",
        "<!DOCTYPE",
        example,
        ">",
        "",
        "<div>",
        example,
        "</div>",
        example,
        "",
        "<custom-example>",
        example,
        "</custom-example>",
        example,
        "",
        "  ### req-ab12cd (CR-13): Real requirement ###",
        "Current invariant.",
        "- Verified-by: `manual:Review the UI`",
        "",
        "```md",
        "- Verified-by: `test:fake`",
        example,
        "```",
        "",
        "## Next section",
        "Not part of the requirement.",
      ].join("\n") + "\n";
    const parsed = parseLivingSpec(TARGET, doc);
    noErrors(parsed);
    expect(parsed.spec.requirements.map((req) => req.id)).toEqual([REQ]);
    const req = requireValue(parsed.spec.requirements[0]);
    expect(req.legacyAlias).toBe("CR-13");
    expect(req.title).toBe("Real requirement");
    expect(req.markdown).toContain(example); // Literal examples stay in the hashed block.
    expect(req.markdown).not.toContain("Next section");
    expect(req.anchors.map((anchor) => anchor.value)).toEqual(["Review the UI"]);
    expect(parsed.spec.anchors.length).toBe(1);
  });

  test("unclosed fences suppress examples; headings after setext sections are recognized", () => {
    const text =
      "Living\n======\n\n### req-ab12cd: Real\nText\n\nSection\n-------\n\n### req-123456: Second\nText\n\n````\n### req-234567: Fake\n```\n";
    const result = parseLivingSpec(TARGET, text);
    expect(result.spec.title).toBe("Living");
    expect(result.spec.requirements.map((req) => req.id)).toEqual([REQ, "req-123456"]);
    expect(result.spec.requirements[0]?.body).toBe("Text\n");
  });

  test("only live normative delta headings count, requiring baseline prefixes on updates/removals", () => {
    const text = [
      "# Delta",
      "",
      "~~~md",
      "### ADDED req-123456: Fake",
      "~~~",
      "",
      "    ### MODIFIED req-123456 @ sha256:123456789abc: Fake",
      "",
      "### ADDED req-234567: Added",
      "New requirement.",
      "",
      `### MODIFIED ${REQ} @ sha256:${BASELINE}: Changed`,
      "New content.",
      "",
      "### REMOVED req-345678 @ sha256:abcdef123456: Removed",
      "",
      "### MODIFIED req-456789: Missing baseline",
      "",
      "### ADDED req-io12lu: Invalid Crockford",
      "",
      "### REMOVED req-567890 @ sha256:123456789ABC: Uppercase hash",
    ].join("\n");
    const parsed = parseChangeSpec(DIR, text, renderSpecChange(META));
    expect(parsed.change?.deltas.map((delta) => delta.operation)).toEqual([
      "ADDED",
      "MODIFIED",
      "REMOVED",
    ]);
    expect(parsed.change?.deltas[1]?.baseline).toBe(BASELINE);
    expect(parsed.diagnostics.filter((d) => d.code === "INVALID_DELTA_HEADING").length).toBe(3);
    for (const [heading, problem] of [
      ["ADDED req-ab12: Short", "ID length"],
      ["ADDED req-io12lu: Invalid", "alphabet"],
      ["MODIFIED req-ab12cd: Missing", "Missing @ sha256:"],
      ["REMOVED req-ab12cd @ sha256:abc: Short", "hash length"],
      ["MODIFIED req-ab12cd @ sha256:ABCDEF123456: Case", "lowercase hexadecimal"],
      ["ADDED req-ab12cd - Missing colon", "punctuation"],
    ] as const) {
      const line = "### " + heading;
      const issue = parseChangeSpec(DIR, line, renderSpecChange(META)).diagnostics.find(
        (d) => d.code === "INVALID_DELTA_HEADING",
      );
      expect(issue?.message).toContain(line);
      expect(issue?.message).toContain(problem);
      expect(issue?.fix).toContain("vasco spec delta-init");
    }
  });
});

describe("pure bundle evaluation, baseline and reference rules", () => {
  test("missing area spec warnings distinguish typos, existing specs and active planned targets", () => {
    const missing = "specs/domains/typo.md";
    const planned = "specs/ui/planned.md";
    const plannedDir = "specs/decisions/";
    const config: SpecConfig = {
      version: 1,
      areas: {
        runtime: {
          paths: ["src/**"],
          specs: [TARGET, missing, planned, "specs/architecture/", plannedDir],
        },
      },
    };
    const living = {
      "specs/vasco-spec.ts": configText(config),
      [TARGET]: OLD,
      "specs/architecture/boundaries.md": "# Boundaries\n",
    };
    const plannedChanges = packageFiles(
      { ...META, kind: "other", targets: [planned, "specs/decisions/future.md"] },
      "# Planned\n",
    );
    const result = evalBundle(fixtureBundle({ ...living, ...plannedChanges }));
    noErrors(result);
    expect(result.diagnostics).toEqual([
      {
        code: "MISSING_AREA_SPEC",
        severity: "warning",
        file: "specs/vasco-spec.ts",
        field: "areas.runtime.specs",
        message: `Area "runtime" references missing Living Spec "${missing}".`,
        fix: "Create the Living Spec, target it from an active change, or fix the path in specs/vasco-spec.ts.",
      },
    ]);
    expect(
      evalBundle(fixtureBundle({ ...living, ...plannedChanges, [missing]: "# New spec\n" }))
        .diagnostics,
    ).toEqual([]);

    // Neither a closed change nor a similarly named path satisfies a missing
    // registration. Directory registrations are satisfied by descendants.
    const withoutActive = evalBundle(
      fixtureBundle(
        { ...living, "specs/decisions-old/other.md": "# Other\n" },
        { closedChanges: [ID] },
      ),
    );
    expect(
      withoutActive.diagnostics
        .filter((d) => d.code === "MISSING_AREA_SPEC")
        .map((d) => d.message)
        .toSorted(),
    ).toEqual(
      [missing, planned, plannedDir]
        .map((path) => `Area "runtime" references missing Living Spec "${path}".`)
        .toSorted(),
    );
  });

  test("working-tree integration works against HEAD, with a deterministic serializable index", () => {
    const config: SpecConfig = {
      version: 1,
      areas: { domains: { paths: ["src/**"], specs: ["specs/domains/"] } },
    };
    const meta = { ...META, refs: ["chg-123456", "adr-234567", "peer:chg-345678"] };
    const files = {
      "specs/vasco-spec.ts": configText(config),
      [TARGET]: INTEGRATED,
      "specs/decisions/adr-234567-subject.md": "# Decision\n",
      ...packageFiles(meta, MODIFIED),
    };
    const input = fixtureBundle(files, {
      headFiles: { [TARGET]: OLD },
      closedChanges: ["chg-123456"],
      touchedPaths: [DIR + "/spec.ts"],
      blobOids: { [DIR + "/spec.md"]: "a".repeat(40) },
    });
    const result = evalBundle(input);
    noErrors(result);
    expect(codes(result)).toEqual(["CROSS_REPO_REF_UNCHECKED"]);
    expect(result.index.livingSpecs.length).toBe(2);
    expect(result.status[0]?.state).toBe("Draft");
    expect(result.status[0]?.blobOid).toBe("a".repeat(40));
    expect(result.status[0]?.touched).toBe(true);
    expect(result.digests[ID]).toBe(canonicalSpecDigest(MODIFIED, meta));
    const reversed = Object.fromEntries(Object.entries(files).toReversed());
    expect(JSON.stringify(evalBundle({ ...input, files: reversed }))).toBe(JSON.stringify(result));
    const resolved = evalBundle({ ...input, workspaceRefs: { peer: ["chg-345678"] } });
    expect(resolved.diagnostics).toEqual([]);
    expect(codes(evalBundle({ ...input, workspaceRefs: { peer: [] } }))).toContain(
      "MISSING_SPEC_REF",
    );
    expect(codes(evalBundle({ ...input, closedChanges: [] }))).toContain("MISSING_SPEC_REF");
    expect(codes(evalBundle({ ...input, headFiles: { [TARGET]: INTEGRATED } }))).toContain(
      "BASELINE_MISMATCH",
    );
    expect(codes(evalBundle({ ...input, headFiles: {} }))).toContain("MISSING_BASELINE");
  });

  test("same-tree conflicting edits, duplicate additions and living IDs fail; exact integrated additions pass", () => {
    const add = "### ADDED req-123456: Added\nAdd body.\n";
    const addLiving = "### req-123456: Added\nAdd body.\n";
    const files = { [TARGET]: OLD + "\n" + addLiving, ...packageFiles(META, add) };
    noErrors(evalBundle(fixtureBundle(files, { headFiles: { [TARGET]: OLD } })));
    expect(
      codes(evalBundle(fixtureBundle(files, { headFiles: { [TARGET]: files[TARGET] } }))),
    ).toContain("DUPLICATE_REQUIREMENT_ID");
    expect(
      codes(evalBundle(fixtureBundle({ ...files, "specs/ui/duplicate.md": addLiving }))),
    ).toContain("DUPLICATE_REQUIREMENT_ID");
    expect(
      codes(
        evalBundle(
          fixtureBundle(
            { ...files, ...packageFiles({ ...META, id: "chg-123456" }, add) },
            { headFiles: { [TARGET]: OLD } },
          ),
        ),
      ),
    ).toContain("DUPLICATE_REQUIREMENT_ID");
    const remove = `### REMOVED ${REQ} @ sha256:${BASELINE}: Stable behavior\n`;
    const conflict = evalBundle(
      fixtureBundle(
        {
          [TARGET]: OLD,
          ...packageFiles(META, MODIFIED),
          ...packageFiles({ ...META, id: "chg-123456" }, remove),
        },
        { headFiles: { [TARGET]: OLD } },
      ),
    );
    expect(codes(conflict)).toContain("CONCURRENT_DELTA_CONFLICT");
    expect(codes(conflict)).toContain("OVERLAPPING_CHANGES");
    expect(codes(conflict)).not.toContain("DUPLICATE_REQUIREMENT_ID");
    noErrors(
      evalBundle(
        fixtureBundle(
          { [TARGET]: "# Behavior\n", ...packageFiles(META, remove) },
          { headFiles: { [TARGET]: OLD } },
        ),
      ),
    );
    expect(
      codes(
        evalBundle(
          fixtureBundle(
            {
              [TARGET]: OLD.replace("Old contract.", "Different local edit."),
              ...packageFiles(META, MODIFIED),
            },
            { headFiles: { [TARGET]: OLD } },
          ),
        ),
      ),
    ).toContain("DELTA_INTEGRATION_CONFLICT");
  });

  test("drafts may name future targets, but only Living Spec paths; bloat and stale thresholds are deterministic", () => {
    const many =
      "# Lots\n\n" +
      Array.from(
        { length: 26 },
        (_, index) => `### req-0000${index.toString(16).padStart(2, "0")}: Requirement\nBody\n\n`,
      ).join("");
    const files = {
      "specs/domains/many.md": many,
      "specs/ui/long.md": "# Long\n" + "word\n".repeat(300),
      ...packageFiles({ ...META, targets: ["specs/domains/future.md"] }, "# Draft\n"),
    };
    const result = evalBundle(fixtureBundle(files, { now: "2027-02-01T00:00:00Z" }));
    noErrors(result);
    expect(result.diagnostics.filter((d) => d.code === "SPEC_L1_BLOAT").length).toBe(2);
    expect(codes(result)).toContain("STALE_CHANGE");
    expect(
      codes(
        evalBundle(
          fixtureBundle(
            packageFiles({ ...META, targets: ["docs/not-configured.md"] }, "# Draft\n"),
          ),
        ),
      ),
    ).toContain("INVALID_SPEC_TARGET");
    const small = evalBundle(
      fixtureBundle({
        "specs/vasco-spec.ts": configText({ version: 1, bloatLimits: { maxLines: 2, maxReqs: 1 } }),
        [TARGET]: OLD,
      }),
    );
    expect(codes(small)).toContain("SPEC_L1_BLOAT");
    expect(codes(evalBundle({ files: { "../outside.md": "bad", [TARGET]: "\ud800" } }))).toContain(
      "INVALID_SPEC_BUNDLE",
    );
    expect(
      codes(evalBundle({ files: {}, closedChanges: "not-array" } as unknown as SpecBundle)),
    ).toContain("INVALID_SPEC_BUNDLE");
  });
});

describe("verification anchors use declarations, not substring matches", () => {
  const sources = {
    "model/Cargo.toml": '[package]\nname = "model"\n',
    "model/src/short_id.rs": [
      "// #[test] fn commented() {}",
      "/* #[test] fn block_comment() {} */",
      'const SAMPLE: &str = r#"#[test] fn inside_string() {}"#;',
      "#[test] #[ignore] fn ignored() {}",
      '#[ignore = "later"] #[tokio::test] async fn ignored_async() {}',
      "fn helper() {}",
      "#[test] fn roundtrip_prefixed_ids() {}",
      '#[tokio::test(flavor = "current_thread")] async fn async_test() {}',
      "#[sqlx::test] async fn db_test() {}",
      "mod nested { #[test] fn module_test() {} }",
      "#[cfg(test)] mod tests { #[test] fn conventional() {} }",
    ].join("\n"),
    "web/package.json": '{"name":"@demo/web","scripts":{"lint":"lint"}}',
    "web/src/behavior.test.ts": [
      "// test('line comment', () => {});",
      "/* it('comment', () => {}); */",
      "const s = \"test('string example', () => {})\";",
      'const regex = /test("regex sample",/;',
      "test.skip('skipped', () => {});",
      "it.todo('todo');",
      "test('actual test', () => {});",
      'it("another test", () => {});',
    ].join("\n"),
    "go/behavior_test.go":
      "package example\n// func TestComment(t *testing.T) {}\nfunc TestActual(t *testing.T) {}\n",
    "web/Behavior.stories.tsx":
      "export const Primary = {};\nconst Internal = {};\nexport { Internal as Secondary };\n// export const Fake = {};\nexport { type Foo as TypeOnly };",
    justfile: "verify:\n    echo ok\n# missing:\nvalue := 'not a recipe'\n",
  };

  function anchorsDoc(values: readonly string[]): string {
    return (
      `# Behavior\n\n### ${REQ}: Verify\nInvariant.\n` +
      values.map((value) => `- Verified-by: \`${value}\`\n`).join("")
    );
  }

  test("resolves qualified Rust/TS/Go test identities, story exports, and recipe/manual anchors", () => {
    const result = evalBundle(
      fixtureBundle({
        ...sources,
        [TARGET]: anchorsDoc([
          "test:model::short_id::roundtrip_prefixed_ids",
          "test:model::short_id::async_test",
          "test:model::short_id::db_test",
          "test:model::short_id::nested::module_test",
          "test:model::short_id::conventional",
          "test:@demo/web::behavior.test::actual test",
          "test:web/src/behavior.test.ts::another test",
          "test:go/behavior_test.go::TestActual",
          "story:web/Behavior.stories.tsx::Primary",
          "story:web/Behavior.stories.tsx::Secondary",
          "check:verify",
          "manual:Inspect screenshot",
        ]),
      }),
    );
    noErrors(result);
    expect(result.index.livingSpecs[0]?.anchors.length).toBe(12);
  });

  test("rejects comments, ignored tests, wrong identity namespaces and missing/invalid anchors", () => {
    const values = [
      "test:model::short_id::commented",
      "test:model::short_id::block_comment",
      "test:model::short_id::inside_string",
      "test:model::short_id::ignored",
      "test:model::short_id::ignored_async",
      "test:model::short_id::helper",
      "test:model::other::roundtrip_prefixed_ids",
      "test:web/src/behavior.test.ts::line comment",
      "test:web/src/behavior.test.ts::string example",
      "test:web/src/behavior.test.ts::regex sample",
      "test:web/src/behavior.test.ts::skipped",
      "test:go/behavior_test.go::TestComment",
      "story:web/Behavior.stories.tsx::Fake",
      "story:web/Behavior.stories.tsx::TypeOnly",
      "story:web/missing.stories.tsx::Primary",
      "check:missing",
      "check:value",
      "manual:",
    ];
    const result = evalBundle(fixtureBundle({ ...sources, [TARGET]: anchorsDoc(values) }));
    expect(result.diagnostics.filter((d) => d.severity === "error").length).toBe(values.length);
  });

  test("relocation is a warning with one safe fix, not a guess among ambiguous identities", () => {
    const value = "test:old/short_id.rs::roundtrip_prefixed_ids";
    const files = { ...sources, [TARGET]: anchorsDoc([value]) };
    const result = evalBundle(fixtureBundle(files));
    expect(codes(result)).toEqual(["RELOCATED_TEST_ANCHOR"]);
    expect(result.anchorFixes).toEqual([
      {
        path: TARGET,
        line: 5,
        from: value,
        to: "test:model/src/short_id.rs::roundtrip_prefixed_ids",
      },
    ]);
    const ambiguous = evalBundle(
      fixtureBundle({ ...files, "another.rs": "#[test] fn roundtrip_prefixed_ids() {}" }),
    );
    expect(codes(ambiguous)).toContain("AMBIGUOUS_TEST_ANCHOR");
    expect(ambiguous.anchorFixes).toEqual([]);
  });
});

function write(root: string, path: string, text: string): void {
  const abs = join(root, path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text, "utf8");
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function gitRun(root: string, args: readonly string[]): ReturnType<typeof Bun.spawnSync> {
  return Bun.spawnSync(["git", "-C", root, ...args], {
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

function git(root: string, ...args: string[]): string {
  const result = gitRun(root, args);
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
  return new TextDecoder("utf8", { ignoreBOM: true }).decode(result.stdout).trimEnd();
}

function initRepo(root: string): void {
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "Test Reviewer");
  git(root, "config", "user.email", "reviewer@example.invalid");
  git(root, "config", "commit.gpgSign", "false");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "core.hooksPath", "/dev/null");
}

async function withRepo(run: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "vasco-spec-core-"));
  try {
    initRepo(root);
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function commit(root: string, message: string, trailer?: string): string {
  git(root, "add", "-A");
  git(
    root,
    "commit",
    "--no-gpg-sign",
    "-m",
    message,
    ...(trailer !== undefined ? ["-m", trailer] : []),
  );
  return git(root, "rev-parse", "HEAD");
}

function seed(root: string): string {
  initSpecs(root);
  write(root, TARGET, OLD);
  return commit(root, "Seed Living Specs", "Vasco-Editorial: Initial Living Spec adoption");
}

function active(root: string, id: string): ChangePackage {
  return requireValue(indexSpecs(root).index.changes.find((change) => change.meta.id === id));
}

async function approveFixture(root: string, id: string, now = CREATED): Promise<ChangePackage> {
  // A test fixture represents a user supplying the reviewed digest.
  return approveSpec(root, id, { digest: active(root, id).digest, by: "Fixture Reviewer", now });
}

function optionalKind(root: string): void {
  write(
    root,
    "specs/vasco-spec.ts",
    configText({
      version: 1,
      kinds: { experiment: { template: "templates/experiment.md", requireApproval: false } },
    }),
  );
  write(root, "templates/experiment.md", "# {{title}}\n\n## Experiment {{id}} ({{kind}})\n");
}

describe("hardened read-only Git and live index", () => {
  test("inspection disables configured fsmonitor/diff/filter drivers without changing repo config or index", async () => {
    await withRepo(async (root) => {
      write(root, "note.txt", "original\n");
      write(root, ".gitattributes", "*.txt filter=sample diff=sample\n");
      commit(root, "initial");
      for (const key of [
        "filter.sample.clean",
        "filter.sample.smudge",
        "filter.sample.process",
        "diff.sample.textconv",
        "diff.external",
        "core.fsmonitor",
      ]) {
        git(root, "config", key, "false");
      }
      git(root, "config", "filter.sample.required", "true");
      write(root, "note.txt", "modified\n");
      const index = readFileSync(join(root, ".git/index"));
      const stat = lstatSync(join(root, ".git/index"));
      const status = await runReadOnlyGit(["status", "--porcelain=v1"], { cwd: root });
      expect(status.exitCode).toBe(0);
      expect(status.stdout).toContain("note.txt");
      expect(status.stderr).toBe("");
      const diff = await runReadOnlyGit(["diff", "--", "note.txt"], { cwd: root });
      expect(diff.exitCode).toBe(0);
      expect(diff.stdout).toContain("+modified");
      expect(diff.stderr).toBe("");
      const blob = await gitReadOut(root, ["hash-object", "note.txt"]);
      expect(blob).toBe(git(root, "hash-object", "--no-filters", "note.txt"));
      const bytes = new TextEncoder().encode("\uFEFFsnapshot\r\n");
      const raw = await runReadOnlyGitBytes(["hash-object", "--no-filters", "--stdin"], {
        cwd: root,
        stdin: bytes,
      });
      expect(raw.exitCode).toBe(0);
      expect(await gitReadOut(root, ["config", "--get", "core.hooksPath"])).toBe("/dev/null");
      expect(await gitReadOut(root, ["config", "--get", "core.fsmonitor"])).toBe("false");
      expect(git(root, "config", "--get", "filter.sample.required")).toBe("true");
      expect(git(root, "config", "--get", "filter.sample.process")).toBe("false");
      expect(readFileSync(join(root, ".git/index"))).toEqual(index);
      expect(lstatSync(join(root, ".git/index")).mtimeMs).toBe(stat.mtimeMs);
      expect(existsSync(join(root, ".git/index.lock"))).toBe(false);
      await expect(
        runReadOnlyGit(["hash-object", "-w", "note.txt"], { cwd: root }),
      ).rejects.toThrow("mutating");
    });
  });

  test("fast context/query index follows config areas/globs, legacy aliases, anchors and live edits", async () => {
    await withRepo(async (root) => {
      write(
        root,
        "specs/vasco-spec.ts",
        configText({
          version: 1,
          areas: { api: { paths: ["src/api/**/*.ts"], specs: ["docs/contracts/"] } },
          bloatLimits: { maxLines: 2 },
        }),
      );
      write(root, "docs/contracts/api.md", OLD + "- Verified-by: `check:verify`\n");
      write(root, DIR + "/spec.md", "# Change\n");
      write(
        root,
        DIR + "/spec.ts",
        renderSpecChange({ ...META, areas: ["api"], targets: ["docs/contracts/api.md"] }),
      );
      const indexed = indexSpecs(root);
      expect(indexed.index.livingSpecs.map((spec) => spec.path)).toEqual(["docs/contracts/api.md"]);
      expect(context(root, ["src/api/client.ts"]).areas).toEqual(["api"]);
      expect(context(root, ["src/api/nested/client.ts"]).changes[0]?.meta.id).toBe(ID);
      expect(codes(context(root, ["src/api/foo.ts"]))).toContain("SPEC_L1_BLOAT");
      expect(query(root, "CR-13").matches[0]?.id).toBe(REQ);
      expect(
        query(root, "stable behavior").matches.some((match) => match.kind === "requirement"),
      ).toBe(true);
      expect(query(root, "check:verify").matches.some((match) => match.id === REQ)).toBe(true);
      expect(query(root, ID).matches[0]?.kind).toBe("change");
      expect(query(root, "api").matches.length).toBeGreaterThan(1);
      write(root, "docs/contracts/api.md", OLD.replace("Stable behavior", "Updated behavior"));
      expect(query(root, "updated behavior").matches[0]?.id).toBe(REQ);
      expect(existsSync(join(root, "specs/index.json"))).toBe(false);
      expect(matchSpecGlob("src/api/client.ts", "src/**/client.?s")).toBe(true);
      expect(matchSpecGlob("src/client.ts", "src/**/client.ts")).toBe(true);
      expect(matchSpecGlob("src/a/b.ts", "src/*.ts")).toBe(false);
    });
  });

  test("context includes shared architecture without importing sibling areas or their unrelated changes", async () => {
    await withRepo(async (root) => {
      const storage = "specs/domains/storage.md";
      const cloud = "specs/domains/cf-data-plane.md";
      const shared = "specs/architecture/shared-crate-boundaries.md";
      const storageArea = "storage-primitives";
      const cloudArea = "cf-data-plane";
      const config: SpecConfig = {
        version: 1,
        areas: {
          [storageArea]: { paths: ["crates/storage-primitives/**"], specs: [storage, shared] },
          [cloudArea]: { paths: ["crates/cf-data-plane/**"], specs: [cloud, shared] },
        },
      };
      const files = {
        "specs/vasco-spec.ts": configText(config),
        [storage]: "# Storage\n",
        [cloud]: "# Cloud data plane\n",
        [shared]: "# Shared crate boundaries\n",
        ...packageFiles(
          { ...META, areas: [storageArea], targets: [storage] },
          "# Storage change\n",
        ),
        ...packageFiles(
          { ...META, id: "chg-123456", areas: [cloudArea], targets: [cloud] },
          "# Unrelated cloud change\n",
        ),
        ...packageFiles(
          { ...META, id: "chg-234567", areas: [cloudArea], targets: [shared] },
          "# Shared contract change\n",
        ),
      };
      for (const [path, text] of Object.entries(files)) write(root, path, text);
      const matched = context(root, ["crates/storage-primitives/src/lib.rs"]);
      noErrors(matched);
      expect(matched.areas).toEqual([storageArea]);
      expect(matched.livingSpecs.map((spec) => spec.path)).toEqual([shared, storage]);
      expect(matched.changes.map((change) => change.meta.id)).toEqual(["chg-234567", ID]);
      expect(matched.livingSpecs[0]?.areas).toEqual([cloudArea, storageArea]);

      const reverse = context(root, ["crates/cf-data-plane/src/lib.rs"]);
      expect(reverse.areas).toEqual([cloudArea]);
      expect(reverse.livingSpecs.map((spec) => spec.path)).toEqual([shared, cloud]);
      expect(reverse.changes.map((change) => change.meta.id)).toEqual(["chg-123456", "chg-234567"]);
      // Directly querying the shared spec or a change's own directory can
      // legitimately establish areas; it is the transitive expansion we avoid.
      const direct = context(root, [shared]);
      expect(direct.areas).toEqual([cloudArea, storageArea]);
      expect(direct.changes.map((change) => change.meta.id)).toEqual([
        "chg-123456",
        "chg-234567",
        ID,
      ]);
      expect(context(root, ["specs/changes/chg-234567-example/spec.ts"]).areas).toEqual([
        cloudArea,
      ]);

      // Preserve the zero-config path segment fallback without letting a
      // multi-area change transitively introduce unrelated areas.
      const fallbackIndex = indexBundle({
        [TARGET]: OLD,
        "specs/ui/panel.md": "# Panel\n",
        ...packageFiles({ ...META, areas: ["domains", "ui"] }, "# Multi-area change\n"),
        ...packageFiles(
          { ...META, id: "chg-123456", areas: ["ui"], targets: ["specs/ui/panel.md"] },
          "# UI only\n",
        ),
      }).index;
      const fallback = contextForIndex(fallbackIndex, ["src/domains/api.ts"]);
      expect(fallback.areas).toEqual(["domains"]);
      expect(fallback.changes.map((change) => change.meta.id)).toEqual([ID]);
      expect(fallback.livingSpecs.map((spec) => spec.path)).toEqual([TARGET]);
      expect(contextForIndex(fallbackIndex, [TARGET]).areas).toEqual(["domains", "ui"]);
    });
  });

  test("check --fix-anchors repairs only the relocated hint and --strict makes warnings fail", async () => {
    await withRepo(async (root) => {
      const text =
        "\uFEFF# Behavior\r\n\r\n### req-ab12cd: Verify\r\n- Verified-by: `test:old.rs::works`\r\n";
      write(root, TARGET, text);
      write(root, "src/new.rs", "#[test] fn works() {}");
      commit(root, "seed", "Vasco-Editorial: initial");
      const warning = await checkSpecs(root);
      expect(warning.ok).toBe(true);
      expect(codes(warning)).toContain("RELOCATED_TEST_ANCHOR");
      expect((await checkSpecs(root, { strict: true })).ok).toBe(false);
      const allowed = await checkSpecs(root, {
        strict: true,
        allowWarnings: ["RELOCATED_TEST_ANCHOR"],
      });
      expect(allowed.ok).toBe(true);
      expect(allowed.diagnostics).toEqual(warning.diagnostics);
      const fixed = await checkSpecs(root, {
        fixAnchors: true,
        strict: true,
        allowWarnings: ["RELOCATED_TEST_ANCHOR"],
      });
      noErrors(fixed);
      expect(fixed.ok).toBe(true);
      expect(fixed.fixedAnchors.length).toBe(1);
      expect(read(root, TARGET)).toBe(text.replace("old.rs", "src/new.rs"));
    });
  });

  test("symlinked Living Specs and metadata cannot be read or mutated", async () => {
    await withRepo(async (root) => {
      write(root, "outside.md", OLD);
      mkdirSync(join(root, "specs/domains"), { recursive: true });
      symlinkSync(join(root, "outside.md"), join(root, TARGET));
      expect(codes(indexSpecs(root))).toContain("SPEC_FILE_ERROR");
      await expect(newSpec(root, "blocked", { kind: "other" })).rejects.toThrow("SPEC_FILE_ERROR");
      expect(read(root, "outside.md")).toBe(OLD);
    });
  });
});

describe("SDD lifecycle on real Git repositories", () => {
  test("init creates Git-trackable empty directories and starter config without overwriting existing content", async () => {
    await withRepo(async (root) => {
      write(root, "README.md", "# Repository\n");
      const base = commit(root, "Initial repository");
      const dirs = ["architecture", "domains", "ui", "decisions", "changes"].map(
        (dir) => "specs/" + dir,
      );
      const placeholders = dirs.map((dir) => dir + "/.gitkeep");
      const config = "specs/vasco-spec.ts";
      const readme = "specs/README.md";
      const created = initSpecs(root).created;
      expect(created.toSorted()).toEqual([...dirs, ...placeholders, config, readme].toSorted());
      for (const path of placeholders) expect(read(root, path)).toBe("");
      expect(read(root, config)).toBe(
        'import { defineSpecConfig } from "vasco/dsl";\n\n' +
          "export default defineSpecConfig({\n" +
          '  version: 1,\n  visibility: "private",\n  areas: {},\n' +
          "  bloatLimits: {\n    maxLines: 300,\n    maxReqs: 25,\n  },\n});\n",
      );
      const parsed = parseSpecConfig(read(root, config));
      expect(parsed.diagnostics).toEqual([]);
      expect(parsed.config).toEqual({
        version: 1,
        visibility: "private",
        areas: {},
        bloatLimits: { maxLines: 300, maxReqs: 25 },
      });
      for (const note of [
        '"vasco/dsl"',
        "statically",
        "no runtime package",
        "tsc",
        "tsgo",
        "specs/",
      ])
        expect(read(root, readme)).toContain(note);
      expect(read(root, readme)).toContain(AUTO_INDEX_START + "\n" + AUTO_INDEX_END);
      expect(scanDocMarkdown(read(root, readme)).autoIndexSpans.length).toBe(1);
      expect(initSpecs(root).created).toEqual([]);
      expect(indexSpecs(root)).toEqual({
        index: { config: parsed.config, livingSpecs: [], changes: [] },
        diagnostics: [],
      });
      expect(
        evalBundle({
          files: Object.fromEntries(
            [...placeholders, config, readme].map((path) => [path, read(root, path)]),
          ),
        }).diagnostics,
      ).toEqual([]);
      git(root, "add", "specs/");
      expect(git(root, "ls-files", "specs").split("\n")).toEqual(
        [...placeholders, config, readme].toSorted(),
      );
      commit(root, "Scaffold spec directories");
      expect((await checkSpecs(root, { base, strict: true })).ok).toBe(true);

      // Nonempty directories and existing customized scaffold files stay intact.
      rmSync(join(root, "specs/domains/.gitkeep"));
      write(root, TARGET, OLD);
      rmSync(join(root, "specs/ui/.gitkeep"));
      const customConfig = configText({ version: 1, visibility: "public" });
      write(root, config, customConfig);
      write(root, readme, "# Existing map\n");
      expect(initSpecs(root).created).toEqual(["specs/ui/.gitkeep"]);
      expect(existsSync(join(root, "specs/domains/.gitkeep"))).toBe(false);
      expect(read(root, TARGET)).toBe(OLD);
      expect(read(root, config)).toBe(customConfig);
      expect(read(root, readme)).toBe("# Existing map\n");
    });
  });

  test("built-in delta templates guide requirement-level anchors separately from change-level checks", async () => {
    const guidance =
      "- Verified-by: test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>";
    for (const kind of ["feature", "bug", "architecture"] as const) {
      const template = BUILTIN_SPEC_TEMPLATES[kind];
      const added = template.indexOf("### ADDED");
      const modified = template.indexOf("### MODIFIED");
      const removed = template.indexOf("### REMOVED");
      expect(template.slice(added, modified)).toContain(guidance);
      expect(template.slice(modified, removed)).toContain(guidance);
      const verification = template.split("## Verification")[1] ?? "";
      expect(verification).toContain("Requirement-level Verified-by:");
      expect(verification).toContain("### ADDED / ### MODIFIED");
      expect(verification).toContain("end-to-end/change-level");
      const parsed = parseChangeSpec(DIR, template, renderSpecChange({ ...META, kind }));
      expect(parsed.diagnostics).toEqual([]);
      expect(parsed.change?.deltas).toEqual([]);
      expect(parsed.change?.anchors).toEqual([]);
    }
    expect(BUILTIN_SPEC_TEMPLATES.ops).toContain(
      "end-to-end/change-level checks (especially for ops changes)",
    );
    await withRepo(async (root) => {
      seed(root);
      const text =
        "# Change\n\n## Delta\n\n" +
        "### ADDED req-123456: Anchored addition\n- Verified-by: manual:Confirm addition\n\n" +
        `### MODIFIED ${REQ} @ sha256:${BASELINE}: Anchored modification\n- Verified-by: manual:Confirm modification\n\n` +
        "### ADDED req-234567: Unanchored addition\nNew content.\n\n" +
        "## Verification\n- Verified-by: manual:End-to-end receipt\n";
      for (const [path, content] of Object.entries(packageFiles(META, text)))
        write(root, path, content);
      const audited = await auditSpecs(root, { now: CREATED });
      noErrors(audited);
      const unverifiedDeltas = audited.diagnostics.filter(
        (d) => d.code === "AUDIT_UNVERIFIED_REQUIREMENT" && d.file === DIR + "/spec.md",
      );
      expect(unverifiedDeltas.map((d) => d.message)).toEqual([
        "req-234567 has no verification anchor.",
      ]);
    });
  });

  test("zero-config init/new in an unborn repository; templates and custom kinds", async () => {
    await withRepo(async (root) => {
      expect(initSpecs(root).created.length).toBe(12);
      expect(initSpecs(root).created).toEqual([]);
      const map = read(root, SPEC_MAP);
      for (const [kind, template] of Object.entries(BUILTIN_SPEC_TEMPLATES)) {
        const change = await newSpec(root, "draft-" + kind, { kind, now: CREATED, refs: [] });
        expect(SPEC_CHANGE_ID_PATTERN.test(change.meta.id)).toBe(true);
        expect(change.state).toBe("Draft");
        expect(change.meta.refs).toBe(undefined);
        expect(change.metadataText).toContain("\n  version: 1,\n");
        expect(change.metadataText).not.toMatch(/^\s+refs:/m);
        expect(change.deltas).toEqual([]);
        expect(change.text).toBe(template.replace("{{title}}", change.meta.title));
      }
      expect(indexSpecs(root).index.changes.length).toBe(5);
      expect(read(root, SPEC_MAP)).toBe(map);
      noErrors(await checkSpecs(root, { now: CREATED }));
      optionalKind(root);
      const custom = await newSpec(root, "explore", { kind: "experiment", now: CREATED });
      expect(custom.text).toContain(`Experiment ${custom.meta.id} (experiment)`);
      expect(custom.meta.kind).toBe("experiment");
      await expect(newSpec(root, "../invalid", { kind: "other" })).rejects.toThrow(
        "INVALID_CHANGE_SLUG",
      );
      await expect(newSpec(root, "unknown", { kind: "ui" })).rejects.toThrow(
        /Unknown spec kind: "ui".*other, experiment/,
      );
    });
  });

  test("approval pins exact bytes, rejects stale digest, logs amendment intent and needs fresh approval", async () => {
    await withRepo(async (root) => {
      const base = seed(root);
      const draft = await newSpec(root, "approval", { kind: "other", now: CREATED });
      const markdown = "\uFEFF# Review\r\n\r\nApproved snapshot.  \r\n";
      write(root, draft.markdownPath, markdown);
      const before = read(root, draft.metadataPath);
      await expect(
        approveSpec(root, draft.meta.id, { digest: draft.digest, now: CREATED }),
      ).rejects.toThrow("APPROVAL_DIGEST_MISMATCH");
      expect(read(root, draft.metadataPath)).toBe(before);
      const current = active(root, draft.meta.id);
      const approved = await approveSpec(root, draft.meta.id, {
        digest: current.digest,
        now: CREATED,
      });
      expect(approved.state).toBe("Approved");
      expect(approved.meta.approved?.by).toBe("Test Reviewer <reviewer@example.invalid>");
      expect(approved.meta.approved?.at).toBe("2026-12-09T03:00:00.000Z");
      expect(approved.meta.approved?.blob).toBe(
        git(root, "hash-object", "--no-filters", draft.markdownPath),
      );
      const blob = await runReadOnlyGitBytes(
        ["cat-file", "blob", requireValue(approved.meta.approved?.blob)],
        { cwd: root },
      );
      expect(blob.stdout).toEqual(new TextEncoder().encode(markdown));
      const amended = amendSpec(root, draft.meta.id, { reason: "Clarify intent", now: CREATED });
      expect(amended.digest).toBe(approved.digest);
      expect(amended.state).toBe("Amended");
      expect(amended.meta.approved).toEqual(approved.meta.approved);
      expect(amended.meta.amendments?.[0]?.priorDigest).toBe(approved.digest);
      expect((await specStatus(root, { now: CREATED, base })).status[0]?.state).toBe("Amended");
      const fresh = await approveFixture(root, draft.meta.id);
      expect(fresh.state).toBe("Approved");
      expect(fresh.meta.amendments?.length).toBe(1);
      expect(Date.parse(requireValue(fresh.meta.approved?.at))).toBeGreaterThan(
        Date.parse(requireValue(fresh.meta.amendments?.[0]?.at)),
      );
      write(root, draft.metadataPath, renderSpecChange({ ...fresh.meta, areas: ["ui"] }));
      expect((await specStatus(root, { now: CREATED })).status[0]?.state).toBe("Amended");
      const status = await specStatus(root, { now: CREATED, base });
      expect(status.status[0]?.touched).toBe(true);
      expect(status.status[0]?.blobOid).toBe(approved.meta.approved?.blob);
    });
  });

  test("all kinds need committed checkpoints; optional approval, missing target and archived downstream ref", async () => {
    await withRepo(async (root) => {
      seed(root);
      optionalKind(root);
      commit(root, "Register experiment");
      const future = "specs/domains/future.md";
      const draft = await newSpec(root, "experiment", {
        kind: "experiment",
        targets: [future],
        now: CREATED,
      });
      noErrors(await checkSpecs(root, { now: CREATED }));
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "UNCHECKPOINTED_CHANGE",
      );
      git(root, "add", draft.dir);
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "UNCHECKPOINTED_CHANGE",
      );
      const checkpoint = commit(root, "Checkpoint experiment");
      await expect(closeSpec(root, draft.meta.id, { now: CREATED, apply: true })).rejects.toThrow(
        "MISSING_SPEC_TARGET",
      );
      write(root, future, "# Future living spec\n");
      // Even canonically equivalent but uncommitted Markdown must be checkpointed.
      write(root, draft.markdownPath, draft.text + "\n");
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "UNCHECKPOINTED_CHANGE",
      );
      write(root, draft.markdownPath, draft.text);
      write(root, draft.dir + "/evidence/not-committed.txt", "local\n");
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "UNCHECKPOINTED_CHANGE",
      );
      rmSync(join(root, draft.dir, "evidence"), { recursive: true, force: true });
      const closed = await closeSpec(root, draft.meta.id, { now: CREATED });
      expect(closed.checkpointCommit).toBe(checkpoint);
      expect(existsSync(join(root, draft.dir))).toBe(false);
      const closing = commit(root, "Close experiment", closed.trailer);
      const archive = await specHistory(root, draft.meta.id);
      expect(archive.checkpointCommit).toBe(checkpoint);
      expect(archive.closingCommit).toBe(closing);
      expect(archive.change.text).toBe(draft.text);
      expect(archive.change.meta.approved).toBe(undefined);
      expect(existsSync(join(root, "specs/archive"))).toBe(false);
      noErrors(await checkDiff(root, `${checkpoint}..HEAD`));
      await newSpec(root, "downstream", { kind: "other", refs: [draft.meta.id], now: CREATED });
      noErrors(await checkSpecs(root, { now: CREATED }));
    });
  });

  test("delta-init stamps HEAD, --apply integrates added/modified/removed requirements, and close archives the exact checkpoint", async () => {
    await withRepo(async (root) => {
      const removedId = "req-123456";
      write(
        root,
        TARGET,
        OLD + `\n### ${removedId}: Obsolete\nRemove me.\n\n## Appendix\nUnrelated prose.\n`,
      );
      const base = commit(root, "Initial requirements", "Vasco-Editorial: adoption");
      const draft = await newSpec(root, "delta", { kind: "feature", now: CREATED });
      const modified = await deltaInit(root, draft.meta.id, [REQ], { now: CREATED });
      expect(modified.meta.targets).toEqual([TARGET]);
      expect(modified.deltas[0]?.baseline).toBe(BASELINE);
      expect(modified.deltas[0]?.legacyAlias).toBe("CR-13");
      const remove = await deltaInit(root, draft.meta.id, [removedId], {
        operation: "REMOVED",
        now: CREATED,
      });
      expect(remove.deltas[1]?.operation).toBe("REMOVED");
      await expect(deltaInit(root, draft.meta.id, [REQ], { now: CREATED })).rejects.toThrow(
        "DELTA_EXISTS",
      );
      const markdown =
        remove.text.replace("Old contract.", "New contract.") +
        "\n### ADDED req-234567: Added invariant\nNew requirement.\n";
      write(root, draft.markdownPath, markdown);
      const preApproval = commit(root, "Draft checkpoint");
      await expect(closeSpec(root, draft.meta.id, { apply: true, now: CREATED })).rejects.toThrow(
        "APPROVAL_REQUIRED",
      );
      const approved = await approveFixture(root, draft.meta.id);
      await expect(closeSpec(root, draft.meta.id, { apply: true, now: CREATED })).rejects.toThrow(
        "UNCHECKPOINTED_CHANGE",
      );
      const checkpoint = commit(root, "Approved checkpoint");
      noErrors(await checkSpecs(root, { now: CREATED }));
      // Applying is opt-in, and failed validation leaves the files untouched.
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "DELTA_NOT_INTEGRATED",
      );
      expect(read(root, TARGET)).toContain("Old contract.");
      expect(existsSync(join(root, draft.dir))).toBe(true);
      const closed = await closeSpec(root, draft.meta.id, { apply: true, now: CREATED });
      expect(closed.appliedPaths).toEqual([TARGET]);
      expect(closed.checkpointCommit).toBe(checkpoint);
      const living = parseLivingSpec(TARGET, read(root, TARGET)).spec;
      expect(living.requirements.map((req) => req.id)).toEqual([REQ, "req-234567"]);
      expect(living.requirements[0]?.legacyAlias).toBe("CR-13");
      expect(living.requirements[0]?.body).toBe("New contract.\n");
      expect(read(root, TARGET)).toContain("Unrelated prose.");
      expect(read(root, TARGET)).not.toContain("Remove me.");
      expect(git(root, "diff", "--cached", "--name-only")).toContain(draft.markdownPath);
      const closing = commit(root, "Integrate delta", closed.trailer);
      const archive = await specHistory(root, draft.meta.id);
      expect(archive.change.digest).toBe(approved.digest);
      expect(archive.change.metadataText).toBe(approved.metadataText);
      expect(archive.change.text).toBe(markdown);
      expect(archive.closingCommit).toBe(closing);
      expect(archive.checkpointCommit).toBe(checkpoint);
      const barrier = await checkDiff(root, `${base}..HEAD`);
      noErrors(barrier);
      expect(barrier.checkedCommits.includes(preApproval)).toBe(true);
      expect(barrier.checkedCommits.includes(checkpoint)).toBe(true);
      expect(barrier.checkedCommits.includes(closing)).toBe(true);
      expect(barrier.ok).toBe(true);
      noErrors(await checkSpecs(root, { now: CREATED }));
    });
  });

  test("manual integration with unchanged HEAD baseline passes check and close; baseline drift fails closed", async () => {
    await withRepo(async (root) => {
      const base = seed(root);
      git(root, "checkout", "-b", "session-b");
      const draft = await newSpec(root, "concurrent", {
        kind: "bug",
        targets: [TARGET],
        now: CREATED,
      });
      const initialized = await deltaInit(root, draft.meta.id, [REQ], { now: CREATED });
      write(root, draft.markdownPath, initialized.text.replace("Old contract.", "New contract."));
      await approveFixture(root, draft.meta.id);
      const checkpoint = commit(root, "Session B checkpoint");
      write(root, TARGET, INTEGRATED);
      noErrors(await checkSpecs(root, { now: CREATED }));
      const manual = await closeSpec(root, draft.meta.id, { now: CREATED });
      expect(manual.appliedPaths).toEqual([SPEC_MAP]);
      expect(read(root, SPEC_MAP)).toContain("[Behavior](domains/behavior.md)");
      expect(read(root, TARGET)).toBe(INTEGRATED);
      const closing = commit(root, "Manual integration", manual.trailer);
      expect((await specHistory(root, draft.meta.id)).closingCommit).toBe(closing);
      // Recreate the concurrent scenario from B's retained checkpoint, then merge A's main update.
      git(root, "checkout", "-b", "session-b-drift", checkpoint);
      git(root, "checkout", "main");
      write(root, TARGET, OLD.replace("Old contract.", "Session A changed the invariant."));
      commit(root, "Session A sync", `Vasco-Sync: ${REQ}`);
      git(root, "checkout", "session-b-drift");
      git(root, "merge", "--no-edit", "main");
      const drift = await checkSpecs(root, { now: CREATED });
      expect(drift.ok).toBe(false);
      expect(codes(drift)).toContain("BASELINE_MISMATCH");
      const before = read(root, TARGET);
      await expect(closeSpec(root, draft.meta.id, { apply: true, now: CREATED })).rejects.toThrow(
        "BASELINE_MISMATCH",
      );
      expect(read(root, TARGET)).toBe(before);
      expect(existsSync(join(root, draft.dir))).toBe(true);
      expect((await checkDiff(root, `${base}..HEAD`)).ok).toBe(true);
    });
  });

  test("required kinds cannot close no-op deltas or stale approvals; parent config cannot be bypassed", async () => {
    await withRepo(async (root) => {
      seed(root);
      const draft = await newSpec(root, "no-delta", {
        kind: "feature",
        targets: [TARGET],
        now: CREATED,
      });
      await approveFixture(root, draft.meta.id);
      commit(root, "Approved draft");
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "LIVING_SPEC_DELTA_REQUIRED",
      );
      amendSpec(root, draft.meta.id, { reason: "Revisit", now: CREATED });
      commit(root, "Amend");
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "APPROVAL_REQUIRED",
      );
      const other = await newSpec(root, "policy", { kind: "other", now: CREATED });
      commit(root, "Unapproved checkpoint");
      write(root, "templates/other.md", "# Other\n");
      write(
        root,
        "specs/vasco-spec.ts",
        configText({
          version: 1,
          kinds: { other: { template: "templates/other.md", requireApproval: false } },
        }),
      );
      await expect(closeSpec(root, other.meta.id, { now: CREATED })).rejects.toThrow(
        "APPROVAL_REQUIRED",
      );
    });
  });

  test("audit reports manual verification, unverified requirements, stale changes, and L2 thresholds", async () => {
    await withRepo(async (root) => {
      seed(root);
      write(root, "specs/vasco-spec.ts", configText({ version: 1, bloatLimits: { maxLines: 2 } }));
      write(
        root,
        TARGET,
        OLD + "\n### req-123456: Manual\n- Verified-by: `manual:Check receipt`\n",
      );
      await newSpec(root, "stale", { kind: "other", now: CREATED });
      const result = await auditSpecs(root, { now: "2027-02-01T00:00:00Z" });
      for (const code of [
        "STALE_CHANGE",
        "SPEC_L1_BLOAT",
        "SPEC_L2_BLOAT",
        "AUDIT_UNVERIFIED_REQUIREMENT",
        "AUDIT_MANUAL_ANCHOR",
      ]) {
        expect(codes(result)).toContain(code);
      }
    });
  });
});

describe("structured trailer write barrier and immutable history", () => {
  test("checks each non-merge commit, parses trailers only, and protects configured transitional paths", async () => {
    await withRepo(async (root) => {
      const doc = "docs/contracts/runtime.md";
      write(
        root,
        "specs/vasco-spec.ts",
        configText({
          version: 1,
          areas: { runtime: { paths: ["src/**"], specs: ["docs/contracts/"] } },
        }),
      );
      write(root, doc, "# Runtime\nInitial.\n");
      const base = commit(root, "Adopt configured specs", "Vasco-Editorial: initial map");
      write(root, doc, "# Runtime\nChanged.\n");
      const bad = commit(root, "Mention Vasco-Editorial: not a structured trailer");
      write(root, doc, "# Runtime\nChanged again.\n");
      const good = commit(root, "Small sync", "Vasco-Sync: req-ab12cd, req-123456");
      const result = await checkDiff(root, `${base}..HEAD`);
      expect(result.ok).toBe(false);
      expect(result.checkedCommits.includes(bad)).toBe(true);
      expect(result.checkedCommits.includes(good)).toBe(true);
      expect(result.diagnostics.filter((d) => d.code === "SPEC_WRITE_BARRIER").length).toBe(1);
      expect((await checkDiff(root, `${bad}..HEAD`)).ok).toBe(true);
      // Removing the path registration in the same commit cannot bypass protection.
      rmSync(join(root, "specs/vasco-spec.ts"));
      write(root, doc, "# Runtime\nAnother update.\n");
      commit(root, "Remove config and change protected doc");
      expect(codes(await checkDiff(root, `${good}..HEAD`))).toContain("SPEC_WRITE_BARRIER");
    });
  });

  test("rejects squashed/missing archives, invalid approvals, undeleted packages and non-trailer prose", async () => {
    await withRepo(async (root) => {
      const base = seed(root);
      write(root, TARGET, INTEGRATED);
      const missing = commit(root, "Squashed close", "Vasco-Closed: chg-ab12cd");
      expect(codes(await checkDiff(root, `${base}..HEAD`))).toContain("CLOSURE_ARCHIVE_MISSING");
      expect(codes(await verifyClosedArchive(root, missing, ID))).toContain(
        "CLOSURE_ARCHIVE_MISSING",
      );
      const draft = await newSpec(root, "invalid-archive", { kind: "other", now: CREATED });
      const approved = await approveFixture(root, draft.meta.id);
      write(root, draft.markdownPath, approved.text + "\nUnapproved edit.\n");
      const checkpoint = commit(root, "Stale checkpoint");
      write(root, "unrelated.txt", "note\n");
      const undeleted = commit(
        root,
        "Incorrect close without deletion",
        `Vasco-Closed: ${draft.meta.id}`,
      );
      const invalid = await verifyClosedArchive(root, undeleted, draft.meta.id);
      expect(codes(invalid)).toContain("CLOSURE_APPROVAL_INVALID");
      expect(codes(invalid)).toContain("CLOSURE_NOT_DELETED");
      expect(codes(await checkDiff(root, `${checkpoint}..HEAD`))).toContain(
        "CLOSURE_APPROVAL_INVALID",
      );
      git(root, "rm", "-r", draft.dir);
      commit(root, "Delete stale checkpoint", `Vasco-Closed: ${draft.meta.id}`);
      expect(codes(await checkDiff(root, `${undeleted}..HEAD`))).toContain(
        "CLOSURE_APPROVAL_INVALID",
      );
      write(root, "unrelated.txt", "another note\n");
      const malformed = commit(root, "Invalid closure trailer", "Vasco-Closed: not-an-id");
      expect(codes(await checkDiff(root, `${undeleted}..${malformed}`))).toContain(
        "INVALID_SPEC_TRAILER",
      );
    });
  });

  test("clean merges need no synthetic trailer, nontrivial combined conflict resolution does", async () => {
    await withRepo(async (root) => {
      const base = seed(root);
      git(root, "checkout", "-b", "side");
      write(root, "specs/ui/side.md", "# Side\n");
      commit(root, "Side addition", "Vasco-Editorial: side docs");
      git(root, "checkout", "main");
      write(root, "specs/architecture/main.md", "# Main\n");
      commit(root, "Main addition", "Vasco-Editorial: main docs");
      git(root, "merge", "--no-ff", "side", "-m", "Clean merge");
      noErrors(await checkDiff(root, `${base}..HEAD`));
      const merged = git(root, "rev-parse", "HEAD");
      git(root, "checkout", "-b", "conflict-side");
      write(root, TARGET, OLD.replace("Old contract.", "Side contract."));
      commit(root, "Side change", `Vasco-Sync: ${REQ}`);
      git(root, "checkout", "main");
      write(root, TARGET, OLD.replace("Old contract.", "Main contract."));
      commit(root, "Main change", `Vasco-Sync: ${REQ}`);
      const merge = gitRun(root, ["merge", "--no-ff", "conflict-side", "-m", "Conflict merge"]);
      expect(merge.exitCode !== 0).toBe(true);
      write(root, TARGET, OLD.replace("Old contract.", "Resolved contract."));
      const resolved = commit(root, "Conflict resolution");
      const result = await checkDiff(root, `${merged}..HEAD`);
      expect(result.ok).toBe(false);
      expect(
        result.diagnostics.some(
          (d) => d.code === "SPEC_WRITE_BARRIER" && d.file === `commit:${resolved}`,
        ),
      ).toBe(true);
      git(
        root,
        "commit",
        "--amend",
        "--no-gpg-sign",
        "-m",
        "Conflict resolution",
        "-m",
        `Vasco-Sync: ${REQ}`,
      );
      noErrors(await checkDiff(root, `${merged}..HEAD`));
    });
  });

  test("same-file clean merge with independent hunks is not a nontrivial combined resolution", async () => {
    await withRepo(async (root) => {
      const text = "# Shared\nTop\n" + "Context line\n".repeat(20) + "Bottom\n";
      write(root, TARGET, text);
      const base = commit(root, "initial", "Vasco-Editorial: adoption");
      git(root, "checkout", "-b", "side");
      write(root, TARGET, text.replace("Top", "Side top"));
      commit(root, "Side", "Vasco-Editorial: clarify top");
      git(root, "checkout", "main");
      write(root, TARGET, text.replace("Bottom", "Main bottom"));
      commit(root, "Main", "Vasco-Editorial: clarify bottom");
      git(root, "merge", "--no-ff", "side", "-m", "Clean same-file merge");
      noErrors(await checkDiff(root, `${base}..HEAD`));
    });
  });
});

const RELATED_TARGET = "specs/domains/related.md";
const RELATED_REQ = "req-234567";
const UI_TARGET = "specs/ui/display.md";
const UI_REQ = "req-345678";

function seedRequiredAreas(root: string): string {
  write(
    root,
    "specs/vasco-spec.ts",
    configText({
      version: 1,
      areas: {
        domains: { paths: ["src/domains/**"], specs: ["specs/domains/"], requireSpec: true },
        ui: { paths: ["src/ui/**"], specs: [UI_TARGET], requireSpec: true },
        infra: {
          paths: ["src/infra/**"],
          specs: ["specs/architecture/"],
          requireSpec: true,
        },
      },
    }),
  );
  write(root, TARGET, OLD);
  write(root, RELATED_TARGET, `# Related\n\n### ${RELATED_REQ}: Related behavior\nContract.\n`);
  write(root, UI_TARGET, `# Display\n\n### ${UI_REQ}: Display behavior\nContract.\n`);
  write(root, "specs/architecture/runtime.md", "# Runtime\n");
  return commit(root, "Seed required areas", "Vasco-Editorial: initial contracts");
}

function touchAreaSources(root: string, area: string, value = "changed"): void {
  for (const name of ["a", "b"]) write(root, `src/${area}/${name}.ts`, `// ${value}\n`);
}

function uncoveredAreas(result: { readonly diagnostics: readonly Diagnostic[] }): string[] {
  const findings = result.diagnostics.filter((d) => d.code === "SPEC_AREA_REQUIRES_CHANGE");
  expect(findings.every((d) => d.severity === "warning")).toBe(true);
  return findings.map((d) => d.field ?? "");
}

describe("required area coverage in live Git ranges", () => {
  test("verified closure archives cover declared areas and target prefixes after package deletion", async () => {
    await withRepo(async (root) => {
      const base = seedRequiredAreas(root);
      // The area name and target prefix match two different areas.
      for (const [path, text] of Object.entries(packageFiles({ ...META, areas: ["ui"] }, MODIFIED)))
        write(root, path, text);
      const approved = await approveFixture(root, ID);
      const checkpoint = commit(root, "Approved checkpoint");
      touchAreaSources(root, "domains");
      touchAreaSources(root, "ui");
      expect((await checkSpecs(root, { base, strict: true, now: CREATED })).diagnostics).toEqual(
        [],
      );

      const closed = await closeSpec(root, ID, { apply: true, now: CREATED });
      expect(closed.checkpointCommit).toBe(checkpoint);
      const closing = commit(root, "Close approved change", closed.trailer);
      const archive = await verifyClosedArchive(root, closing, ID);
      noErrors(archive);
      expect(archive.archive?.change.digest).toBe(approved.digest);
      expect(read(root, TARGET)).toBe(INTEGRATED);
      const checked = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(checked.index.changes).toEqual([]);
      expect(checked.ok).toBe(true);
      expect(checked.diagnostics).toEqual([]);
      expect(checked.rangeDiff?.ok).toBe(true);

      // A historical closure is not coverage when omitted from the range.
      touchAreaSources(root, "domains", "later");
      expect(uncoveredAreas(await checkSpecs(root, { strict: true, now: CREATED }))).toEqual([
        "areas.domains.requireSpec",
      ]);
      commit(root, "Later source changes");
      const outside = await checkSpecs(root, { base: closing, strict: true, now: CREATED });
      expect(outside.ok).toBe(false);
      expect(uncoveredAreas(outside)).toEqual(["areas.domains.requireSpec"]);
      const warning = outside.diagnostics.find((d) => d.code === "SPEC_AREA_REQUIRES_CHANGE");
      for (const path of ["domains", "src/domains/a.ts", "src/domains/b.ts"])
        expect(warning?.message).toContain(path);
      for (const hint of ["Living Spec", "change package", "spec diff --base", "spec check --base"])
        expect(warning?.fix).toContain(hint);
      expect(outside.rangeDiff?.ok).toBe(true);

      touchAreaSources(root, "infra");
      commit(root, "Uncovered infrastructure changes");
      const isolated = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(isolated.ok).toBe(false);
      expect(uncoveredAreas(isolated)).toEqual(["areas.infra.requireSpec"]);
      expect(isolated.rangeDiff?.ok).toBe(true);
    });
  });

  test("missing and invalid closure archives cannot cover required areas", async () => {
    await withRepo(async (root) => {
      seedRequiredAreas(root);
      const draft = await newSpec(root, "stale-archive", {
        kind: "other",
        areas: ["domains"],
        targets: [TARGET],
        now: CREATED,
      });
      const approved = await approveFixture(root, draft.meta.id);
      write(root, draft.markdownPath, approved.text + "\nUnapproved content.\n");
      const checkpoint = commit(root, "Amended checkpoint");
      git(root, "rm", "-r", draft.dir);
      // Living Spec itself has no net normative change relative to checkpoint.
      touchAreaSources(root, "domains", "later");
      const closing = commit(root, "Delete invalid archive", `Vasco-Closed: ${draft.meta.id}`);
      // A returned archive alone is insufficient: its approval is invalid.
      const archive = await verifyClosedArchive(root, closing, draft.meta.id);
      expect(archive.archive).not.toBe(undefined);
      expect(codes(archive)).toContain("CLOSURE_APPROVAL_INVALID");
      // Explicit legacy checkDiff rejects the invalid archive and write barrier.
      const barrier = await checkDiff(root, `${checkpoint}..HEAD`);
      expect(barrier.ok).toBe(false);
      expect(codes(barrier)).toContain("CLOSURE_APPROVAL_INVALID");
      // Range-native checkSpecs does not grant area coverage from the invalid archive.
      const invalid = await checkSpecs(root, { base: checkpoint, strict: true, now: CREATED });
      expect(invalid.index.changes).toEqual([]);
      expect(invalid.ok).toBe(false);
      expect(uncoveredAreas(invalid)).toEqual(["areas.domains.requireSpec"]);
      expect(invalid.rangeDiff?.changedSpecPaths).toEqual([]);
    });
  });

  test("direct Living Spec edits and Squash & Merge branches cover required areas without trailers", async () => {
    await withRepo(async (root) => {
      const base = seedRequiredAreas(root);
      git(root, "checkout", "-b", "feat/branch-native");
      write(root, TARGET, INTEGRATED);
      touchAreaSources(root, "domains");
      commit(root, "Update domains code and Living Spec directly (no trailer)");

      // Range-native check passes with zero trailers and zero chg-* directories.
      const branchCheck = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(branchCheck.ok).toBe(true);
      expect(branchCheck.diagnostics).toEqual([]);
      expect(branchCheck.rangeDiff?.changedSpecPaths).toEqual([TARGET]);

      // Uncovered sibling area still warns.
      touchAreaSources(root, "ui");
      commit(root, "Uncovered UI edits");
      const uncoveredUi = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(uncoveredUi.ok).toBe(false);
      expect(uncoveredAreas(uncoveredUi)).toEqual(["areas.ui.requireSpec"]);

      // Update UI Living Spec directly and simulate Squash & Merge onto main.
      write(root, UI_TARGET, read(root, UI_TARGET).replace("Contract.", "Updated UI contract."));
      commit(root, "Update display contract");
      git(root, "checkout", "main");
      git(root, "merge", "--squash", "feat/branch-native");
      commit(root, "Squash merge feat/branch-native (#42)");

      const squashed = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(squashed.ok).toBe(true);
      expect(squashed.diagnostics).toEqual([]);
      expect(squashed.rangeDiff?.changedSpecPaths).toEqual([TARGET, UI_TARGET]);
    });
  });

  test("untouched stale active changes and cosmetic-only spec edits never satisfy required area coverage", async () => {
    await withRepo(async (root) => {
      seedRequiredAreas(root);
      // Pre-existing active change already sitting on main before the branch starts.
      await newSpec(root, "dusty-proposal", {
        kind: "feature",
        areas: ["domains"],
        targets: [TARGET],
        now: CREATED,
      });
      const base = commit(root, "Pre-existing dusty proposal on main");

      // Branch edits 2+ source files in domains without touching the dusty proposal or Living Spec.
      touchAreaSources(root, "domains", "unrelated-pr");
      commit(root, "Unrelated domains change");
      const uncovered = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(uncovered.ok).toBe(false);
      expect(uncoveredAreas(uncovered)).toEqual(["areas.domains.requireSpec"]);

      // Cosmetic / non-normative edit to the Living Spec (prose outside requirements / anchor-only)
      // still does not count as a normative spec change.
      write(root, TARGET, OLD + "\n- Verified-by: `manual:cosmetic note`\n");
      commit(root, "Anchor-only edit without normative change");
      const anchorOnly = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(anchorOnly.ok).toBe(false);
      expect(uncoveredAreas(anchorOnly)).toEqual(["areas.domains.requireSpec"]);

      // An actual normative edit to the Living Spec clears the warning.
      write(root, TARGET, INTEGRATED);
      commit(root, "Real normative update");
      const covered = await checkSpecs(root, { base, strict: true, now: CREATED });
      expect(covered.ok).toBe(true);
      expect(uncoveredAreas(covered)).toEqual([]);
    });
  });
});

describe("spec drop, error isolation, and range-native spec diff", () => {
  test("dropSpec exits any active package state without approval, reports inbound refs, and marks refs dropped", async () => {
    await withRepo(async (root) => {
      seed(root);
      // 1. Drop an untracked Draft package cleanly.
      const draft = await newSpec(root, "untracked-draft", {
        kind: "feature",
        areas: ["domains"],
        targets: [TARGET],
        now: CREATED,
      });
      const droppedDraft = await dropSpec(root, draft.meta.id, { reason: "Superseded early" });
      expect(droppedDraft.id).toBe(draft.meta.id);
      expect(droppedDraft.trailer).toBe(`Vasco-Dropped: ${draft.meta.id}`);
      expect(droppedDraft.reason).toBe("Superseded early");
      expect(droppedDraft.removedPaths).toEqual([draft.markdownPath, draft.metadataPath]);
      expect(existsSync(join(root, draft.dir))).toBe(false);

      // 2. Drop a committed, malformed/broken package referenced by another active change.
      const broken = await newSpec(root, "broken-zombie", {
        kind: "feature",
        areas: ["domains"],
        targets: [TARGET],
        now: CREATED,
      });
      const referrer = await newSpec(root, "umbrella-ref", {
        kind: "feature",
        areas: ["domains"],
        targets: [TARGET],
        refs: [broken.meta.id],
        now: CREATED,
      });
      // Corrupt broken's spec.ts so indexSpecs would fail on it.
      write(root, broken.metadataPath, "export default INVALID_SYNTAX(;\n");
      write(root, `${broken.dir}/notes.txt`, "untracked leftover\n");
      commit(root, "Commit broken zombie and referrer");

      const droppedBroken = await dropSpec(root, broken.meta.id);
      expect(droppedBroken.inboundRefs).toEqual([referrer.meta.id]);
      expect(existsSync(join(root, broken.dir))).toBe(false);
      commit(root, "Drop broken zombie", droppedBroken.trailer);

      // Dropping never counts as delivered: referrer now gets DROPPED_SPEC_REF, not green.
      const checked = await checkSpecs(root, { now: CREATED });
      expect(checked.ok).toBe(false);
      expect(codes(checked)).toContain("DROPPED_SPEC_REF");
      expect(codes(checked)).not.toContain("MISSING_SPEC_REF");
    });
  });

  test("cross-repo dropped child refs are observed as dropped and rejected instead of treated as closed", async () => {
    await withRepo(async (root) => {
      const workspaceDir = join(root, "ws");
      const peerDir = join(workspaceDir, "core");
      mkdirSync(peerDir, { recursive: true });
      git(workspaceDir, "init", "-b", "main");
      git(workspaceDir, "config", "user.name", "Fixture Reviewer");
      git(workspaceDir, "config", "user.email", "fixture@example.invalid");
      git(workspaceDir, "config", "core.hooksPath", "/dev/null");
      git(workspaceDir, "config", "commit.gpgSign", "false");
      write(
        workspaceDir,
        "vasco.config.ts",
        `import { defineWorkspace } from "vasco/dsl";\nexport default defineWorkspace({\n  version: 1,\n  name: "ws",\n  runtimes: ["codex"],\n  projects: { core: { source: "clone", description: "Core", repo: "https://example.invalid/core.git", defaultBranch: "main" } },\n});\n`,
      );
      write(
        workspaceDir,
        ".gitignore",
        "# vasco:managed-clones:start\n/core/\n# vasco:managed-clones:end\n",
      );
      seed(workspaceDir);

      git(peerDir, "init", "-b", "main");
      git(peerDir, "config", "user.name", "Fixture Reviewer");
      git(peerDir, "config", "user.email", "fixture@example.invalid");
      git(peerDir, "config", "core.hooksPath", "/dev/null");
      git(peerDir, "config", "commit.gpgSign", "false");
      seed(peerDir);
      const child = await newSpec(peerDir, "abandoned-child", {
        kind: "feature",
        targets: [TARGET],
        now: CREATED,
      });
      commit(peerDir, "Add child change");
      const dropped = await dropSpec(peerDir, child.meta.id);
      const dropCommit = commit(peerDir, "Drop child change", dropped.trailer);

      const umbrella = await newSpec(workspaceDir, "umbrella-check", {
        kind: "other",
        targets: [TARGET],
        refs: [`core:${child.meta.id}`],
        now: CREATED,
      });
      await approveFixture(workspaceDir, umbrella.meta.id);
      commit(workspaceDir, "Approve umbrella referencing dropped child");

      const status = await specStatus(workspaceDir, { now: CREATED });
      expect(status.status[0]?.refStates).toEqual([
        { ref: `core:${child.meta.id}`, state: "dropped", droppingCommit: dropCommit },
      ]);
      expect(codes(status)).toContain("DROPPED_SPEC_REF");
      // Even --allow-open-refs must not bypass a dropped child ref.
      await expect(
        closeSpec(workspaceDir, umbrella.meta.id, { allowOpenRefs: true, now: CREATED }),
      ).rejects.toThrow("DROPPED_SPEC_REF");
    });
  });

  test("single-package error isolation prevents an unrelated broken proposal from blocking approve, amend, delta-init, or close", async () => {
    await withRepo(async (root) => {
      seed(root);
      // Create valid package A modifying REQ.
      for (const [path, text] of Object.entries(packageFiles(META, MODIFIED)))
        write(root, path, text);
      // Create unrelated package B with a syntax error and another package C with baseline mismatch.
      const broken = await newSpec(root, "broken-sibling", {
        kind: "feature",
        targets: [TARGET],
        now: CREATED,
      });
      write(root, broken.metadataPath, "export default BROKEN(;\n");
      const drifted = await newSpec(root, "drifted-sibling", {
        kind: "feature",
        targets: [TARGET],
        now: CREATED,
      });
      write(
        root,
        drifted.markdownPath,
        `# Drifted\n\n### MODIFIED req-zzz999 @ sha256:000000000000: Missing baseline\nBody.\n`,
      );

      // approve, amend, re-approve, previewClose, and close all succeed on valid package A!
      const firstApproved = await approveFixture(root, ID);
      expect(firstApproved.state).toBe("Approved");
      const amended = amendSpec(root, ID, { reason: "Confirm isolation", now: CREATED });
      expect(amended.state).toBe("Amended");
      const reapproved = await approveFixture(root, ID);
      expect(reapproved.state).toBe("Approved");
      commit(root, "Commit valid A alongside broken siblings");

      const preview = await previewClose(root, ID, { now: CREATED });
      expect(preview.ok).toBe(true);
      const closed = await closeSpec(root, ID, { apply: true, now: CREATED });
      expect(closed.id).toBe(ID);
    });
  });

  test("specDiff computes requirement deltas, anchor-invariant contractDigest, and bidirectional co-mutation review flags", async () => {
    await withRepo(async (root) => {
      const specA = "specs/domains/a.md";
      const specB = "specs/domains/b.md";
      const testA = "tests/a.test.ts";
      const testB = "tests/b.test.ts";
      write(root, testA, `test("req a works", () => {});\n`);
      write(root, testB, `test("req b works", () => {});\n`);
      write(
        root,
        specA,
        [
          "# Domain A",
          "",
          "### req-aa11bb: Alpha behavior",
          "Alpha rule.",
          "",
          `- Verified-by: \`test:${testA}::req a works\``,
          "",
          "### req-cc22dd: Gamma behavior",
          "Gamma rule.",
          "",
          `- Verified-by: \`test:${testB}::req b works\``,
          "",
          "### req-ee33ff: Epsilon behavior",
          "Epsilon rule.",
          "",
        ].join("\n"),
      );
      write(root, specB, "# Domain B\n");
      const base = commit(root, "Initial contracts");

      // 1. Anchor-only edit + verbatim file move must NOT change contractDigest.
      const emptyDiff = await specDiff(root, { base });
      expect(emptyDiff.ok).toBe(true);
      expect(emptyDiff.changes).toEqual([]);
      expect(emptyDiff.reviewFlags).toEqual([]);

      write(
        root,
        specA,
        [
          "# Domain A",
          "",
          "### req-aa11bb: Alpha behavior",
          "Alpha rule.",
          "",
          `- Verified-by: \`test:${testA}::req a works\``,
          `- Verified-by: \`check:test\``,
          "",
          "### req-cc22dd: Gamma behavior",
          "Gamma rule.",
          "",
          `- Verified-by: \`test:${testB}::req b works\``,
          "",
        ].join("\n"),
      );
      write(
        root,
        specB,
        ["# Domain B", "", "### req-ee33ff: Epsilon behavior", "Epsilon rule.", ""].join("\n"),
      );
      const anchorAndMove = await specDiff(root, { base });
      expect(anchorAndMove.contractDigest).toBe(emptyDiff.contractDigest);
      expect(anchorAndMove.summary).toEqual({
        added: 0,
        modified: 0,
        removed: 0,
        anchorOnly: 1,
        moved: 1,
        reviewFlags: 0,
      });
      const movedEntry = anchorAndMove.changes.find((c) => c.reqId === "req-ee33ff");
      expect(movedEntry?.moved).toBe(true);
      expect(movedEntry?.previousPath).toBe(specA);
      expect(movedEntry?.normativeChanged).toBe(false);

      // 2. Normative change without touching anchored test + anchored test edited without changing its requirement + downgrade + removal.
      write(
        root,
        specA,
        [
          "# Domain A",
          "",
          "### req-aa11bb: Alpha behavior",
          "Alpha rule updated normatively.",
          "",
          `- Verified-by: \`test:${testA}::req a works\``,
          "",
          "### req-cc22dd: Gamma behavior",
          "Gamma rule.",
          "",
          `- Verified-by: \`test:${testB}::req b works\``,
          "",
          "### req-gg44hh: Added behavior",
          "Brand new contract.",
          "",
          `- Verified-by: \`manual:verified locally\``,
          "",
        ].join("\n"),
      );
      // Remove req-ee33ff from specB and downgrade req-cc22dd? Keep req-cc22dd anchored to testB and edit testB without changing req-cc22dd!
      write(root, specB, "# Domain B\n");
      write(root, testB, `test("req b works", () => { /* weakened assertion */ });\n`);

      const flagged = await specDiff(root, { base });
      expect(flagged.contractDigest).not.toBe(emptyDiff.contractDigest);
      expect(flagged.summary.added).toBe(1);
      expect(flagged.summary.modified).toBe(1);
      expect(flagged.summary.removed).toBe(1);
      expect(flagged.reviewFlags.map((f) => f.code)).toEqual([
        "ANCHORED_TEST_CHANGED_WITHOUT_CONTRACT_CHANGE",
        "CONTRACT_CHANGED_WITHOUT_TEST_CHANGE",
        "CONTRACT_REMOVED",
      ]);

      // 3. Downgrading executable test anchor to manual raises ANCHOR_DOWNGRADED_TO_MANUAL.
      write(
        root,
        specA,
        read(root, specA).replace(
          `- Verified-by: \`test:${testA}::req a works\``,
          `- Verified-by: \`manual:downgraded\``,
        ),
      );
      const downgraded = await specDiff(root, { base });
      expect(downgraded.reviewFlags.map((f) => f.code)).toContain("ANCHOR_DOWNGRADED_TO_MANUAL");
    });
  });

  test("pure diffSpecs is deterministic without Git", () => {
    const baseSpec = parseLivingSpec(
      TARGET,
      `# Core\n\n### ${REQ}: Rule\nBefore.\n- Verified-by: \`test:tests/core.test.ts::works\`\n`,
      { version: 1 },
    ).spec;
    const currSpec = parseLivingSpec(
      TARGET,
      `# Core\n\n### ${REQ}: Rule\nAfter.\n- Verified-by: \`test:tests/core.test.ts::works\`\n`,
      { version: 1 },
    ).spec;
    const result = diffSpecs({
      base: "0".repeat(40),
      mergeBase: "0".repeat(40),
      head: "1".repeat(40),
      baseSpecs: [baseSpec],
      currentSpecs: [currSpec],
      touchedFiles: [TARGET],
    });
    expect(result.ok).toBe(true);
    expect(result.changedSpecPaths).toEqual([TARGET]);
    expect(result.reviewFlags.map((f) => f.code)).toEqual(["CONTRACT_CHANGED_WITHOUT_TEST_CHANGE"]);
  });
});

describe("workspace reference resolution", () => {
  test("observe child delivery states and guard umbrella closure before integration", async () => {
    await withRepo(async (root) => {
      write(
        root,
        "vasco.config.ts",
        `import { defineWorkspace } from "vasco/dsl";
export default defineWorkspace({
  version: 1,
  name: "workspace",
  runtimes: ["codex"],
  projects: {
    peer: { source: "clone", repo: "https://example.invalid/org/peer.git", description: "Peer repo." },
    absent: { source: "clone", repo: "https://example.invalid/org/absent.git", description: "Absent repo." },
    broken: { source: "clone", repo: "https://example.invalid/org/broken.git", description: "Broken repo." },
  },
});
`,
      );
      write(
        root,
        ".gitignore",
        "# vasco:managed-clones:start\n/absent\n/broken\n/peer\n# vasco:managed-clones:end\n",
      );
      seed(root);
      const peer = join(root, "peer");
      mkdirSync(peer, { recursive: true });
      initRepo(peer);
      seed(peer);
      optionalKind(peer);
      write(peer, "specs/decisions/adr-abc123-choice.md", "# Decision\n");
      const draft = await newSpec(peer, "draft", { kind: "experiment", now: CREATED });
      const approved = await newSpec(peer, "approved", { kind: "experiment", now: CREATED });
      await approveFixture(peer, approved.meta.id);
      const amended = await newSpec(peer, "amended", { kind: "experiment", now: CREATED });
      await approveFixture(peer, amended.meta.id);
      write(peer, amended.markdownPath, amended.text + "\nModified.\n");
      const delivered = await newSpec(peer, "delivered", { kind: "experiment", now: CREATED });
      commit(peer, "Children checkpoint");
      const closed = await closeSpec(peer, delivered.meta.id, { now: CREATED });
      const sha = commit(peer, "Delivered", closed.trailer);
      const refs = [draft, approved, amended, delivered]
        .map((c) => "peer:" + c.meta.id)
        .concat(["peer:adr-abc123", "peer:adr-abc123-choice", "absent:chg-abcdef"]);
      write(root, DIR + "/spec.md", MODIFIED);
      write(root, DIR + "/spec.ts", renderSpecChange({ ...META, refs }));
      const umbrella = await approveFixture(root, ID);
      commit(root, "Umbrella checkpoint");
      const snapshot = await specStatus(root, { now: CREATED });
      expect(snapshot.status[0]?.refStates).toEqual([
        { ref: requireValue(refs[0]), state: "active", changeState: "Draft" },
        { ref: requireValue(refs[1]), state: "active", changeState: "Approved" },
        { ref: requireValue(refs[2]), state: "active", changeState: "Amended" },
        { ref: requireValue(refs[3]), state: "closed", closingCommit: sha },
        { ref: requireValue(refs[4]), state: "resolved_adr" },
        { ref: requireValue(refs[5]), state: "resolved_adr" },
        { ref: requireValue(refs[6]), state: "unavailable_locally" },
      ]);
      expect(snapshot.status[0]?.digest).toBe(umbrella.digest);
      expect((await checkSpecs(root, { now: CREATED })).ok).toBe(true);
      expect((await checkSpecs(root, { now: CREATED, strict: true })).ok).toBe(false);
      const before = git(root, "status", "--porcelain");
      const index = readFileSync(join(root, ".git/index"));
      for (const apply of [false, true]) {
        await expect(closeSpec(root, ID, { apply, now: CREATED })).rejects.toThrow(
          "OPEN_CROSS_REPO_REFS",
        );
        expect(readFileSync(join(root, TARGET), "utf8")).toBe(OLD);
        expect(readFileSync(join(root, ".git/index"))).toEqual(index);
        expect(git(root, "status", "--porcelain")).toBe(before);
      }
      // A child's backlink does not create a circular close dependency.
      const child = await newSpec(peer, "backlink", {
        kind: "experiment",
        now: CREATED,
        refs: ["workspace:" + ID],
      });
      commit(peer, "Backlink checkpoint");
      const childClose = await closeSpec(peer, child.meta.id, { now: CREATED });
      commit(peer, "Backlink delivered", childClose.trailer);
      expect((await specStatus(root, { now: CREATED })).status[0]?.digest).toBe(umbrella.digest);
      // Override still checks independently missing or broken evidence.
      for (const ref of ["peer:chg-abcdef", "unknown:chg-abcdef", "broken:chg-abcdef"]) {
        mkdirSync(join(root, "broken"), { recursive: true });
        write(root, DIR + "/spec.ts", renderSpecChange({ ...META, refs: [ref] }));
        const checked = await checkSpecs(root, { now: CREATED });
        expect(checked.ok).toBe(false);
        expect(codes(checked)).toContain(
          ref.startsWith("broken:") ? "SPEC_FILE_ERROR" : "MISSING_SPEC_REF",
        );
        await expect(
          closeSpec(root, ID, { apply: true, allowOpenRefs: true, now: CREATED }),
        ).rejects.toThrow();
      }
      write(root, DIR + "/spec.ts", umbrella.metadataText);
      const result = await closeSpec(root, ID, { apply: true, allowOpenRefs: true, now: CREATED });
      expect(Object.keys(result)).toEqual(["id", "trailer", "checkpointCommit", "appliedPaths"]);
      expect(readFileSync(join(root, TARGET), "utf8")).toBe(INTEGRATED);
    });
  });

  test("resolve peer references from workspace and registered child checkouts; warn in standalone repositories", async () => {
    await withRepo(async (root) => {
      write(
        root,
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
        root,
        ".gitignore",
        "# vasco:managed-clones:start\n/peer\n# vasco:managed-clones:end\n",
      );
      seed(root);
      const peer = join(root, "peer");
      mkdirSync(peer, { recursive: true });
      initRepo(peer);
      optionalKind(peer);
      commit(peer, "Register optional kind");
      const activePeer = await newSpec(peer, "peer", { kind: "experiment", now: CREATED });
      const change = await newSpec(root, "dependent", {
        kind: "other",
        refs: [`peer:${activePeer.meta.id}`],
        now: CREATED,
      });
      noErrors(await checkSpecs(root, { now: CREATED }));
      const pure = evalBundle({
        files: packageFiles({ ...META, refs: [`peer:${activePeer.meta.id}`] }, MODIFIED),
        workspaceRefs: { peer: [activePeer.meta.id] },
      });
      expect(pure.status[0]?.refStates).toBe(undefined);
      expect(codes(pure)).not.toContain("MISSING_SPEC_REF");
      // Explicit lookup wins even when this checkout has an implicit workspace.
      await withRepo(async (alternate) => {
        write(
          alternate,
          "vasco.config.ts",
          'import { defineWorkspace } from "vasco/dsl";\nexport default defineWorkspace({version:1,name:"workspace",runtimes:["codex"],projects:{}});\n',
        );
        expect(codes(await checkSpecs(root, { workspace: alternate, now: CREATED }))).toContain(
          "MISSING_SPEC_REF",
        );
      });
      commit(peer, "Peer checkpoint");
      const closed = await closeSpec(peer, activePeer.meta.id, { now: CREATED });
      commit(peer, "Peer closed", closed.trailer);
      noErrors(await checkSpecs(root, { now: CREATED }));
      // A duplicate trailer or an active ID conflicting with history is invalid evidence.
      write(peer, activePeer.markdownPath, activePeer.text);
      write(peer, activePeer.metadataPath, activePeer.metadataText);
      expect(codes(await checkSpecs(root, { now: CREATED }))).toContain("SPEC_FILE_ERROR");
      rmSync(join(peer, activePeer.dir), { recursive: true });
      git(peer, "commit", "--allow-empty", "-m", "Duplicate closure", "-m", closed.trailer);
      expect(codes(await checkSpecs(root, { now: CREATED }))).toContain("SPEC_FILE_ERROR");
      git(peer, "reset", "--hard", "HEAD^");
      const malformed = await newSpec(peer, "invalid-archive", {
        kind: "experiment",
        now: CREATED,
      });
      commit(peer, "Invalid archive checkpoint");
      git(
        peer,
        "commit",
        "--allow-empty",
        "-m",
        "Invalid closure",
        "-m",
        `Vasco-Closed: ${malformed.meta.id}`,
      );
      const original = change.metadataText;
      write(
        root,
        change.metadataPath,
        renderSpecChange({ ...change.meta, refs: [`peer:${malformed.meta.id}`] }),
      );
      expect(codes(await checkSpecs(root, { now: CREATED }))).toContain("SPEC_FILE_ERROR");
      git(peer, "reset", "--hard", "HEAD^");
      // A unique trailer with no archive is also invalid, not missing.
      git(
        peer,
        "commit",
        "--allow-empty",
        "-m",
        "Missing archive",
        "-m",
        "Vasco-Closed: chg-abcdef",
      );
      write(
        root,
        change.metadataPath,
        renderSpecChange({ ...change.meta, refs: ["peer:chg-abcdef"] }),
      );
      expect(codes(await checkSpecs(root, { now: CREATED }))).toContain("SPEC_FILE_ERROR");
      git(peer, "reset", "--hard", "HEAD^");
      write(root, change.metadataPath, original);
      const modified = await newSpec(peer, "standalone", {
        kind: "experiment",
        refs: [`workspace:${change.meta.id}`],
        now: CREATED,
      });
      const child = await checkSpecs(peer, { now: CREATED, strict: true });
      expect(child.ok).toBe(true);
      expect(child.diagnostics).toEqual([]);

      // A checkout outside the registered projects directory is standalone.
      const standalone = join(root, "standalone");
      renameSync(peer, standalone);
      const warning = await checkSpecs(standalone, { now: CREATED });
      noErrors(warning);
      expect(
        warning.diagnostics.some(
          (d) => d.code === "CROSS_REPO_REF_UNCHECKED" && d.file === modified.metadataPath,
        ),
      ).toBe(true);
      commit(standalone, "Standalone checkpoint");
      await expect(closeSpec(standalone, modified.meta.id, { now: CREATED })).rejects.toThrow(
        "OPEN_CROSS_REPO_REFS",
      );
      const result = await closeSpec(standalone, modified.meta.id, {
        now: CREATED,
        allowOpenRefs: true,
      });
      expect(result.id).toBe(modified.meta.id);
      await approveFixture(root, change.meta.id);
      commit(root, "Umbrella checkpoint");
      // Restore delivery evidence and close the umbrella without the override.
      renameSync(standalone, peer);
      const umbrellaClose = await closeSpec(root, change.meta.id, { now: CREATED });
      expect(umbrellaClose.id).toBe(change.meta.id);
    });
  });
});

describe("additional governance and read-only invariants", () => {
  test("required areas warn on uncovered multi-file changes and configured CI targets resolve", () => {
    const config: SpecConfig = {
      version: 1,
      areas: { runtime: { paths: ["src/**"], specs: ["specs/domains/"], requireSpec: true } },
    };
    const files = {
      "specs/vasco-spec.ts": configText(config),
      [TARGET]: OLD + "- Verified-by: `check:ci-runtime`\n",
    };
    const bundle = fixtureBundle(files, {
      headFiles: { [TARGET]: OLD + "- Verified-by: `check:ci-runtime`\n" },
      touchedPaths: ["src/a.ts", "src/b.ts"],
      checkTargets: ["ci-runtime"],
    });
    const result = evalBundle(bundle);
    noErrors(result);
    expect(codes(result)).toEqual(["SPEC_AREA_REQUIRES_CHANGE"]);
    // Historical IDs alone are not range coverage in the pure bundle.
    expect(evalBundle({ ...bundle, closedChanges: [ID] }).diagnostics).toEqual(result.diagnostics);
    // Untouched active changes do not silence requireSpec (prevents stale-draft loophole).
    for (const meta of [
      { ...META, areas: ["runtime"], targets: [] },
      { ...META, areas: ["unrelated"] },
    ]) {
      const filesWithPkg = { ...files, ...packageFiles(meta, "# Draft\n") };
      expect(codes(evalBundle({ ...bundle, files: filesWithPkg }))).toEqual([
        "SPEC_AREA_REQUIRES_CHANGE",
      ]);
      // Touching the matching active change package satisfies requireSpec.
      expect(
        evalBundle({
          ...bundle,
          files: filesWithPkg,
          touchedPaths: [...(bundle.touchedPaths ?? []), `${DIR}/spec.md`],
        }).diagnostics,
      ).toEqual([]);
    }
    // Directly updating a Living Spec normatively relative to HEAD also satisfies requireSpec.
    expect(
      evalBundle({
        ...bundle,
        headFiles: { [TARGET]: OLD },
        files: { ...files, [TARGET]: INTEGRATED + "- Verified-by: `check:ci-runtime`\n" },
      }).diagnostics,
    ).toEqual([]);
    expect(
      codes(evalBundle({ ...bundle, files: { ...files, "specs/archive/old.md": "# Archive\n" } })),
    ).toContain("SPEC_ARCHIVE_FORBIDDEN");
    expect(codes(evalBundle({ files: { "specs/changes/README.md": "# stray file\n" } }))).toContain(
      "INVALID_CHANGE_DIR",
    );
  });

  test("optional approval does not legitimize a stale recorded receipt in a closed archive", async () => {
    await withRepo(async (root) => {
      seed(root);
      optionalKind(root);
      commit(root, "Register experiment");
      const draft = await newSpec(root, "stale-optional", { kind: "experiment", now: CREATED });
      await approveFixture(root, draft.meta.id);
      write(root, draft.markdownPath, draft.text + "\nChanged after approval.\n");
      const checkpoint = commit(root, "Optional kind with stale receipt");
      await expect(closeSpec(root, draft.meta.id, { now: CREATED })).rejects.toThrow(
        "APPROVAL_REQUIRED",
      );
      git(root, "rm", "-r", draft.dir);
      commit(root, "Invalid closure", `Vasco-Closed: ${draft.meta.id}`);
      expect(codes(await checkDiff(root, `${checkpoint}..HEAD`))).toContain(
        "CLOSURE_APPROVAL_INVALID",
      );
      const previous = git(root, "rev-parse", "HEAD");
      write(root, "note.txt", "note\n");
      commit(root, "Empty closure trailer", "Vasco-Closed:");
      expect(codes(await checkDiff(root, `${previous}..HEAD`))).toContain("INVALID_SPEC_TRAILER");
    });
  });

  test("a built-in kind can explicitly override both approval and delta requirements", async () => {
    await withRepo(async (root) => {
      seed(root);
      write(root, "templates/feature.md", "# {{title}}\n\n## Goal\n");
      write(
        root,
        "specs/vasco-spec.ts",
        configText({
          version: 1,
          kinds: {
            feature: {
              template: "templates/feature.md",
              requireApproval: false,
              requireLivingSpecDelta: false,
            },
          },
        }),
      );
      commit(root, "Register explicit override");
      const draft = await newSpec(root, "feature-override", { kind: "feature", now: CREATED });
      const checkpoint = commit(root, "Checkpoint");
      const closed = await closeSpec(root, draft.meta.id, { now: CREATED });
      commit(root, "Close with override", closed.trailer);
      noErrors(await checkDiff(root, `${checkpoint}..HEAD`));
    });
  });
});

describe("document write guard and transactional spec map", () => {
  test("guard proves requirement blocks and all approval digests, with non-spec writes independent", async () => {
    await withRepo(async (root) => {
      const legacy = "docs/legacy.md";
      const fresh = "docs/fresh.md";
      const ordinary = "docs/guide.md";
      const config = "specs/vasco-spec.ts";
      write(
        root,
        config,
        configText({ version: 1, areas: { example: { paths: [], specs: [legacy] } } }),
      );
      write(root, legacy, OLD);
      write(root, fresh, OLD);
      write(root, ordinary, "# Guide\n");
      write(root, SPEC_MAP, "# Map\n");
      for (const [path, source] of Object.entries(packageFiles(META, MODIFIED)))
        write(root, path, source);
      const approved = await approveFixture(root, ID);
      commit(root, "Checkpoint");
      write(
        root,
        config,
        configText({ version: 1, areas: { example: { paths: [], specs: [fresh] } } }),
      );
      const guard = await loadWriteGuard(root, true);
      expect(guard.isProtected(legacy)).toBe(true);
      expect(guard.isProtected(fresh)).toBe(true);
      expect(guard.isProtected(SPEC_MAP)).toBe(false);
      expect(guard.isProtected(DIR + "/evidence.txt")).toBe(true);
      await guard.assertCurrent();

      const edit = {
        path: legacy,
        before: OLD,
        after: OLD.replace("# Behavior", "# Editorial title"),
      };
      const standard = await loadWriteGuard(root);
      expect(() => standard.assertSafe([edit])).toThrow("editorial opt-in");
      guard.assertSafe([edit]); // change outside requirements is allowed
      guard.assertSafe([
        { path: ordinary, before: "# Guide\n", after: undefined },
        { path: "docs/renamed-guide.md", before: undefined, after: "# Guide\n" },
      ]);
      expect(() => guard.assertSafe([{ path: legacy, before: OLD, after: undefined }])).toThrow(
        "editorial opt-in",
      );
      for (const after of [
        OLD.replace("Old contract.", "New contract."),
        "# Empty\n",
        OLD + "\n### req-234567: Addition\nAdded requirement.\n",
        OLD.replace(REQ, "req-234567"),
      ])
        expect(() => guard.assertSafe([{ ...edit, after }])).toThrow(
          "canonical requirement blocks",
        );
      expect(() =>
        guard.assertSafe([
          { path: DIR + "/spec.md", before: approved.text, after: approved.text + "\n" },
        ]),
      ).toThrow("change packages");
      expect(() =>
        guard.assertSafe([
          {
            path: DIR + "/spec.ts",
            before: approved.metadataText,
            after: approved.metadataText + "\n",
          },
        ]),
      ).toThrow("spec metadata");

      // Simulate a concurrent substantive package edit after the guard
      // captured its approval baselines. Canonical comparison, not the
      // mere presence of an approval receipt, must detect this drift.
      write(
        root,
        approved.markdownPath,
        approved.text.replace("New contract.", "Drifted contract."),
      );
      expect(() => guard.assertSafe([edit])).toThrow("canonical digest would not be preserved");
      expect(() => guard.apply([edit])).toThrow("canonical digest would not be preserved");
      expect(read(root, legacy)).toBe(OLD);
      guard.apply([{ path: ordinary, before: "# Guide\n", after: "# Guide updated\n" }]);
      expect(read(root, ordinary)).toBe("# Guide updated\n");
      // Canonically equivalent package bytes do not change its digest, and
      // the guard must never repair or rewrite those exact checkpoint bytes.
      write(root, approved.markdownPath, approved.text + "\n");
      guard.apply([edit]);
      expect(read(root, legacy)).toBe(edit.after);
      expect(read(root, approved.markdownPath)).toBe(approved.text + "\n");
      expect(canonicalSpecDigest(read(root, approved.markdownPath), approved.meta)).toBe(
        approved.digest,
      );
    });
  });

  test("guard fails closed on invalid config, stale snapshots and symlink ancestors", async () => {
    await withRepo(async (root) => {
      const config = "specs/vasco-spec.ts";
      const path = "docs/guide.md";
      const before = "# Guide\n";
      write(root, config, configText({ version: 1 }));
      write(root, path, before);
      commit(root, "Baseline");
      const guard = await loadWriteGuard(root);
      write(root, path, "# Concurrent edit\n");
      expect(() => guard.assertSafe([{ path, before, after: "# Updated\n" }])).toThrow(
        "changed since inspection",
      );
      write(root, "elsewhere/guide.md", before);
      symlinkSync(join(root, "elsewhere"), join(root, "docs/linked"));
      expect(() =>
        guard.assertSafe([{ path: "docs/linked/guide.md", before, after: "# Updated\n" }]),
      ).toThrow(/symlink/i);
      expect(() =>
        guard.assertSafe([{ path: "docs/linked/new.md", before: undefined, after: "# New\n" }]),
      ).toThrow(/symlink/i);
      write(root, config, "invalid config\n");
      await expect(guard.assertCurrent()).rejects.toThrow("Spec config changed");
      await expect(loadWriteGuard(root)).rejects.toThrow("invalid config");
      commit(root, "Invalid baseline config");
      write(root, config, configText({ version: 1 }));
      await expect(loadWriteGuard(root)).rejects.toThrow("invalid config");
    });
  });

  test("snapshot-checked creation and replacement transaction rolls back independently on failure", async () => {
    await withRepo(async (root) => {
      const index = "docs/INDEX.md";
      write(root, index, "# Before\n");
      // Both creation snapshots are initially absent; creating the first
      // as a regular file makes the second's parent invalid. All earlier
      // writes must be rolled back without removing unrelated files.
      expect(() =>
        applyTextEdits(root, [
          { path: index, before: "# Before\n", after: "# After\n" },
          { path: "docs/new.md", before: undefined, after: "# New\n" },
          { path: "docs/new.md/child.md", before: undefined, after: "# Child\n" },
        ]),
      ).toThrow("Non-directory ancestor");
      expect(read(root, index)).toBe("# Before\n");
      expect(existsSync(join(root, "docs/new.md"))).toBe(false);
    });
  });

  test("close applies normative deltas and refreshes the managed map in the same rollback transaction", async () => {
    await withRepo(async (root) => {
      seed(root);
      const adr = "specs/decisions/adr-123456-example.md";
      const adrBefore = "---\ndescription: Durable rationale\ncategory: decisions\n---\n# Choice\n";
      write(root, adr, adrBefore);
      const map =
        "# Handwritten map\r\n\r\n" +
        AUTO_INDEX_START +
        "\r\n[Old](old.md)\r\n" +
        AUTO_INDEX_END +
        "\r\n\r\nManual note.\r\n";
      write(root, SPEC_MAP, map);
      commit(root, "Durable baseline", "Vasco-Editorial: Baseline map and ADR");
      const draft = await newSpec(root, "integrate", {
        kind: "bug",
        targets: [TARGET, adr],
        now: CREATED,
      });
      expect(read(root, SPEC_MAP)).toBe(map);
      const initialized = await deltaInit(root, draft.meta.id, [REQ], { now: CREATED });
      write(root, draft.markdownPath, initialized.text.replace("Old contract.", "New contract."));
      const approved = await approveFixture(root, draft.meta.id);
      const other = await newSpec(root, "unrelated", { kind: "other", now: CREATED });
      const checkpoint = commit(root, "Approved checkpoint");
      // An already-integrated ADR title edit must be visible in the catalog.
      write(root, adr, adrBefore.replace("# Choice", "# Updated choice"));
      const lock = join(root, ".git/index.lock");
      writeFileSync(lock, "simulated git rm lock contention", "utf8");
      try {
        await expect(closeSpec(root, draft.meta.id, { apply: true, now: CREATED })).rejects.toThrow(
          "git rm failed",
        );
        expect(read(root, TARGET)).toBe(OLD);
        expect(read(root, SPEC_MAP)).toBe(map);
        expect(read(root, adr)).toBe(adrBefore.replace("# Choice", "# Updated choice"));
        expect(read(root, draft.markdownPath)).toBe(approved.text);
        expect(read(root, draft.metadataPath)).toBe(approved.metadataText);
        expect(read(root, other.markdownPath)).toBe(other.text);
        expect(read(root, other.metadataPath)).toBe(other.metadataText);
        expect(git(root, "diff", "--cached", "--name-only")).toBe("");
      } finally {
        rmSync(lock, { force: true });
      }
      const closed = await closeSpec(root, draft.meta.id, { apply: true, now: CREATED });
      expect(closed.checkpointCommit).toBe(checkpoint);
      expect(closed.appliedPaths).toEqual([TARGET, SPEC_MAP]);
      expect(read(root, TARGET)).toBe(INTEGRATED);
      expect(existsSync(join(root, draft.dir))).toBe(false);
      const refreshed = read(root, SPEC_MAP);
      expect(refreshed.startsWith("# Handwritten map\r\n\r\n" + AUTO_INDEX_START + "\r\n")).toBe(
        true,
      );
      expect(refreshed.endsWith(AUTO_INDEX_END + "\r\n\r\nManual note.\r\n")).toBe(true);
      expect(refreshed).toContain("[Behavior](domains/behavior.md)");
      expect(refreshed).toContain(
        "[Updated choice](decisions/adr-123456-example.md) — Durable rationale",
      );
      expect(refreshed).not.toContain(draft.meta.id);
      expect(refreshed).not.toContain(other.meta.id);
      expect(refreshed).not.toContain("old.md");
      expect(read(root, other.markdownPath)).toBe(other.text);
      expect(read(root, other.metadataPath)).toBe(other.metadataText);
      commit(root, "Integrated", closed.trailer);
      expect((await specHistory(root, draft.meta.id)).change.digest).toBe(approved.digest);
      noErrors(await checkDiff(root, checkpoint + "..HEAD"));
    });
  });

  test("close never refreshes markerless maps or repairs an opted-in map when durable targets did not change", async () => {
    await withRepo(async (root) => {
      seed(root);
      const markerless = "# Custom map\r\n\r\nManual text.\r\n";
      write(root, SPEC_MAP, markerless);
      const draft = await newSpec(root, "integrate", {
        kind: "bug",
        targets: [TARGET],
        now: CREATED,
      });
      const initialized = await deltaInit(root, draft.meta.id, [REQ], { now: CREATED });
      write(root, draft.markdownPath, initialized.text.replace("Old contract.", "New contract."));
      await approveFixture(root, draft.meta.id);
      commit(root, "Approved checkpoint");
      const closed = await closeSpec(root, draft.meta.id, { apply: true, now: CREATED });
      expect(closed.appliedPaths).toEqual([TARGET]);
      expect(read(root, SPEC_MAP)).toBe(markerless);
      commit(root, "Close", closed.trailer);
      const stale =
        "# Still stale\n\n" + AUTO_INDEX_START + "\n[Old](gone.md)\n" + AUTO_INDEX_END + "\n";
      write(root, SPEC_MAP, stale);
      const noDelta = await newSpec(root, "no-delta", {
        kind: "other",
        targets: [TARGET],
        now: CREATED,
      });
      await approveFixture(root, noDelta.meta.id);
      commit(root, "Approved unchanged target");
      const unchanged = await closeSpec(root, noDelta.meta.id, { now: CREATED });
      expect(unchanged.appliedPaths).toEqual([]);
      expect(read(root, SPEC_MAP)).toBe(stale);
    });
  });
});

test("live audit area inventory is sorted, capped, distinct, and informational", async () => {
  await withRepo(async (root) => {
    write(root, TARGET, OLD);
    write(
      root,
      "specs/vasco-spec.ts",
      configText({
        version: 1,
        areas: {
          zeta: { paths: ["src/**", "src/*.ts"], specs: [TARGET] },
          alpha: { paths: ["src/overlap/**"], specs: [TARGET] },
        },
      }),
    );
    for (let i = 0; i < 105; i++) {
      const suffix = String(i).padStart(3, "0");
      write(root, `src/overlap/${suffix}.ts`, "");
      write(root, `unc-${suffix}/file`, "");
    }
    for (const file of [
      "root.txt",
      "src/one.ts",
      "README.md",
      "docs/asset.txt",
      "specs/evidence.txt",
      "deleted.txt",
    ])
      write(root, file, "");
    symlinkSync("root.txt", join(root, "link.txt"));
    commit(root, "Seed inventory", "Vasco-Editorial: fixture");
    rmSync(join(root, "deleted.txt"));
    write(root, "untracked.txt", "");
    const result = await auditSpecs(root);
    expect(result.overlappingFiles?.length).toBe(100);
    expect(result.overlappingFiles?.[0]).toEqual({
      file: "src/overlap/000.ts",
      areas: ["alpha", "zeta"],
    });
    expect(result.overlappingFiles?.at(-1)?.file).toBe("src/overlap/099.ts");
    expect(result.uncoveredAreas?.length).toBe(100);
    expect(result.uncoveredAreas?.[0]).toEqual({ directory: ".", fileCount: 1 });
    expect(result.uncoveredSummary).toEqual({ totalFiles: 106, totalDirectories: 106 });
    expect(result.diagnostics.map((d) => d.code)).toEqual(["AUDIT_UNVERIFIED_REQUIREMENT"]);
    expect((await checkSpecs(root, { strict: true })).ok).toBe(true);
    write(root, "specs/vasco-spec.ts", configText({ version: 1 }));
    const noAreas = await auditSpecs(root);
    expect(noAreas.overlappingFiles).toBe(undefined);
    expect(noAreas.uncoveredAreas).toBe(undefined);
    expect(noAreas.uncoveredSummary).toBe(undefined);
  });
});

test("close preview matches apply placement and patch on identical input", async () => {
  await withRepo(async (root) => {
    seed(root);
    write(root, TARGET, OLD + "\n### req-123456: Remove\nGone.");
    write(root, SPEC_MAP, `# Map\r\n\r\n${AUTO_INDEX_START}\r\n${AUTO_INDEX_END}\r\n`);
    commit(root, "Baseline");
    const draft = await newSpec(root, "placement", { kind: "feature", now: CREATED });
    const id = draft.meta.id;
    await deltaInit(root, id, [REQ]);
    const removal = await deltaInit(root, id, ["req-123456"], { operation: "REMOVED" });
    write(
      root,
      draft.markdownPath,
      removal.text.replace("Old contract.", "New contract.").replace(" (CR-13)", "") +
        "\n### ADDED req-234567: Added\nMore.\n",
    );
    write(root, draft.dir + "/notes.txt", "no newline");
    write(root, draft.dir + "/empty.txt", "");
    await approveFixture(root, id);
    const checkpoint = commit(root, "Checkpoint");
    const preview = await previewClose(root, id, { now: CREATED });
    expect(preview.ok).toBe(true);
    expect(preview.checkpointCommit).toBe(checkpoint);
    expect(preview.mappings.map((m) => [m.operation, m.destination.path, m.integrated])).toEqual([
      ["MODIFIED", TARGET, false],
      ["REMOVED", TARGET, false],
      ["ADDED", TARGET, false],
    ]);
    expect(preview.mappings[1]?.destination).toEqual({ path: TARGET, line: 6, endLine: 7 });
    expect(preview.files.map((f) => f.path)).toEqual(
      [
        TARGET,
        SPEC_MAP,
        draft.markdownPath,
        draft.metadataPath,
        draft.dir + "/notes.txt",
        draft.dir + "/empty.txt",
      ].toSorted(),
    );
    const patch = preview.files.map((f) => f.diff).join("");
    expect(patch).toContain("\\ No newline at end of file");
    await withRepo(async (twin) => {
      git(twin, "fetch", root, "HEAD");
      git(twin, "checkout", "--detach", checkpoint);
      const applied = Bun.spawnSync(["git", "-C", twin, "apply", "--whitespace=nowarn", "-"], {
        stdin: new TextEncoder().encode(patch),
        stdout: "pipe",
        stderr: "pipe",
      });
      if (applied.exitCode !== 0) throw new Error(applied.stderr.toString() + "\n" + patch);
      const closed = await closeSpec(root, id, { apply: true, now: CREATED });
      expect(closed.appliedPaths.toSorted()).toEqual([TARGET, SPEC_MAP].toSorted());
      expect(git(root, "diff", "--cached", "--name-only").split("\n")).toEqual(
        preview.files.filter((f) => f.action === "delete").map((f) => f.path),
      );
      for (const { action, path } of preview.files) {
        if (action === "modify") expect(read(twin, path)).toBe(read(root, path));
        else for (const dir of [root, twin]) expect(existsSync(join(dir, path))).toBe(false);
      }
      const living = parseLivingSpec(TARGET, read(root, TARGET)).spec;
      expect(living.requirements[0]?.legacyAlias).toBe("CR-13");
      for (const req of living.requirements)
        expect(preview.mappings.find((m) => m.reqId === req.id)?.destination).toEqual({
          path: TARGET,
          line: req.line,
          endLine: req.endLine,
        });
    });
  });
  await withRepo(async (root) => {
    seed(root);
    write(root, RELATED_TARGET, "# Other\n");
    write(
      root,
      SPEC_MAP,
      `# Map\n\n${AUTO_INDEX_START}\n\n## specs/domains\n\n- [Behavior](domains/behavior.md)\n- [Other](domains/related.md)\n\n${AUTO_INDEX_END}\n`,
    );
    const draft = await newSpec(root, "multiple", {
      kind: "feature",
      targets: [TARGET, RELATED_TARGET],
      now: CREATED,
    });
    const id = draft.meta.id;
    write(root, draft.markdownPath, "### ADDED req-234567: Added\nMore.\n");
    await approveFixture(root, id);
    commit(root, "Checkpoint");
    await expect(previewClose(root, id)).rejects.toThrow("AMBIGUOUS_DELTA_TARGET");
    await expect(closeSpec(root, id, { apply: true })).rejects.toThrow("AMBIGUOUS_DELTA_TARGET");
    write(root, RELATED_TARGET, "# Other\n\n### req-234567: Added\nMore.\n");
    const preview = await previewClose(root, id);
    expect(preview.mappings[0]?.destination.path).toBe(RELATED_TARGET);
    expect(preview.mappings[0]?.integrated).toBe(true);
    expect(preview.files.filter((f) => f.action === "modify")).toEqual([]);
    expect((await closeSpec(root, id, { apply: true })).appliedPaths).toEqual([]);
  });
});

// Include directory timestamps and inodes to detect temporary creations and
// write-then-restore, plus every file byte and mode including the raw Git data.
function repositorySnapshot(root: string): unknown[] {
  const entries: unknown[] = [];
  function visit(path: string) {
    const stat = lstatSync(path);
    entries.push([
      path,
      stat.mode,
      stat.ino,
      stat.mtimeMs,
      stat.isFile() ? readFileSync(path) : null,
    ]);
    if (stat.isDirectory())
      for (const name of readdirSync(path).toSorted()) visit(join(path, name));
  }
  visit(root);
  return entries;
}

test("close preview performs zero writes on success and rejection", async () => {
  await withRepo(async (root) => {
    seed(root);
    for (const [path, text] of Object.entries(
      packageFiles({ ...META, refs: ["child:chg-123456"] }, MODIFIED),
    ))
      write(root, path, text);
    write(root, DIR + "/asset.bin", "a\0b");
    write(root, ".gitignore", "ignored\n");
    const approved = await approveFixture(root, ID);
    commit(root, "Approved");
    write(root, "ignored", "ignored");
    write(root, "untracked", "untracked");
    write(root, "staged", "preserve");
    git(root, "add", "staged");
    const check = async (error?: string, allowOpenRefs = true) => {
      const before = repositorySnapshot(root);
      const result = previewClose(root, ID, { now: CREATED, allowOpenRefs });
      if (error) await expect(result).rejects.toThrow(error);
      else {
        const preview = await result;
        expect(preview.ok).toBe(true);
        expect(preview.files.find((f) => f.path.endsWith(".bin"))?.diff).toContain("Binary files");
      }
      expect(repositorySnapshot(root)).toEqual(before);
    };
    await check("OPEN_CROSS_REPO_REFS", false);
    await check();
    write(root, TARGET, OLD + "conflict\n");
    await check("DELTA_INTEGRATION_CONFLICT");
    write(root, TARGET, OLD);
    write(root, DIR + "/ignored", "ignored");
    await check("UNCHECKPOINTED_CHANGE");
    rmSync(join(root, DIR, "ignored"));
    write(root, approved.markdownPath, "# Revised\n" + MODIFIED);
    commit(root, "Stale approval");
    await check("APPROVAL_REQUIRED");
  });
});

test("close --apply drops separating blank lines when removing trailing or middle requirements", async () => {
  await withRepo(async (root) => {
    seed(root);
    const body =
      "# Behavior\n\n" +
      `### ${REQ} (CR-13): Keep first\n\nFirst contract.\n\n` +
      "### req-123456: Remove middle\n\nMiddle contract.\n\n" +
      "### req-234567: Keep third\n\nThird contract.\n\n" +
      "### req-345678: Remove last\n\nLast contract.\n";
    write(root, TARGET, body);
    commit(root, "Four requirements");
    const draft = await newSpec(root, "remove-clean", { kind: "feature", now: CREATED });
    const id = draft.meta.id;
    await deltaInit(root, id, ["req-123456", "req-345678"], { operation: "REMOVED" });
    await approveFixture(root, id);
    commit(root, "Approve removals");
    const preview = await previewClose(root, id, { now: CREATED });
    expect(preview.ok).toBe(true);
    const closed = await closeSpec(root, id, { apply: true, now: CREATED });
    expect(closed.appliedPaths).toContain(TARGET);
    const after = read(root, TARGET);
    expect(after).toBe(
      "# Behavior\n\n" +
        `### ${REQ} (CR-13): Keep first\n\nFirst contract.\n\n` +
        "### req-234567: Keep third\n\nThird contract.\n",
    );
    expect(normalizeSpecMarkdown(after)).toBe(after);
    expect(preview.files.find((file) => file.path === TARGET)?.diff).not.toBe(undefined);
  });
});

test("formatSpecDiffMarkdown renders idempotent PR/MR summary with escaped cells and empty state", () => {
  const empty = diffSpecs({
    base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    mergeBase: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    head: "cccccccccccccccccccccccccccccccccccccccc",
    baseSpecs: [],
    currentSpecs: [],
    touchedFiles: [],
  });
  const emptyMd = formatSpecDiffMarkdown(empty);
  expect(emptyMd.startsWith(`${SPEC_DIFF_MARKDOWN_MARKER}\n## Vasco Spec Diff\n`)).toBe(true);
  expect(emptyMd).toContain("`bbbbbbbbbbbb..cccccccccccc`");
  expect(emptyMd).toContain("No Living Spec requirement changes or co-mutation review flags");

  const baseSpec = parseLivingSpec(
    "specs/domains/core.md",
    [
      "# Core",
      "",
      "### req-a1b2c3: Alpha | Beta rule",
      "Original behavior.",
      "",
      "- Verified-by: `test:tests/core.test.ts::alpha`",
      "",
      "### req-b2c3d4: Gamma rule",
      "Initial gamma.",
      "",
      "- Verified-by: `test:tests/gamma.test.ts::gamma`",
      "",
    ].join("\n"),
  ).spec;
  const currentSpec = parseLivingSpec(
    "specs/domains/core.md",
    [
      "# Core",
      "",
      "### req-a1b2c3: Alpha | Beta rule",
      "Updated behavior.",
      "",
      "- Verified-by: `manual:checked by hand`",
      "",
      "### req-b2c3d4: Gamma rule",
      "Updated gamma.",
      "",
      "- Verified-by: `test:tests/gamma.test.ts::gamma`",
      "",
    ].join("\n"),
  ).spec;
  const changed = diffSpecs({
    base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    mergeBase: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    head: "cccccccccccccccccccccccccccccccccccccccc",
    baseSpecs: [baseSpec],
    currentSpecs: [currentSpec],
    touchedFiles: ["specs/domains/core.md"],
  });
  const md = formatSpecDiffMarkdown(changed);
  expect(md).toContain(SPEC_DIFF_MARKDOWN_MARKER);
  expect(md).toContain("### Review Flags");
  expect(md).toContain("`ANCHOR_DOWNGRADED_TO_MANUAL`");
  expect(md).toContain("`CONTRACT_CHANGED_WITHOUT_TEST_CHANGE`");
  expect(md).toContain("### Requirement Changes");
  expect(md).toContain("Alpha \\| Beta rule");
  expect(md).toContain("`+1/-1 (downgraded)`");
});
