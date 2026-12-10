// Only Waves 1a/1b/2/3's explicitly declared additions are allowed. Adjust the expected
// observation, not the actual output: missing/reordered baseline entries,
// duplicate additions, unexpected new fields, and all other drift still fail.
import { record, type CliContract, type FrozenScenario } from "./contract-freeze-support.ts";

const ADDITIVE_FEATURES = ["cli-schema-v1", "doc-graph-v1", "doc-index-v1", "check-fix-v1"];
const ADDITIVE_COMMANDS = ["schema", "doc", "check", "fix"];
const ADDITIVE_HELP_LINES = [
  "  schema        Inspect the machine-readable CLI command registry",
  "  doc           Explore repository Markdown and specification references",
  "  check         Check specification and documentation hygiene across the repository",
  "  fix           Refresh managed documentation indexes and normalize safe Markdown whitespace",
];
const SPEC_CHECK_USAGE =
  "vasco spec check [--base=<ref>] [--strict] [--fix-anchors] [--json | --format=json|table] [--include-text]";
const CHECK_ANCHORS_USAGE =
  "  vasco spec check-anchors [<anchor...>] [--format=human|json] [--all]\n";
const REQUIRE_SPECS_HELP =
  "  --require-specs  Require a specs/ directory even without tracked specs in the baseline\n";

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
  if (argv[0] === "spec") {
    const statusUsage =
      "vasco spec status [--base=<ref>] [--json | --format=json|table] [--include-text]";
    const closeUsage = "vasco spec close <chg-id> [--apply] [--json | --format=json|table]";
    const workspaceUsage = " [--workspace <dir>]";
    const workspaceHelp = "  --workspace  Read-only workspace reference lookup root\n";
    const closeHelp = "  --allow-open-refs  Allow closing with open cross-repo child refs\n";
    if ("text" in expected.stdout) {
      let text = expected.stdout.text;
      if (argv[1] === "--help")
        text =
          text
            .replace(statusUsage + "\n", statusUsage + workspaceUsage + "\n")
            .replace(closeUsage + "\n", closeUsage + workspaceUsage + " [--allow-open-refs]\n")
            .replace(
              SPEC_CHECK_USAGE + "\n",
              SPEC_CHECK_USAGE +
                " [--require-specs]" +
                workspaceUsage +
                " [--allow-warning=<CODE>]...\n",
            ) + CHECK_ANCHORS_USAGE;
      else if (argv[2] === "--help") {
        if (argv[1] === "status")
          text =
            text.replace(statusUsage + "\n", statusUsage + workspaceUsage + "\n") + workspaceHelp;
        if (argv[1] === "close")
          text =
            text.replace(
              closeUsage + "\n",
              closeUsage + workspaceUsage + " [--allow-open-refs]\n",
            ) +
            workspaceHelp +
            closeHelp;
        if (argv[1] === "check")
          text =
            text.replace(
              SPEC_CHECK_USAGE + "\n",
              SPEC_CHECK_USAGE +
                " [--require-specs]" +
                workspaceUsage +
                " [--allow-warning=<CODE>]...\n",
            ) +
            REQUIRE_SPECS_HELP +
            workspaceHelp +
            "  --allow-warning  Repeatable warning code to exempt from --strict (one uppercase code per flag)\n";
      }
      if (text !== expected.stdout.text) return { ...expected, stdout: { text } };
    }
    if (expected.code === 2) {
      let stderr = expected.stderr;
      if (argv[1] === "close") {
        stderr = stderr
          .replace(
            "  expected: --apply, --json, --format\n",
            "  expected: --apply, --json, --format, --workspace, --allow-open-refs\n",
          )
          .replace(
            "Use `" + closeUsage + "`.",
            "Use `" + closeUsage + workspaceUsage + " [--allow-open-refs]`.",
          );
      }
      if (argv[1] === "status")
        stderr = stderr.replace(
          "  expected: --base, --json, --format, --include-text\n",
          "  expected: --base, --json, --format, --include-text, --workspace\n",
        );
      if (argv[1] === "check")
        stderr = stderr.replace(
          "  expected: --base, --strict, --fix-anchors, --json, --format, --include-text\n",
          "  expected: --base, --strict, --fix-anchors, --json, --format, --include-text, --require-specs, --workspace, --allow-warning\n",
        );
      return { ...expected, stderr };
    }
  }
  return expected;
}
