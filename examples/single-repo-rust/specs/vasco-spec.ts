import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    core: {
      paths: ["src/**"],
      specs: ["specs/domains/core.md"],
      requireSpec: true,
    },
  },
});
