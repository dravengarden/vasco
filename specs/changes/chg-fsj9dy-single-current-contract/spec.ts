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
    digest: "sha256:86c5c5f204054858065e2e746b8a01c9380acc44ca288936b3e51e38ee2ba72d",
    blob: "6cd74d953f2c39831b619348f4d1aacf347840fa",
    at: "2026-12-14T12:04:53.843Z",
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
