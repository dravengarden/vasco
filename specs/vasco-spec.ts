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
      paths: [
        "src/main.ts",
        "src/cli/**",
        "tests/fixtures/contract-freeze-v3/**",
        "tests/capture-contract-freeze-v3.ts",
      ],
      specs: ["specs/domains/cli-api-v3.md"],
      requireSpec: true,
    },
    workspace: {
      paths: ["src/core/**", "src/legacy/**", "plugins/vasco-hooks/hooks/**"],
      specs: ["specs/domains/workspace-and-guards.md"],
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
