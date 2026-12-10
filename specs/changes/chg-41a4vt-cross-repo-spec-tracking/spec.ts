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
  approved: {
    digest: "sha256:a445772201bc3e4c77cfa1e3ddd356f099b988c174b29be4fa1086dd9cf10c3e",
    blob: "5c2af9c60c048136fa406a989e99c0dbee10fb7b",
    at: "2026-12-10T07:29:50.491Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
