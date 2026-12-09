// A portable repository fixture shared by pure graph tests and process tests.
// Its quoted heading and separator blanks make the independent DocGraph
// section spans intentionally different from the frozen requirement spans.
import { canonicalRequirementHash } from "../src/spec/digest.ts";
import { parseSpecMarkdown } from "../src/spec/markdown.ts";

export const LIVING = "specs/domains/transport.md";
export const ADR = "specs/decisions/adr-a1b2c3-static-retries.md";
export const CHANGE_DIR = "specs/changes/chg-k9m2p4-add-budget";
export const CHANGE = CHANGE_DIR + "/spec.md";
export const META = CHANGE_DIR + "/spec.ts";
export const TEST_PATH = "tests/transport.test.ts";
export const SRC_PATH = "src/transport.ts";
export const GUIDE = "docs/guide (one).md";
export const OLD_SPEC = "docs/old-contract.md";
export const NEW_SPEC = "docs/new-contract.md";

export const LIVING_TEXT = [
  "---",
  "description: Transport behavior",
  "status: current",
  "category: contract",
  "---",
  "# Transport",
  "",
  "### req-a1b2c3 (RFC-001): Bound retries",
  "",
  "A fresh budget caps attempts.",
  "#### Details",
  "This is evidence context.",
  "- Verified-by: `test:tests/transport.test.ts::caps attempts`",
  "",
  "> ### Quoted note",
  "> Details in the [guide](../../docs/guide%20(one).md#usage).",
  "",
  "### req-b2c3d4: No implicit retry",
  "",
  "A separate behavior without an anchor.",
  "",
  "````markdown",
  "### req-z9z9z9: FENCED-SECRET",
  "[fake](../../src/transport.ts)",
  "````",
  "",
  "## Next",
  "A closing section.",
].join("\r\n"); // no final newline; show must preserve CRLF and EOF
export const REQUIREMENT = parseSpecMarkdown(LIVING, LIVING_TEXT, "living").requirements[0]!;

export const OLD_CONFIG = `import { defineSpecConfig } from "vasco/dsl";
export default defineSpecConfig({
  version: 1,
  areas: {
    transport: { paths: ["src/**", "tests/**"], specs: ["${LIVING}"] },
    legacy: { paths: ["legacy/**"], specs: ["${OLD_SPEC}"] },
  },
});
`;
export const WORKING_CONFIG = `import { defineSpecConfig } from "vasco/dsl";
export default defineSpecConfig({
  version: 1,
  areas: {
    transport: { paths: ["src/**", "tests/**"], specs: ["${LIVING}"] },
    fresh: { paths: ["fresh/**"], specs: ["${NEW_SPEC}"] },
  },
});
`;

export const FILES: Record<string, string> = {
  "README.md": "# Repository\n",
  "specs/vasco-spec.ts": WORKING_CONFIG,
  "specs/README.md": "# Specs map\n\n[Transport](domains/transport.md)\n",
  [LIVING]: LIVING_TEXT,
  [ADR]: "---\nstatus: current\n---\n# Static retry decisions\n\nA durable decision.\n",
  "specs/decisions/adr-a1b2c3x-unrelated.md": "# Different ID\n",
  [CHANGE]:
    [
      "# Proposed budget",
      "",
      "### MODIFIED req-a1b2c3 @ sha256:" +
        canonicalRequirementHash(REQUIREMENT.markdown) +
        ": Cap retry budget",
      "",
      "New behavior.",
      "- Verified-by: `test:tests/transport.test.ts::caps attempts`",
      "",
      "### ADDED req-d4e5f6: Budget telemetry",
      "",
      "Telemetry text.",
    ].join("\n") + "\n",
  [META]: `import { defineSpecChange } from "vasco/dsl";
export default defineSpecChange({
  version: 1,
  id: "chg-k9m2p4",
  title: "Add budget",
  kind: "feature",
  areas: ["transport"],
  targets: ["${LIVING}"],
  refs: ["adr-a1b2c3"],
  created: "2026-01-02T03:04:05Z",
});
`,
  [CHANGE_DIR + "/evidence/note.md"]: "# Evidence\n\nNotes about the proposal.\n",
  [GUIDE]:
    [
      "---",
      "title: Reader guide",
      "description: Onboarding metadata unique",
      "status: historical",
      "category: tutorial",
      "areas: [transport, user-guide]",
      "---",
      "# Overview",
      "",
      "A casual RFC-001 reference and req-a1b2c3 mention.",
      "",
      "## Usage",
      '<a id="custom"></a>',
      "",
      "[whole](../specs/domains/transport.md)",
      "[requirement](../specs/domains/transport.md#req-a1b2c3-rfc-001-bound-retries)",
      "[line](../specs/domains/transport.md#L10-L13)",
      "[decision][adr]",
      "> [!NOTE]",
      '> [test](../tests/transport.test.ts "test title")',
      "",
      "[implementation](/src/transport.ts)",
      "[escaped path](hash%23file.md#target)",
      "[external](https://example.invalid/specs/domains/transport.md)",
      "",
      "[adr]: ../specs/decisions/adr-a1b2c3-static-retries.md",
      "",
      "```md",
      "[fake](../specs/domains/transport.md)",
      "FENCED-SECRET",
      "```",
      "",
      "    INDENTED-SECRET [fake](../tests/transport.test.ts)",
      "",
      "<div>",
      "HTML-SECRET [fake](../src/transport.ts)",
      "</div>",
      "",
      "``[fake](../specs/domains/transport.md)``",
    ].join("\n") + "\n",
  "docs/archive.md":
    "---\nstatus: deprecated\narea: transport\n---\n# Old guide\n\nreq-a1b2c3 is mentioned in prose.\n",
  "docs/draft.md": "---\nstatus: draft\narea: other\n---\n# Draft\n",
  "docs/hash#file.md": "# Target\n",
  [OLD_SPEC]: "# Legacy contract\n\n### req-e5f6g7: Protected by HEAD\n\nOld behavior.\n",
  [NEW_SPEC]: "# New contract\n\n### req-f6g7h8: Protected by working config\n\nFresh behavior.\n",
  [SRC_PATH]: "export const budget = 2;\n",
  [TEST_PATH]: 'import { test } from "bun:test";\ntest("caps attempts", () => {});\n',
};
