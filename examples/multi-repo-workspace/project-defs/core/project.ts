import { defineProject } from "../../schema/vasco-dsl/contracts.ts";

export const project = defineProject({
  kind: "external",
  repo: "https://example.invalid/core.git",
  defaultBranch: "main",
});
