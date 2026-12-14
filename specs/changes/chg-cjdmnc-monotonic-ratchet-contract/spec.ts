import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-cjdmnc",
  title: "Deterministic monotonic ratchets: DSL, snapshots, comparison and governed transitions",
  kind: "feature",
  areas: ["dsl", "cli", "spec-engine"],
  targets: [
    "specs/domains/dsl-contracts.md",
    "specs/domains/cli-api.md",
    "specs/domains/ratchets.md",
  ],
  created: "2026-12-14T10:05:00.796Z",
  approved: {
    digest: "sha256:9b127c8221284ffe67f9df22eca95a490d2760b7669e72bb34c2f27e6f1d9bf0",
    blob: "12f561cf2324e7a59d2081442c3f8477b6aa5b41",
    at: "2026-12-14T12:06:55.072Z",
    by: "draven <dravengarden@gmail.com>",
  },
});
