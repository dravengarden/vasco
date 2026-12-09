// Only Waves 1a/1b's explicitly declared additions are allowed. Adjust the expected
// observation, not the actual output: missing/reordered baseline entries,
// duplicate additions, unexpected new fields, and all other drift still fail.
import { record, type CliContract, type FrozenScenario } from "./contract-freeze-support.ts";

const ADDITIVE_FEATURES = ["cli-schema-v1", "doc-graph-v1"];
const ADDITIVE_COMMANDS = ["schema", "doc"];
const ADDITIVE_HELP_LINES = [
  "  schema        Inspect the machine-readable CLI command registry",
  "  doc           Explore repository Markdown and specification references",
];

export function frozenCliExpected(step: FrozenScenario["steps"][number]): CliContract {
  const { argv, expected } = step;
  if (argv[0] === "version" && "json" in expected.stdout) {
    const info = record(expected.stdout.json);
    if (!Array.isArray(info.features)) throw new Error("Expected frozen version features.");
    // The base build features are followed by the optional knowledge base
    // feature. Keep every frozen feature and its relative order.
    const optional = info.features.indexOf("examples-v1");
    const features = info.features.toSpliced(
      optional === -1 ? info.features.length : optional,
      0,
      ...ADDITIVE_FEATURES,
    );
    return { ...expected, stdout: { json: { ...info, features } } };
  }
  if (
    (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") &&
    "text" in expected.stdout
  ) {
    return {
      ...expected,
      stdout: {
        text: expected.stdout.text.replace(
          "\n\nGlobal flags:",
          `\n${ADDITIVE_HELP_LINES.join("\n")}\n\nGlobal flags:`,
        ),
      },
    };
  }
  if (
    expected.code === 2 &&
    expected.stderr.startsWith(
      "[UNKNOWN_COMMAND] <argv>#argv[0]\n  message:  Unknown `vasco` command.\n",
    )
  ) {
    return {
      ...expected,
      stderr: expected.stderr.replace(
        /^  expected: .+$/m,
        (line) => `${line} | ${ADDITIVE_COMMANDS.join(" | ")}`,
      ),
    };
  }
  return expected;
}
