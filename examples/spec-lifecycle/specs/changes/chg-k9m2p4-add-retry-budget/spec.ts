import { defineSpecChange } from "vasco/dsl";

export default defineSpecChange({
  version: 1,
  id: "chg-k9m2p4",
  title: "Add retry budget",
  kind: "feature",
  areas: ["transport"],
  targets: ["specs/architecture/transport.md", "specs/domains/retries.md"],
  refs: ["adr-a1b2c3"],
  created: "2026-12-09T00:00:00Z",
});
