import { defineSpecChange } from "vasco/dsl";

export default defineSpecChange({
  version: 1,
  id: "chg-m3n4p5",
  title: "Check core interface compatibility",
  kind: "compatibility-check",
  areas: ["app"],
  targets: ["specs/domains/app.md"],
  refs: ["core:adr-a1b2c3", "workspace:chg-w1s2t3"],
  created: "2026-12-09T00:00:00Z",
});
