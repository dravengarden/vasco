import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    "service-a": {
      paths: ["packages/service-a/**"],
      specs: ["specs/domains/service-a.md"],
      requireSpec: true,
    },
    "tool-b": {
      paths: ["packages/tool-b/**"],
      specs: [],
      requireSpec: false,
    },
  },
});
