import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-06ykat",
  title: "Retire the frozen CLI contract and legacy parser modes",
  kind: "feature",
  areas: ["cli", "spec-engine"],
  targets: ["specs/domains/cli-api.md", "specs/domains/spec-engine/core-and-lifecycle.md"],
  created: "2026-12-11T14:47:26.776Z",
});
