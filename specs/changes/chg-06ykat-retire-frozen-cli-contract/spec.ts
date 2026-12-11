import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-06ykat",
  title: "Retire the frozen CLI contract and legacy parser modes",
  kind: "feature",
  areas: ["cli", "spec-engine"],
  targets: ["specs/domains/cli-api.md", "specs/domains/spec-engine/core-and-lifecycle.md"],
  created: "2026-12-11T14:47:26.776Z",
  approved: {
    digest: "sha256:91446db847b5ac9023e5305dbcbcabf5a65174170e935c8682838e05bc092822",
    blob: "8b3b66719a19a650b9fdb9aac907f38f27f97fc8",
    at: "2026-12-11T14:53:40.281Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
