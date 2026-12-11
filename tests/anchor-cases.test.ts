import { describe, expect, test } from "bun:test";
import { readFixture } from "./cli-sandbox.ts";
import { captureAnchors, type AnchorCase, type Recorded } from "./spec-observations.ts";

describe("verification anchor resolution cases", () => {
  for (const input of readFixture<readonly Recorded<AnchorCase>[]>("anchor-cases.json")) {
    test(input.name, () => {
      expect(captureAnchors(input)).toEqual(input.expected);
    });
  }
});
