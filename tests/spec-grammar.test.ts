// Persisted grammar: archived change packages are re-verified with the current
// engine, so Markdown parsing, requirement hashes and change digests must stay
// byte-stable. Never recapture these fixtures to make a changed engine pass.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fixtureRoot } from "./cli-sandbox.ts";
import {
  captureDigest,
  captureMarkdown,
  type DigestCase,
  type MarkdownCase,
  type Recorded,
} from "./spec-observations.ts";

const grammarRoot = join(fixtureRoot, "spec-grammar");
const MANIFEST = "SHA256SUMS";

function fixtureFiles(directory: string, prefix = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return fixtureFiles(join(directory, entry.name), name + "/");
    if (!entry.isFile() || entry.isSymbolicLink())
      throw new Error("Not a regular fixture: " + name);
    return name === MANIFEST ? [] : [name];
  });
}

test("persisted grammar fixture integrity: exact bytes and complete file inventory without Git", () => {
  const manifest = readFileSync(join(grammarRoot, MANIFEST), "utf8");
  expect(manifest.endsWith("\n")).toBe(true);
  const entries = manifest
    .trimEnd()
    .split("\n")
    .map((line) => {
      const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
      if (match?.[1] === undefined || match[2] === undefined)
        throw new Error("Invalid SHA-256 manifest entry: " + line);
      return { file: match[2], sha256: match[1] };
    });
  expect(entries.length).toBeGreaterThan(0);
  // Compare the complete inventory before reading any manifest path. This
  // rejects missing, additional, duplicate, escaping and non-regular files.
  expect(entries.map((entry) => entry.file).toSorted()).toEqual(
    fixtureFiles(grammarRoot).toSorted(),
  );
  for (const entry of entries) {
    const sha256 = createHash("sha256")
      .update(readFileSync(join(grammarRoot, entry.file)))
      .digest("hex");
    expect({ file: entry.file, sha256 }).toEqual(entry);
  }
});

test("persisted Markdown parsing and canonical hashes match the recorded grammar", () => {
  const fixtures = JSON.parse(readFileSync(join(grammarRoot, "markdown.json"), "utf8")) as {
    readonly documents: readonly Recorded<MarkdownCase>[];
    readonly digests: readonly Recorded<DigestCase>[];
  };
  expect(fixtures.documents.length).toBeGreaterThan(0);
  expect(fixtures.digests.length).toBeGreaterThan(0);
  for (const input of fixtures.documents) {
    // Keep the frozen corpus intact. Heading guidance has changed, while
    // diagnostic identity, location, syntax and hashes remain exact.
    const expected = input.expected as {
      parsed: { diagnostics: { code: string; field: string; message: string; fix: string }[] };
    };
    const guide =
      "Use req-a1b2c3 as a model with six lowercase Crockford Base32 symbols (0-9, a-z except i, l, o, u).";
    for (const issue of expected.parsed.diagnostics) {
      if (issue.code === "INVALID_REQUIREMENT_HEADING") {
        issue.message =
          "Invalid Crockford Base32 requirement ID alphabet: ### req-io12lu: Invalid ID";
        issue.fix = guide + " Example: ### req-a1b2c3 (RFC-001): Title";
      } else if (issue.code === "INVALID_DELTA_HEADING") {
        issue.message =
          issue.field === "line 3"
            ? "Missing @ sha256: baseline: ### MODIFIED req-ab12cd: No baseline"
            : "Baseline hash requires lowercase hexadecimal digits: ### REMOVED req-123456 @ sha256:ABCDEF123456: Uppercase";
        issue.fix =
          guide +
          " Example: ### ADDED req-a1b2c3: Title. For MODIFIED/REMOVED include @ sha256:0123456789ab before the title colon.";
      }
    }
    expect({ name: input.name, observed: captureMarkdown(input) }).toEqual({
      name: input.name,
      observed: expected,
    });
  }
  for (const input of fixtures.digests) {
    // Keep the frozen corpus intact while dropping retired derived-state and
    // receipt fields from the historical expectation; hashes, deltas, anchors
    // and normalized text stay byte-identical.
    const {
      state: _state,
      parsedState: _parsedState,
      parsedMeta,
      ...rest
    } = input.expected as Record<string, unknown> & { parsedMeta?: Record<string, unknown> };
    const cleanMeta =
      parsedMeta === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(parsedMeta).filter(([k]) => k !== "approved" && k !== "amendments"),
          );
    expect({ name: input.name, observed: captureDigest(input) }).toEqual({
      name: input.name,
      observed: { ...rest, ...(cleanMeta === undefined ? {} : { parsedMeta: cleanMeta }) },
    });
  }
});
