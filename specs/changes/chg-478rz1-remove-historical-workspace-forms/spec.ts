import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-478rz1",
  title: "Remove historical workspace forms and reject retired selectors",
  kind: "feature",
  areas: ["workspace", "cli", "plugins", "core-scope"],
  targets: ["specs/domains/workspace-and-guards.md", "specs/domains/cli-api.md"],
  created: "2026-12-11T23:54:55.544Z",
});
