import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    transport: {
      paths: ["src/**", "tests/**"],
      specs: ["specs/architecture/transport.md", "specs/domains/retries.md"],
      requireSpec: true,
    },
  },
});
