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
  approved: {
    digest: "sha256:00b5908194ba89e2e382398fed4af7c6c99ba971f08d4550b482c6f763434350",
    blob: "f6b5deb6b650dc3c532096db093222aa5aad1de1",
    at: "2026-12-12T13:04:58.070Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
