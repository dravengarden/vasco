// Zero-dependency strict CLI argument parser with argv-indexed, AI-self-repairing
// diagnostics and `didYouMean` suggestions.

import { createDiagnostic, didYouMean, type Diagnostic } from "../dsl/index.ts";

export interface FlagSpec {
  readonly name: string;
  readonly type: "boolean" | "string" | "string-list";
  readonly default?: boolean | string;
  readonly description: string;
}

// Help is implicit in parseFlags; expose its declaration to the CLI registry.
export const HELP_FLAG = {
  name: "help",
  type: "boolean",
  aliases: ["-h"],
  description: "Show help",
} as const satisfies FlagSpec & { readonly aliases: readonly string[] };

export function isHelpFlag(arg: string): boolean {
  return arg === `--${HELP_FLAG.name}` || HELP_FLAG.aliases.some((alias) => alias === arg);
}

export interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly explicitBooleans: ReadonlySet<string>;
  readonly booleans: Readonly<Record<string, boolean>>;
  readonly strings: Readonly<Record<string, string>>;
  readonly lists: Readonly<Record<string, readonly string[]>>;
  readonly helpRequested: boolean;
}

export type ParseArgsResult =
  | { readonly ok: true; readonly parsed: ParsedArgs }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** Parse argv against a closed set of declared flags (supporting `--flag=val`, `--flag val`, `--no-flag`, repeatable lists). */
export function parseFlags(
  argv: readonly string[],
  specs: readonly FlagSpec[],
  commandLabel: string,
): ParseArgsResult {
  const byName = new Map<string, FlagSpec>();
  const allowedNames: string[] = [];
  const explicitBooleans = new Set<string>();
  const booleans: Record<string, boolean> = {};
  const strings: Record<string, string> = {};
  const lists: Record<string, string[]> = {};

  for (const s of specs) {
    byName.set(s.name, s);
    allowedNames.push(`--${s.name}`);
    if (s.type === "boolean") booleans[s.name] = s.default === true;
    else if (s.type === "string" && typeof s.default === "string") strings[s.name] = s.default;
    else if (s.type === "string-list") lists[s.name] = [];
  }

  const positionals: string[] = [];
  const diagnostics: Diagnostic[] = [];
  let helpRequested = false;
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && isHelpFlag(arg)) {
      helpRequested = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      const rawName = eqIdx === -1 ? body : body.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? undefined : body.slice(eqIdx + 1);

      // Handle `--no-<bool>` form
      if (rawName.startsWith("no-") && !byName.has(rawName)) {
        const posName = rawName.slice(3);
        const spec = byName.get(posName);
        if (spec !== undefined && spec.type === "boolean") {
          explicitBooleans.add(posName);
          booleans[posName] = false;
          continue;
        }
      }

      const spec = byName.get(rawName);
      if (spec === undefined) {
        const suggestion = didYouMean(`--${rawName}`, allowedNames);
        diagnostics.push(
          createDiagnostic({
            code: "UNKNOWN_FLAG",
            file: "<argv>",
            field: `argv[${i}]`,
            message: `Unknown flag for \`${commandLabel}\`.`,
            got: `--${rawName}`,
            expected: allowedNames.length > 0 ? allowedNames.join(", ") : "no flags",
            ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
            fix:
              suggestion !== undefined
                ? `Did you mean \`${suggestion}\`? Run \`${commandLabel} --help\` for all flags.`
                : `Remove \`--${rawName}\` or run \`${commandLabel} --help\`.`,
          }),
        );
        continue;
      }

      if (spec.type === "boolean") {
        explicitBooleans.add(spec.name);
        if (inlineVal === undefined) {
          booleans[spec.name] = true;
        } else if (inlineVal === "true" || inlineVal === "1") {
          booleans[spec.name] = true;
        } else if (inlineVal === "false" || inlineVal === "0") {
          booleans[spec.name] = false;
        } else {
          diagnostics.push(
            createDiagnostic({
              code: "INVALID_BOOLEAN_FLAG",
              file: "<argv>",
              field: `argv[${i}]`,
              message: `Invalid boolean value for \`--${spec.name}\`.`,
              got: inlineVal,
              expected: "true | false",
              fix: `Pass \`--${spec.name}=true\` or \`--${spec.name}=false\`.`,
            }),
          );
        }
        continue;
      }

      let val: string | undefined = inlineVal;
      if (val === undefined) {
        if (i + 1 >= argv.length || (spec.name === "workspace" && argv[i + 1]?.startsWith("--"))) {
          diagnostics.push(
            createDiagnostic({
              code: "MISSING_FLAG_VALUE",
              file: "<argv>",
              field: `argv[${i}]`,
              message: `Flag \`--${spec.name}\` requires a value.`,
              fix: `Pass \`--${spec.name}=<value>\`.`,
            }),
          );
          continue;
        }
        i++;
        val = argv[i] ?? "";
      }

      if (spec.name === "workspace" && !val.trim()) {
        diagnostics.push(
          createDiagnostic({
            code: "MISSING_FLAG_VALUE",
            file: "<argv>",
            field: `argv[${i}]`,
            message: "Flag `--workspace` requires a nonempty directory.",
            fix: "Pass `--workspace=<dir>`.",
          }),
        );
        continue;
      }
      if (spec.type === "string") {
        strings[spec.name] = val;
      } else {
        // Support comma-separated values for `--only=a,b` AND repeatable flags (`--prune-ignored-path`)
        const bucket = lists[spec.name] ?? [];
        if (spec.name === "only" || spec.name === "projects") {
          for (const part of val.split(",")) {
            const trimmed = part.trim();
            if (trimmed.length > 0) bucket.push(trimmed);
          }
        } else {
          bucket.push(val);
        }
        lists[spec.name] = bucket;
      }
      continue;
    }

    positionals.push(arg);
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }
  return {
    ok: true,
    parsed: {
      positionals,
      booleans,
      explicitBooleans,
      strings,
      lists,
      helpRequested,
    },
  };
}
