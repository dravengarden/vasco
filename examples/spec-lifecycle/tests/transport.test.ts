import { expect, test } from "bun:test";
import { shouldRetry } from "../src/transport.ts";

test("does not retry success", () => {
  expect(shouldRetry(true, 2)).toBe(false);
});

test("honors the retry budget", () => {
  expect(shouldRetry(false, 0)).toBe(false);
  expect(shouldRetry(false, 1)).toBe(true);
});
