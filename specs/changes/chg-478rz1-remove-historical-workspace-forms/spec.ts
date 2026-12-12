import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-478rz1",
  title: "Remove historical workspace forms and reject retired selectors",
  kind: "feature",
  areas: ["workspace", "cli", "plugins", "core-scope"],
  targets: ["specs/domains/workspace-and-guards.md", "specs/domains/cli-api.md"],
  created: "2026-12-11T23:54:55.544Z",
  approved: {
    digest: "sha256:85bcf3687db98c8a2347d14e379a29bbf53032764ec1661bf88c3541128a6ce0",
    blob: "313749fbaf9a6695490538e0fed6b78e9e50e87c",
    at: "2026-12-12T03:30:05.846Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
