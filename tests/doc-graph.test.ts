import { describe, expect, test } from "bun:test";
import {
  buildDocGraph,
  DocQueryError,
  findDocs,
  isSpecSetPath,
  outlineDoc,
  refsForDoc,
  showDoc,
  type DocGraph,
} from "../src/doc/graph.ts";
import { parseSpecMarkdown } from "../src/spec/markdown.ts";
import { parseSpecConfig } from "../src/spec/pure.ts";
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

const headConfig = parseSpecConfig(OLD_CONFIG).config;
const workingConfig = parseSpecConfig(WORKING_CONFIG).config;
const graph = (files = FILES): DocGraph => buildDocGraph({ files, headConfig });

function errorClass(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DocQueryError) return error.errorClass;
    throw error;
  }
  throw new Error("Expected document query failure.");
}

describe("pure DocGraph and specification boundary", () => {
  test("dynamic Spec Set is the union of HEAD, working config and change paths, excluding the map", () => {
    for (const path of [
      LIVING,
      ADR,
      OLD_SPEC,
      NEW_SPEC,
      CHANGE,
      CHANGE_DIR + "/evidence/note.md",
      META,
    ])
      expect(isSpecSetPath(path, headConfig, workingConfig)).toBe(true);
    for (const path of ["specs/README.md", "specs/archive/old.md", GUIDE, SRC_PATH])
      expect(isSpecSetPath(path, headConfig, workingConfig)).toBe(false);
    const docs = graph();
    expect(docs.documents.get(OLD_SPEC)?.kind).toBe("living");
    expect(docs.documents.get(OLD_SPEC)?.areas).toEqual(["legacy"]);
    expect(docs.documents.get(NEW_SPEC)?.kind).toBe("living");
    expect(docs.documents.get(NEW_SPEC)?.areas).toEqual(["fresh"]);
    expect(docs.documents.get(ADR)?.kind).toBe("adr");
    expect(docs.documents.get(CHANGE)?.kind).toBe("change");
    expect(docs.documents.get(CHANGE_DIR + "/evidence/note.md")?.kind).toBe("change");
    expect(docs.documents.get("specs/README.md")?.scope).toBe("docs");
    expect(docs.documents.get(GUIDE)?.kind).toBe("doc");
    // Spec index retains current config semantics and does not ingest docs.
    expect(docs.index.livingSpecs.map((spec) => spec.path)).toEqual([
      NEW_SPEC,
      ADR,
      "specs/decisions/adr-a1b2c3x-unrelated.md",
      LIVING,
    ]);
    expect(docs.index.changes.map((change) => change.markdownPath)).toEqual([CHANGE]);
  });

  test("without HEAD evidence the Spec Set uses the working config and respects its templates", () => {
    const template = "specs/templates/feature.md";
    const docs = buildDocGraph({
      files: {
        ...FILES,
        "specs/vasco-spec.ts": WORKING_CONFIG.replace(
          "  areas: {",
          '  kinds: { feature: { template: "' + template + '" } },\n  areas: {',
        ),
        [template]: "# Template\n\n### req-c3d4e5: Not normative\n",
      },
    });
    expect(docs.headConfig).toBe(undefined);
    expect(docs.documents.get(OLD_SPEC)?.scope).toBe("docs");
    expect(docs.documents.get(NEW_SPEC)?.scope).toBe("specs");
    expect(docs.documents.get(template)?.scope).toBe("docs");
    expect(docs.documents.get(template)?.requirements).toEqual([]);
    expect(docs.documents.get("specs/README.md")?.scope).toBe("docs");
    expect(docs.documents.get(CHANGE_DIR + "/evidence/note.md")?.scope).toBe("specs");
  });

  test("outline and show use the frozen RequirementBlock ranges, not heading section ranges", () => {
    const docs = graph();
    const outline = outlineDoc(docs, LIVING);
    const frozen = parseSpecMarkdown(LIVING, LIVING_TEXT, "living");
    expect(outline.requirements).toEqual(
      frozen.requirements.map((block) => ({
        id: block.id,
        title: block.title,
        ...(block.legacyAlias === undefined ? {} : { legacyAlias: block.legacyAlias }),
        startLine: block.line,
        endLine: block.endLine,
        anchorCount: block.anchors.length,
      })),
    );
    const heading = outline.headings.find((entry) => entry.slug.startsWith("req-a1b2c3"));
    expect(heading?.endLine).toBe(14); // independent DocGraph sees the quoted H3
    expect(REQUIREMENT.endLine).toBe(16); // normative parser does not
    const expected =
      LIVING_TEXT.split("\r\n")
        .slice(REQUIREMENT.line - 1, REQUIREMENT.endLine)
        .join("\r\n") + "\r\n";
    for (const target of ["req-a1b2c3", "RFC-001", "rfc-001", LIVING + "#" + heading?.slug]) {
      const show = showDoc(docs, target);
      expect(show.kind).toBe("requirement");
      expect(show.startLine).toBe(REQUIREMENT.line);
      expect(show.endLine).toBe(REQUIREMENT.endLine);
      expect(show.text).toBe(expected);
      expect(show.anchorCount).toBe(1);
      expect(show.description).toBe("Transport behavior");
      expect(Object.hasOwn(showDoc(docs, target, true), "text")).toBe(false);
    }
    const frozenDeltas = parseSpecMarkdown(CHANGE, FILES[CHANGE]!, "change").deltas;
    expect(
      outlineDoc(docs, CHANGE).requirements.map(({ startLine, endLine }) => [startLine, endLine]),
    ).toEqual(frozenDeltas.map((block) => [block.line, block.endLine]));
    expect(showDoc(docs, "req-d4e5f6").kind).toBe("delta");
    expect(showDoc(docs, "req-e5f6g7").file).toBe(OLD_SPEC);
  });

  test("whole files, headings, explicit anchors, line spans, ADR prefixes and change IDs", () => {
    const docs = graph();
    expect(showDoc(docs, "./" + LIVING).text).toBe(LIVING_TEXT);
    const heading = showDoc(docs, "docs/guide%20(one).md#usage");
    expect(heading.file).toBe(GUIDE);
    expect(heading.kind).toBe("heading");
    expect(heading.title).toBe("Usage");
    expect(heading.startLine).toBe(12);
    expect(heading.text).toBe(FILES[GUIDE]!.split("\n").slice(11).join("\n"));
    expect(showDoc(docs, GUIDE + "#custom").text).toBe('<a id="custom"></a>\n');
    expect(showDoc(docs, LIVING + "#L10").text).toBe("A fresh budget caps attempts.\r\n");
    expect(showDoc(docs, LIVING + "#L27-L28").text).toBe("## Next\r\nA closing section.");
    expect(showDoc(docs, "adr-a1b2c3").file).toBe(ADR);
    expect(showDoc(docs, "adr-a1b2c3-static").file).toBe(ADR);
    expect(showDoc(docs, "adr-a1b2c3-static-retries").kind).toBe("adr");
    const mixedCaseAdr = "specs/decisions/adr-f6g7h8-Capitalized-title.md";
    expect(showDoc(graph({ ...FILES, [mixedCaseAdr]: "# Decision\n" }), "adr-f6g7h8").file).toBe(
      mixedCaseAdr,
    );
    expect(errorClass(() => showDoc(docs, "adr"))).toBe("diagnostic");
    expect(showDoc(docs, "chg-k9m2p4").file).toBe(CHANGE);
    expect(showDoc(docs, "chg-k9m2p4").title).toBe("Add budget");
    expect(showDoc(docs, "chg-k9m2p4").text).toBe(FILES[CHANGE]);
    expect(showDoc(docs, "docs/hash#file.md#target").kind).toBe("heading");
    const empty = buildDocGraph({ files: { "empty.md": "" } });
    expect(showDoc(empty, "empty.md").text).toBe("");
    expect(showDoc(empty, "empty.md").lineCount).toBe(0);
  });

  test("missing or conflicting symbols are explicit, never last-writer-wins", () => {
    const docs = graph();
    for (const target of [
      "missing.md",
      "req-zzzzzz",
      "adr-a1b2",
      "chg-zzzzzz",
      LIVING + "#missing",
      LIVING + "#L29",
      LIVING + "#L20-L10",
      "../../README.md",
      SRC_PATH,
    ])
      expect(errorClass(() => showDoc(docs, target))).toBe("diagnostic");
    expect(errorClass(() => outlineDoc(docs, "missing.md"))).toBe("diagnostic");
    const duplicate = graph({
      ...FILES,
      "specs/domains/duplicate.md": "# Duplicate\n\n### req-a1b2c3: Other declaration\n",
      "specs/domains/alias.md": "# Alias\n\n### req-c3d4e5 (RFC-001): Other alias\n",
      "specs/decisions/adr-a1b2c3-another.md": "# Competing ADR\n",
    });
    for (const target of ["req-a1b2c3", "RFC-001", "adr-a1b2c3"]) {
      expect(errorClass(() => showDoc(duplicate, target))).toBe("conflict");
      expect(errorClass(() => refsForDoc(duplicate, target))).toBe("conflict");
    }
    const addition = graph({
      ...FILES,
      "specs/domains/other.md": "# Other\n\n### req-d4e5f6: A competing declaration\n",
    });
    expect(errorClass(() => showDoc(addition, "req-d4e5f6"))).toBe("conflict");
    // A correctly integrated ADDED block is the same symbol, not a second
    // competing declaration; MODIFIED deltas are incoming references.
    const integrated = graph({
      ...FILES,
      [LIVING]: LIVING_TEXT + "\n\n### req-d4e5f6: Budget telemetry\n\nTelemetry text.\n",
    });
    expect(showDoc(integrated, "req-d4e5f6").kind).toBe("requirement");
    const duplicateAddition = "specs/changes/chg-m2n3p4-same-budget";
    const twice = graph({
      ...FILES,
      [LIVING]: LIVING_TEXT + "\n\n### req-d4e5f6: Budget telemetry\n\nTelemetry text.\n",
      [duplicateAddition + "/spec.md"]: FILES[CHANGE]!,
      [duplicateAddition + "/spec.ts"]: FILES[META]!.replace("chg-k9m2p4", "chg-m2n3p4"),
    });
    expect(errorClass(() => showDoc(twice, "req-d4e5f6"))).toBe("conflict");
  });

  test("find ranks exact IDs/aliases ahead of mentions; all filters compose", () => {
    const docs = graph();
    for (const text of ["req-a1b2c3", "rfc-001"]) {
      const matches = findDocs(docs, { text }).matches;
      expect(matches[0]?.kind).toBe("requirement");
      expect(matches[0]?.file).toBe(LIVING);
      expect(matches.some((match) => match.file === GUIDE)).toBe(true);
    }
    const specs = findDocs(docs, { scope: "specs" }).matches.map((match) => match.file);
    expect(specs).toContain(OLD_SPEC);
    expect(specs).toContain(NEW_SPEC);
    expect(specs).toContain(CHANGE_DIR + "/evidence/note.md");
    expect(specs).not.toContain("specs/README.md");
    expect(findDocs(docs, { scope: "docs" }).matches.every((match) => match.kind === "doc")).toBe(
      true,
    );
    expect(findDocs(docs, { scope: "all" }).matches.length).toBe(docs.documents.size);
    expect(findDocs(docs, { kind: "adr" }).matches.map((match) => match.file)).toEqual([
      ADR,
      "specs/decisions/adr-a1b2c3x-unrelated.md",
    ]);
    expect(
      findDocs(docs, { kind: "change", status: "draft" }).matches.map((match) => match.file),
    ).toEqual([CHANGE_DIR + "/evidence/note.md", CHANGE]);
    expect(
      findDocs(docs, { status: "historical", areas: ["fresh", "user-guide"] }).matches.map(
        (match) => match.file,
      ),
    ).toEqual([GUIDE]);
    expect(findDocs(docs, { status: "deprecated" }).matches.map((match) => match.file)).toEqual([
      "docs/archive.md",
    ]);
    expect(
      findDocs(docs, { status: "current", kind: "living", areas: ["fresh", "legacy"] }).matches.map(
        (match) => match.file,
      ),
    ).toEqual([NEW_SPEC, OLD_SPEC]);
    expect(findDocs(docs, { scope: "specs", kind: "doc" }).matches).toEqual([]);
    expect(
      findDocs(docs, { unverified: true, areas: ["transport"] }).matches.map((match) => match.id),
    ).toEqual(["req-d4e5f6", "req-b2c3d4"]);
    expect(
      findDocs(docs, { unverified: true, kind: "living", text: "separate behavior" }).matches[0]
        ?.id,
    ).toBe("req-b2c3d4");
    expect(findDocs(docs, { unverified: true, text: "caps attempts" }).matches).toEqual([]);
  });

  test("find searches scoped AST text rather than raw Markdown, including requirement bodies", () => {
    const docs = graph();
    expect(
      findDocs(docs, { text: "ONBOARDING metadata", in: "frontmatter" }).matches.map((match) => [
        match.file,
        match.kind,
        match.startLine,
        match.endLine,
      ]),
    ).toEqual([[GUIDE, "frontmatter", 1, 7]]);
    expect(findDocs(docs, { text: "onboarding metadata", in: "body" }).matches).toEqual([]);
    expect(
      findDocs(docs, { text: "quoted note", in: "headings" }).matches.map((match) => match.title),
    ).toEqual(["Quoted note"]);
    expect(findDocs(docs, { text: "quoted note", in: "body" }).matches).toEqual([]);
    expect(
      findDocs(docs, { text: "fresh budget", in: "requirements" }).matches.map((match) => match.id),
    ).toEqual(["req-a1b2c3"]);
    expect(
      findDocs(docs, { text: "fresh budget", in: "body" }).matches.some(
        (match) => match.file === LIVING,
      ),
    ).toBe(true);
    expect(findDocs(docs, { text: "fresh budget", in: "headings" }).matches).toEqual([]);
    for (const text of ["FENCED-SECRET", "INDENTED-SECRET", "HTML-SECRET", "req-z9z9z9"])
      for (const region of [undefined, "headings", "requirements", "frontmatter", "body"] as const)
        expect(
          findDocs(docs, { text, ...(region === undefined ? {} : { in: region }) }).matches,
        ).toEqual([]);
  });

  test("refs group real Markdown, active deltas, metadata and verification edges", () => {
    const docs = graph();
    const req = refsForDoc(docs, "req-a1b2c3");
    expect(req.markdownLinks.map((link) => link.label)).toEqual(["requirement", "line"]);
    expect(
      req.activeChangeDeltas.map((delta) => [delta.changeId, delta.id, delta.operation]),
    ).toEqual([["chg-k9m2p4", "req-a1b2c3", "MODIFIED"]]);
    expect(req.specTargets).toEqual([
      { changeId: "chg-k9m2p4", file: META, relation: "target", target: LIVING },
    ]);
    expect(req.verifiedByAnchors.map(({ value, requirementId }) => [value, requirementId])).toEqual(
      [[`${TEST_PATH}::caps attempts`, "req-a1b2c3"]],
    );
    expect(req.coveredAreas).toEqual(["transport"]);
    expect(refsForDoc(docs, "RFC-001").markdownLinks).toEqual(req.markdownLinks);
    expect(refsForDoc(docs, LIVING + "#req-a1b2c3-rfc-001-bound-retries").markdownLinks).toEqual(
      req.markdownLinks,
    );
    const file = refsForDoc(docs, LIVING);
    expect(file.markdownLinks.map(({ label }) => label)).toEqual([
      "whole",
      "requirement",
      "line",
      "Transport",
    ]);
    expect(file.activeChangeDeltas.map((delta) => delta.id)).toEqual(["req-a1b2c3", "req-d4e5f6"]);
    expect(refsForDoc(docs, GUIDE + "#usage").markdownLinks.map(({ label }) => label)).toEqual([
      "guide",
    ]);
    const adr = refsForDoc(docs, "adr-a1b2c3");
    expect(adr.markdownLinks.map(({ label }) => label)).toEqual(["decision"]);
    expect(adr.specTargets).toEqual([
      { changeId: "chg-k9m2p4", file: META, relation: "ref", target: "adr-a1b2c3" },
    ]);
    expect(
      refsForDoc(docs, "docs/hash#file.md#target").markdownLinks.map(({ label }) => label),
    ).toEqual(["escaped path"]);
    const code = refsForDoc(docs, SRC_PATH);
    expect(code.markdownLinks.map(({ label }) => label)).toEqual(["implementation"]);
    expect(code.coveredAreas).toEqual(["transport"]);
    const testRefs = refsForDoc(docs, TEST_PATH);
    expect(testRefs.markdownLinks.map(({ label }) => label)).toEqual(["test"]);
    expect(testRefs.verifiedByAnchors.map((anchor) => anchor.path)).toEqual([CHANGE, LIVING]);
    expect(testRefs.activeChangeDeltas.map((delta) => delta.id)).toEqual(["req-a1b2c3"]);
    expect(testRefs.coveredAreas).toEqual(["transport"]);
    expect(errorClass(() => refsForDoc(docs, "missing.md"))).toBe("diagnostic");
  });
});
