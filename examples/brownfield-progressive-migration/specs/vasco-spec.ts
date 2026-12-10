import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    records: {
      paths: ["src/records/**"],
      specs: ["specs/domains/records/"],
      requireSpec: true,
    },
    reporting: {
      paths: ["src/reporting/**"],
      specs: [],
      requireSpec: false,
    },
  },
});
