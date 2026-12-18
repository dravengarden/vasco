import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  bloatLimits: { maxLines: 250, maxReqs: 20 },
  areas: {
    "core-scope": {
      paths: [
        "flake.nix",
        "nix/**",
        "vasco-kit.json",
        "bunfig.toml",
        "justfile",
        "scripts/**",
        ".github/workflows/**",
      ],
      specs: ["specs/architecture/", "specs/decisions/"],
      requireSpec: false,
    },
    dsl: {
      paths: ["src/dsl/**", "package.json"],
      specs: ["specs/domains/dsl-contracts.md"],
      requireSpec: true,
    },
    cli: {
      paths: ["src/main.ts", "src/cli/**"],
      specs: ["specs/domains/cli-api.md"],
      requireSpec: true,
    },
    workspace: {
      paths: ["src/core/**", "plugins/vasco-hooks/hooks/**"],
      specs: [
        "specs/domains/workspace-and-guards.md",
        "specs/domains/workspace-layout-and-context.md",
      ],
      requireSpec: true,
    },
    "spec-engine": {
      paths: ["src/spec/**"],
      specs: ["specs/domains/spec-engine/"],
      requireSpec: true,
    },
    "doc-graph": {
      paths: ["src/doc/**"],
      specs: ["specs/domains/doc-graph-and-writes.md"],
      requireSpec: true,
    },
    ratchet: {
      paths: ["src/ratchet/**"],
      specs: ["specs/domains/ratchets.md"],
      requireSpec: true,
    },
    plugins: {
      paths: [
        "plugins/vasco-core/**",
        "plugins/vasco-spec/**",
        "plugins/vasco-hooks/.claude-plugin/**",
        "plugins/vasco-hooks/.codex-plugin/**",
        "conventions/**",
        "examples/**",
        ".claude-plugin/**",
        ".agents/**",
      ],
      specs: ["specs/domains/plugins-and-ecosystem.md"],
      requireSpec: false,
    },
  },
});
