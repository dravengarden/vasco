import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-41a4vt",
  title: "cross repo spec tracking",
  kind: "feature",
  areas: ["spec-engine", "cli", "plugins"],
  targets: [
    "specs/domains/spec-engine/validation-and-barriers.md",
    "specs/domains/spec-engine/core-and-lifecycle.md",
    "specs/domains/cli-api-v3.md",
    "specs/domains/plugins-and-ecosystem.md",
  ],
  created: "2026-12-10T05:08:58.515Z",
});
