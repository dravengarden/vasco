import { expect, test } from "bun:test";
import { greeting } from "../src/app.ts";

test("uses the supplied normalizer", () => {
  expect(greeting("  sample  ", (value) => value.trim())).toBe("Hello, sample!");
});
