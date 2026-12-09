import { describe, expect, test } from "bun:test";
import { frozenCliExpected } from "./contract-freeze-match.ts";
import {
  captureAnchors,
  captureDigest,
  captureMarkdown,
  type AnchorCase,
  type DigestCase,
  type Frozen,
  type MarkdownCase,
} from "./contract-freeze-pure.ts";
import {
  cliContract,
  readFixture,
  withSandbox,
  type FrozenScenario,
} from "./contract-freeze-support.ts";

describe("frozen API v3 Markdown and hashing contract", () => {
  const fixtures = readFixture<{
    readonly documents: readonly Frozen<MarkdownCase>[];
    readonly digests: readonly Frozen<DigestCase>[];
  }>("markdown.json");
  for (const input of fixtures.documents) {
    test(input.name, () => {
      expect(captureMarkdown(input)).toEqual(input.expected);
    });
  }
  for (const input of fixtures.digests) {
    test(input.name, () => {
      expect(captureDigest(input)).toEqual(input.expected);
    });
  }
});

describe("frozen API v3 verification anchor resolution", () => {
  for (const input of readFixture<readonly Frozen<AnchorCase>[]>("anchors.json")) {
    test(input.name, () => {
      expect(captureAnchors(input)).toEqual(input.expected);
    });
  }
});

describe("frozen API v3 CLI invocations", () => {
  for (const scenario of readFixture<readonly FrozenScenario[]>("cli.json")) {
    test(scenario.name, () => {
      withSandbox(scenario, (sandbox) => {
        for (const step of scenario.steps) {
          const raw = sandbox.invoke(step);
          const actual = cliContract(raw, step, sandbox);
          try {
            expect(actual).toEqual(frozenCliExpected(step));
          } catch (error) {
            throw new Error(`Invocation: ${step.argv.join(" ")}\n${String(error)}`, {
              cause: error,
            });
          }
        }
      });
    });
  }
});
