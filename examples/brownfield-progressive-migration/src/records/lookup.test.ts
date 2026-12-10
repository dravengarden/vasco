import { expect, test } from "bun:test";
import { lookup } from "./lookup.ts";

test("trims lookup keys", () => {
  expect(lookup({ sample: "value" }, " sample ")).toBe("value");
});
