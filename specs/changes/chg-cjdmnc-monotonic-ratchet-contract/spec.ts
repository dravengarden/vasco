import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-cjdmnc",
  title: "Deterministic monotonic ratchets: DSL, snapshots, comparison and governed transitions",
  kind: "feature",
  areas: ["dsl", "cli", "spec-engine"],
  targets: [
    "specs/domains/dsl-contracts.md",
    "specs/domains/cli-api.md",
    "specs/domains/ratchets.md",
  ],
  created: "2026-12-14T10:05:00.796Z",
});
