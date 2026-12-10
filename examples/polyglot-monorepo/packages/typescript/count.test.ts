import { expect, test } from "bun:test";
import { nonnegative } from "./count.ts";

test("clamps counts", () => {
  expect([-2, 0, 5].map(nonnegative)).toEqual([0, 0, 5]);
});
