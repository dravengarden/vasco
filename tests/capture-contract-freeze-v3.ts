// Reproduce the golden observations from their literal fixture inputs.
// This tool is intentionally unavailable on a later implementation revision.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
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
  sourceRoot,
  withSandbox,
  type FrozenScenario,
} from "./contract-freeze-support.ts";

const BASE = "458b799883b0cf523981bcfe30696b9c4d419eb9";

function git(args: string[]) {
  return Bun.spawnSync(["git", "-C", sourceRoot, ...args]);
}

function capture<T>(inputs: readonly Frozen<T>[], observe: (input: T) => unknown): Frozen<T>[] {
  return inputs.map((input) => ({ ...input, expected: observe(input) }));
}

function captureCli(name: string): FrozenScenario[] {
  return readFixture<readonly FrozenScenario[]>(name).map((scenario) =>
    withSandbox(scenario, (sandbox) => ({
      ...scenario,
      steps: scenario.steps.map((step) => ({
        ...step,
        expected: cliContract(sandbox.invoke(step), step, sandbox),
      })),
    })),
  );
}

if (import.meta.main) {
  const head = git(["rev-parse", "HEAD"]);
  const unchanged = git(["diff", "--quiet", BASE, "--", "src/", "plugins/vasco-hooks/hooks/"]);
  if (head.exitCode !== 0 || head.stdout.toString().trim() !== BASE || unchanged.exitCode !== 0)
    throw new Error("Capture requires the unmodified pinned implementation.");
  if (Bun.version !== "1.4.5") throw new Error("Capture requires Bun 1.4.5.");
  const destination = process.argv[2];
  if (destination === undefined || process.argv.length !== 3)
    throw new Error("Usage: bun run tests/capture-contract-freeze-v3.ts <empty-output-dir>");
  const output = resolve(destination);
  mkdirSync(output, { recursive: true });
  const write = (name: string, value: unknown) => {
    // Never replace existing golden files or their checksum manifest.
    writeFileSync(join(output, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  };

  const markdown = readFixture<{
    readonly documents: readonly Frozen<MarkdownCase>[];
    readonly digests: readonly Frozen<DigestCase>[];
  }>("markdown.json");
  write("markdown.json", {
    documents: capture(markdown.documents, captureMarkdown),
    digests: capture(markdown.digests, captureDigest),
  });
  write(
    "anchors.json",
    capture(readFixture<readonly Frozen<AnchorCase>[]>("anchors.json"), captureAnchors),
  );
  write("cli.json", captureCli("cli.json"));
  write("wire.json", captureCli("wire.json"));
  console.log("Captured API v3 baseline observations in " + output);
}
