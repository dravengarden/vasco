import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    app: {
      paths: ["src/**"],
      specs: ["specs/domains/app.md"],
      requireSpec: true,
    },
  },
});
