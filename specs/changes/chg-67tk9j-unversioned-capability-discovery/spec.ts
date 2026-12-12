import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-67tk9j",
  title: "Unversioned capability discovery",
  kind: "feature",
  areas: ["cli", "core-scope", "plugins"],
  targets: [
    "specs/domains/cli-api.md",
    "specs/architecture/packaging-and-isolation.md",
    "specs/domains/plugins-and-ecosystem.md",
    "specs/architecture/product-scope.md",
  ],
  created: "2026-12-12T07:29:40.126Z",
});
