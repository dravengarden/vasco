import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  kinds: {
    "compatibility-check": {
      template: "specs/templates/compatibility-check.md",
      requireApproval: false,
    },
  },
  areas: {
    core: {
      paths: ["src/**"],
      specs: ["specs/domains/core.md"],
      requireSpec: true,
    },
  },
});
