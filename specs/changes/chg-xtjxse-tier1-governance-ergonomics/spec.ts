import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-xtjxse",
  title: "Tier-1 Large-Repo Governance & Ergonomics Improvements",
  kind: "feature",
  areas: ["cli", "dsl", "doc-graph", "spec-engine"],
  targets: [
    "specs/domains/cli-api-v3.md",
    "specs/domains/dsl-contracts.md",
    "specs/domains/doc-graph-and-writes.md",
    "specs/domains/spec-engine/core-and-lifecycle.md",
    "specs/domains/spec-engine/validation-and-barriers.md",
  ],
  created: "2026-12-10T07:46:06.039Z",
  approved: {
    digest: "sha256:2b3f6d477b1a2143ceea792d9e5c7a74c9dbcc42a9f2912a7e3fb1d43474d7b6",
    blob: "b60069f1e34711f46f137b6af393752bb838658c",
    at: "2026-12-10T07:56:10.399Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
