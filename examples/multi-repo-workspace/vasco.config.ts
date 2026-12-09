import { defineWorkspace } from "./schema/vasco-dsl/contracts.ts";

export default defineWorkspace({
  version: 1,
  name: "example-workspace",
  runtimes: ["codex", "claude"],
});
