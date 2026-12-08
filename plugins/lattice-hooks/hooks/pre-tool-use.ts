// Run Lattice PreToolUse policies in one Bun/Lattice process.

import { readFileSync } from "node:fs";
import process from "node:process";
import { inspectGitPayload } from "./pre-tool-use-git.ts";
import { inspectWorktreePayload } from "./pre-tool-use-worktree.ts";
import { shellReadOnly } from "./shell-read-only.ts";

type JsonValueLike = object | string | number | boolean | null | undefined;
type JsonMap = Record<string, JsonValueLike>;

function isRecord(value: JsonValueLike): value is JsonMap {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeDeny(reason: string): void {
  process.stdout.write(
    `${JSON.stringify({
      decision: "deny",
      reason,
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    })}\n`,
  );
}

/** Normalize Claude/Codex and Grok file-hook envelopes and tool names. */
export function normalizeHookPayload(payload: JsonValueLike): JsonMap {
  if (!isRecord(payload)) return {};
  const normalized: JsonMap = { ...payload };
  if (!("tool_name" in normalized) && "toolName" in normalized) {
    normalized["tool_name"] = normalized["toolName"];
  }
  if (!("tool_input" in normalized) && "toolInput" in normalized) {
    normalized["tool_input"] = normalized["toolInput"];
  }
  const aliases: Readonly<Record<string, string>> = {
    run_terminal_command: "Bash",
    search_replace: "Edit",
    write_file: "Write",
  };
  const toolName = normalized["tool_name"];
  if (typeof toolName === "string") {
    normalized["tool_name"] = aliases[toolName] ?? toolName;
  }
  const toolInput = normalized["tool_input"];
  if (isRecord(toolInput) && !("file_path" in toolInput) && "path" in toolInput) {
    normalized["tool_input"] = { ...toolInput, file_path: toolInput["path"] };
  }
  return normalized;
}

/** Evaluate combined PreToolUse guardrails (read-only fast path -> worktree -> git). */
export function evaluatePreToolUsePayload(rawPayload: JsonValueLike): string | null {
  const payload = normalizeHookPayload(rawPayload);
  const toolInput = payload["tool_input"];
  if (payload["tool_name"] === "Bash" && isRecord(toolInput)) {
    const command = toolInput["command"];
    if (typeof command === "string" && shellReadOnly(command)) {
      return null;
    }
  }

  const worktreeReason = inspectWorktreePayload(payload);
  if (worktreeReason !== null) return worktreeReason;

  if (payload["tool_name"] === "Bash") {
    const gitReason = inspectGitPayload(payload);
    if (gitReason !== null) return gitReason;
  }
  return null;
}

/** Run combined PreToolUse hook reading JSON from stdin. */
export function runPreToolUseHookMain(): number {
  let payload: JsonValueLike;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch (err) {
    writeDeny(`Invalid PreToolUse hook input: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
  const reason = evaluatePreToolUsePayload(payload);
  if (reason !== null) writeDeny(reason);
  return 0;
}

if (import.meta.main) {
  process.exit(runPreToolUseHookMain());
}
