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
});
