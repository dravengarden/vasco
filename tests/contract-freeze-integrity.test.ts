import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fixtureRoot } from "./contract-freeze-support.ts";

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

test("API v3 fixture integrity: exact bytes and complete file inventory without Git", () => {
  const manifest = readFileSync(join(fixtureRoot, MANIFEST), "utf8");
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
    fixtureFiles(fixtureRoot).toSorted(),
  );
  for (const entry of entries) {
    const sha256 = createHash("sha256")
      .update(readFileSync(join(fixtureRoot, entry.file)))
      .digest("hex");
    expect({ file: entry.file, sha256 }).toEqual(entry);
  }
});
