import { expect, test } from "bun:test";
import { status } from "../src/api.ts";

test("reports a healthy service", () => {
  expect(status().healthy).toBe(true);
});
