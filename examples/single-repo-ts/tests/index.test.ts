import { expect, test } from "bun:test";
import { increment } from "../src/index.ts";

test("increments an integer by one", () => {
  expect(increment(41)).toBe(42);
  expect(increment(-1)).toBe(0);
});
