import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  areas: {
    rust: {
      paths: ["packages/rust/**"],
      specs: ["specs/domains/nonnegative.md"],
      requireSpec: true,
    },
    typescript: {
      paths: ["packages/typescript/**"],
      specs: ["specs/domains/nonnegative.md"],
      requireSpec: true,
    },
    python: {
      paths: ["packages/python/**"],
      specs: ["specs/domains/nonnegative.md"],
      requireSpec: true,
    },
    go: {
      paths: ["packages/go/**"],
      specs: ["specs/domains/nonnegative.md"],
      requireSpec: true,
    },
    swift: {
      paths: ["packages/swift/**"],
      specs: ["specs/domains/nonnegative.md"],
      requireSpec: true,
    },
  },
});
