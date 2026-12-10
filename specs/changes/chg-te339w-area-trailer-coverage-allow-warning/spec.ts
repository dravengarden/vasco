import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-te339w",
  title: "Range area coverage and explicit warning allowances",
  kind: "feature",
  areas: ["spec-engine", "cli"],
  targets: ["specs/domains/spec-engine/validation-and-barriers.md", "specs/domains/cli-api-v3.md"],
  created: "2026-12-10T02:53:02.795Z",
  approved: {
    digest: "sha256:333aaf17204b649f9ac6c28a9c50e2aabfb60c60e3ede79f72be19640359a7ce",
    blob: "ebcb55f28cd2c6b7c44a8ef9e2a54f10023eef0d",
    at: "2026-12-10T03:10:47.599Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
