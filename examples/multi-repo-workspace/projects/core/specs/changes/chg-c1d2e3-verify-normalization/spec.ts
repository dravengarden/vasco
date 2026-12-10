import { defineSpecChange } from "vasco/dsl";

export default defineSpecChange({
  version: 1,
  id: "chg-c1d2e3",
  title: "Verify normalization",
  kind: "compatibility-check",
  areas: ["core"],
  targets: ["specs/domains/core.md"],
  refs: ["workspace:chg-w1s2t3"],
  created: "2026-12-09T00:00:00Z",
});
