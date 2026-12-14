import { defineSpecChange } from "../../../src/dsl/spec-contracts.ts";

export default defineSpecChange({
  version: 1,
  id: "chg-fsj9dy",
  title: "Single current contract without compatibility layers",
  kind: "architecture",
  areas: ["core-scope", "cli", "workspace", "dsl", "doc-graph", "spec-engine", "plugins"],
  targets: ["specs/architecture/product-scope.md"],
  created: "2026-12-11T14:16:52.860Z",
  approved: {
    digest: "sha256:84bb667cb128b33a6f64f34cab281e10267bdfd26cc1f666299b671dad269169",
    blob: "b3a0647c3225b1b6f5e2738d1261c36b46c59ca4",
    at: "2026-12-11T14:45:07.766Z",
    by: "draven <dravengarden@gmail.com>",
  },
  amendments: [
    {
      reason: "Bind real verification anchors from closed child changes chg-06ykat, chg-478rz1 and chg-67tk9j before close",
      at: "2026-12-14T10:03:24.536Z",
      priorDigest: "sha256:84bb667cb128b33a6f64f34cab281e10267bdfd26cc1f666299b671dad269169",
    },
  ],
});
