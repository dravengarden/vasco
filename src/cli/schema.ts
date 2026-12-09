import process from "node:process";
import { createDiagnostic } from "../dsl/index.ts";
import { printDiagnostics, printJson } from "./output.ts";
import {
  acceptsPositionals,
  commandUsage,
  describeCli,
  describeTarget,
  type CliSchema,
  type CommandFlagSpec,
  type CommandInvocation,
  type CommandSchema,
} from "./registry.ts";

function flagDescription(flag: CommandFlagSpec): string {
  const names = [`--${flag.name}`, ...(flag.aliases ?? [])].join(", ");
  const details = [
    flag.type,
    flag.required ? "required" : "optional",
    ...(flag.default === undefined ? [] : [`default: ${JSON.stringify(flag.default)}`]),
    ...(flag.choices === undefined
      ? []
      : [`values: ${flag.choices.map((value) => JSON.stringify(value)).join(" | ")}`]),
  ];
  return `  ${names}  ${flag.description} (${details.join("; ")})`;
}

function exitCodeDescriptions(exitCodes: CommandSchema["exitCodes"]): string[] {
  return Object.entries(exitCodes).map(([code, meaning]) => `  ${code}  ${meaning}`);
}

function commandOutline(command: CommandSchema, prefix = ""): string[] {
  const name = prefix ? `${prefix} ${command.name}` : command.name;
  return [
    `  ${name}  ${command.summary} (mutates: ${command.mutates}; confirmation: ${command.confirmation})`,
    ...(command.subcommands?.flatMap((sub) => commandOutline(sub, name)) ?? []),
  ];
}

function renderHuman(schema: CliSchema | CommandSchema): string {
  if ("commands" in schema) {
    return [
      `Vasco CLI schema (API ${schema.api_version})`,
      `Features: ${schema.features.join(", ")}`,
      "",
      "Global flags:",
      ...schema.global_flags.map(flagDescription),
      "",
      "Exit codes:",
      ...exitCodeDescriptions(schema.exit_codes),
      "",
      "Commands:",
      ...schema.commands.flatMap((command) => commandOutline(command)),
      "",
      "Run vasco schema <cmd> [sub] --format=human for details.",
      "",
    ].join("\n");
  }
  return [
    schema.summary,
    `Usage: ${schema.usage}`,
    `mutates: ${schema.mutates}; confirmation: ${schema.confirmation}`,
    ...(schema.help === "ignored" ? ["Legacy --help is ignored by this command."] : []),
    ...(schema.notes === undefined ? [] : [schema.notes]),
    "",
    "Arguments:",
    ...(schema.args.length === 0
      ? ["  (none)"]
      : schema.args.map(
          (arg) =>
            `  ${arg.name}  ${arg.description} (${arg.required ? "required" : "optional"}${arg.variadic ? "; repeatable" : ""})`,
        )),
    "",
    "Flags:",
    ...(schema.flags.length === 0 ? ["  (none)"] : schema.flags.map(flagDescription)),
    "",
    "Exit codes:",
    ...exitCodeDescriptions(schema.exitCodes),
    ...(schema.subcommands === undefined
      ? []
      : [
          "",
          "Subcommands:",
          ...schema.subcommands.flatMap((sub) => commandOutline(sub, schema.name)),
        ]),
    "",
  ].join("\n");
}

/** Introspection never loads a workspace or invokes the target command. */
export function runSchema(
  { command, parsed }: CommandInvocation,
  apiVersion: number,
  features: readonly string[],
): number {
  const format = parsed.strings.format;
  const choices = command.flags.find((flag) => flag.name === "format")?.choices ?? [];
  if (!choices.some((choice) => choice === format)) {
    printDiagnostics(
      [
        createDiagnostic({
          code: "INVALID_FORMAT",
          file: "<argv>",
          field: "--format",
          message: "Invalid output format for `vasco schema`.",
          got: format ?? "",
          expected: choices.join(" | "),
          fix: "Run `vasco schema --help`.",
        }),
      ],
      "table",
    );
    return 2;
  }
  if (!acceptsPositionals(command, parsed.positionals)) {
    printDiagnostics(
      [
        createDiagnostic({
          code: "INVALID_POSITIONAL_ARGS",
          file: "<argv>",
          field: "positionals",
          message: "Incorrect number of positional arguments.",
          got: `${parsed.positionals.length} positional arg(s)`,
          expected: commandUsage(command),
          fix: "Run `vasco schema --help`.",
        }),
      ],
      "table",
    );
    return 2;
  }
  const [name, sub] = parsed.positionals;
  let schema: CliSchema | CommandSchema;
  if (name === undefined) {
    schema = describeCli(apiVersion, features);
  } else {
    const target = describeTarget(name, sub);
    if (!target.ok) {
      printDiagnostics([target.diagnostic], "table");
      return 2;
    }
    schema = target.schema;
  }
  if (format === "human") process.stdout.write(renderHuman(schema));
  else printJson(schema);
  return 0;
}
