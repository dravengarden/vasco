import { expect, test } from "bun:test";
import { normalizeName } from "../src/core.ts";

test("trims surrounding whitespace", () => {
  expect(normalizeName("  sample  ")).toBe("sample");
});
