import { defineWorkspace } from "vasco/dsl";

export default defineWorkspace({
  version: 1,
  name: "workspace",
  runtimes: ["codex", "claude"],
  projects: {
    app: {
      source: "clone",
      repo: "https://example.invalid/org/app.git",
      description: "Example application consuming the core normalization interface.",
    },
    core: {
      source: "clone",
      repo: "https://example.invalid/org/core.git",
      description: "Example core library defining shared normalization contracts.",
    },
  },
});
