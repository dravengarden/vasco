import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-7ta5xp",
  title: "Minimal top-level workspace layout, hidden .vasco internals, and AI-first context",
  kind: "architecture",
  areas: ["dsl", "workspace", "cli", "spec-engine", "plugins"],
  targets: [
    "specs/domains/dsl-contracts.md",
    "specs/domains/workspace-and-guards.md",
    "specs/domains/workspace-layout-and-context.md",
    "specs/domains/cli-api.md",
    "specs/domains/spec-engine/validation-and-barriers.md",
    "specs/domains/plugins-and-ecosystem.md",
  ],
  created: "2026-12-18T06:02:08.428Z",
  approved: {
    digest: "sha256:74fd0e0f9413bbed234f5d7ef56364accc07a1c179f8f5ddf3ec885bfad208b5",
    blob: "fb7b636366ec9417c9e63e4616ab51cca3560949",
    at: "2026-12-18T06:14:47.549Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
