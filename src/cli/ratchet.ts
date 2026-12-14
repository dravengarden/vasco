// CLI handler for `vasco ratchet {snapshot, check, tighten, approve}`.

import { resolve } from "node:path";
import process from "node:process";
import { createDiagnostic, type Diagnostic } from "../dsl/diagnostics.ts";
import { RetiredSelectorError } from "../core/root.ts";
import {
  approveRatchet,
  checkRatchets,
  loadRatchetSnapshot,
  RatchetOperationError,
  RatchetSnapshotError,
  tightenRatchets,
  type RatchetSnapshotKind,
} from "../ratchet/index.ts";
import { resolveSpecRepoRoot } from "../spec/index.ts";
import {
  isBrokenPipe,
  parseOutputFormat,
  printDiagnostics,
  printJson,
  printTable,
} from "./output.ts";
import { acceptsPositionals, commandUsage, type CommandInvocation } from "./registry.ts";

function invalid(invocation: CommandInvocation, message: string): number {
  const format = invocation.parsed.strings.format === "json" ? "json" : "table";
  const diagnostic = createDiagnostic({
    code: "INVALID_RATCHET_ARGUMENT",
    file: "<argv>",
    message,
    fix: `Use \`${commandUsage(invocation.command, "ratchet")}\`.`,
  });
  if (format === "json") {
    printJson({ ok: false, diagnostics: [diagnostic] });
  } else {
    printDiagnostics([diagnostic], "table");
  }
  return 2;
}

function parseSnapshot(value: string | undefined): RatchetSnapshotKind {
  return value === "staged" ? "staged" : "commit";
}

function printFailure(diagnostics: readonly Diagnostic[], format: "table" | "json"): number {
  if (format === "json") {
    printJson({ ok: false, diagnostics });
  } else {
    printDiagnostics(diagnostics, "table");
  }
  return 1;
}

export async function runRatchet(invocation: CommandInvocation): Promise<number> {
  const { root: explicitRoot, command, parsed } = invocation;
  const sub = command.name;
  const { positionals, strings, booleans, lists } = parsed;

  if (!acceptsPositionals(command, positionals)) {
    return invalid(invocation, "Incorrect number of positional arguments.");
  }
  for (const flag of command.flags) {
    if (flag.required && flag.type === "string" && !strings[flag.name]) {
      return invalid(invocation, `Missing required --${flag.name}.`);
    }
  }
  const format = parseOutputFormat(strings.format);
  const snapshotKind = parseSnapshot(strings.snapshot);

  try {
    const root = await resolveSpecRepoRoot(resolve(explicitRoot ?? process.cwd()));

    switch (sub) {
      case "snapshot": {
        const snapshot = await loadRatchetSnapshot(root, snapshotKind);
        const payload = { snapshot: snapshot.kind, tree: snapshot.treeOid };
        if (format === "json") {
          printJson(payload);
        } else {
          printTable(
            "Ratchet snapshot",
            ["field", "value"],
            [
              ["snapshot", payload.snapshot],
              ["tree", payload.tree],
            ],
          );
        }
        return 0;
      }

      case "check": {
        const checked = await checkRatchets(root, {
          snapshot: snapshotKind,
          ...(strings.base === undefined ? {} : { base: strings.base }),
        });
        const payload = {
          ok: checked.ok,
          snapshot: checked.snapshot,
          tree: checked.tree,
          base: checked.base,
          results: checked.results,
          pendingTransitions: checked.pendingTransitions,
          diagnostics: checked.diagnostics,
        };
        if (format === "json") {
          printJson(payload);
        } else {
          if (checked.results.length > 0) {
            printTable(
              `Ratchet check (${checked.snapshot})`,
              ["id", "direction", "bound", "measured", "status"],
              checked.results.map((row) => [
                row.id,
                row.direction,
                String(row.bound),
                row.measured === null ? "-" : String(row.measured),
                row.ok ? (row.canTighten ? "ok (can tighten)" : "ok") : "FAIL",
              ]),
            );
          } else {
            process.stdout.write(checked.ok ? "ratchet check ok\n" : "ratchet check failed\n");
          }
          if (checked.pendingTransitions.length > 0) {
            printTable(
              "Pending governed transitions",
              ["ratchet", "action", "old", "new", "digest"],
              checked.pendingTransitions.map((t) => [
                t.ratchet,
                t.action,
                String(t.oldBound),
                t.newBound === null ? "null" : String(t.newBound),
                t.transitionDigest,
              ]),
            );
          }
          if (checked.diagnostics.length > 0) {
            printDiagnostics(checked.diagnostics, "table");
          }
        }
        return checked.ok ? 0 : 1;
      }

      case "tighten": {
        const result = await tightenRatchets(root, {
          snapshot: snapshotKind,
          ...(lists.ratchet !== undefined && lists.ratchet.length > 0
            ? { ratchets: lists.ratchet }
            : {}),
          dryRun: booleans["dry-run"] === true,
        });
        if (format === "json") {
          printJson(result);
        } else if (result.tightened.length === 0) {
          process.stdout.write("no ratchet bounds to tighten\n");
        } else {
          printTable(
            result.dryRun ? "Ratchet tighten (dry-run)" : "Ratchet tighten",
            ["id", "oldBound", "newBound", "measured"],
            result.tightened.map((t) => [
              t.id,
              String(t.oldBound),
              String(t.newBound),
              String(t.measured),
            ]),
          );
        }
        return 0;
      }

      case "approve": {
        const id = positionals[0] ?? "";
        const digest = strings.digest ?? "";
        const reason = strings.reason ?? "";
        const result = await approveRatchet(root, id, {
          digest,
          reason,
          ...(strings.by === undefined ? {} : { by: strings.by }),
          ...(strings.base === undefined ? {} : { base: strings.base }),
          snapshot: snapshotKind,
        });
        if (format === "json") {
          printJson(result);
        } else {
          printTable(
            "Approved ratchet transition",
            ["field", "value"],
            [
              ["ratchet", result.record.ratchet],
              ["action", result.record.action],
              ["oldBound", String(result.record.oldBound)],
              [
                "newBound",
                result.record.newBound === null ? "null" : String(result.record.newBound),
              ],
              ["transitionDigest", result.record.transitionDigest],
              ["baselinePath", result.baselinePath],
              ["by", result.record.by],
              ["at", result.record.at],
            ],
          );
        }
        return 0;
      }

      default:
        return invalid(invocation, "Unknown ratchet subcommand.");
    }
  } catch (error) {
    if (isBrokenPipe(error)) throw error;
    if (error instanceof RatchetOperationError) {
      return printFailure(error.diagnostics, format);
    }
    if (error instanceof RatchetSnapshotError) {
      return printFailure([error.diagnostic], format);
    }
    if (error instanceof RetiredSelectorError) {
      return printFailure([error.diagnostic], format);
    }
    return printFailure(
      [
        createDiagnostic({
          code: "RATCHET_ERROR",
          file: "<ratchet>",
          message: error instanceof Error ? error.message : String(error),
          fix: "Check the repository state and ratchet configuration.",
        }),
      ],
      format,
    );
  }
}
