// Block high-risk Git and managed-NixOS commands in agent shell calls.
// Narrow guardrail (not a shell sandbox): lexes ordinary shell commands,
// wrapper invocations, and common nested `sh -c` forms without running or
// rewriting the requested command.

import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";
import { stripShellCommentsAndContinuations, tokenizeForSafety } from "./shell-read-only.ts";

const CONTROL = new Set([";", ";;", "&", "&&", "|", "||", "(", ")", "{", "}", "\n"]);
const LEADING_KEYWORDS = new Set([
  "!",
  "do",
  "elif",
  "else",
  "if",
  "then",
  "time",
  "until",
  "while",
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const RISK_CANDIDATE =
  /(?:^|[^A-Za-z0-9_-])(?:[^\s;&|(){}]*\/)?(?:git|home-manager|nixos-rebuild|switch-to-configuration)(?:[^A-Za-z0-9_-]|$)/;

type JsonMap = Readonly<Record<string, object | string | number | boolean | null | undefined>>;

function isRecord(value: object | string | number | boolean | null | undefined): value is JsonMap {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeDeny(reason: string): void {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    })}\n`,
  );
}

function hasActiveBacktick(source: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (const ch of source) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "`" && !inSingle) {
      return true;
    }
  }
  return false;
}

function splitSegments(tokens: readonly string[]): readonly (readonly string[])[] {
  const result: string[][] = [];
  let current: string[] = [];
  for (const token of tokens) {
    if (
      CONTROL.has(token) ||
      (token.length > 0 && Array.from(token).every((c) => ";&|(){}\n".includes(c)))
    ) {
      if (current.length > 0) {
        result.push(current);
        current = [];
      }
      continue;
    }
    current.push(token);
  }
  if (current.length > 0) {
    result.push(current);
  }
  return result;
}

function consumeWrappers(tokens: readonly string[]): number | null {
  let index = 0;
  while (
    index < tokens.length &&
    (LEADING_KEYWORDS.has(tokens[index] ?? "") || ASSIGNMENT.test(tokens[index] ?? ""))
  ) {
    index++;
  }

  const sudoValueOpts = new Set([
    "-C",
    "-D",
    "-R",
    "-T",
    "-g",
    "-h",
    "-p",
    "-u",
    "--chdir",
    "--chroot",
    "--close-from",
    "--command-timeout",
    "--group",
    "--host",
    "--prompt",
    "--user",
  ]);

  while (index < tokens.length) {
    const command = basename(tokens[index] ?? "");
    if (command === "env") {
      index++;
      while (index < tokens.length) {
        const token = tokens[index] ?? "";
        if (token === "--") {
          index++;
          break;
        }
        if (token === "-u" || token === "--unset" || token === "-C" || token === "--chdir") {
          index += 2;
          continue;
        }
        if (
          token.startsWith("--unset=") ||
          token.startsWith("--chdir=") ||
          token.startsWith("-") ||
          ASSIGNMENT.test(token)
        ) {
          index++;
          continue;
        }
        break;
      }
      continue;
    }

    if (command === "sudo") {
      index++;
      while (index < tokens.length) {
        const token = tokens[index] ?? "";
        if (token === "--") {
          index++;
          break;
        }
        if (sudoValueOpts.has(token)) {
          index += 2;
          continue;
        }
        if (token.startsWith("-")) {
          index++;
          continue;
        }
        break;
      }
      continue;
    }

    if (command === "command" || command === "exec") {
      const next = tokens[index + 1];
      if (next === "-v" || next === "-V") return null;
      index++;
      while (index < tokens.length && (tokens[index] ?? "").startsWith("-")) {
        index++;
      }
      continue;
    }

    if (command === "timeout") {
      index++;
      while (index < tokens.length) {
        const token = tokens[index] ?? "";
        if (token === "--") {
          index++;
          break;
        }
        if (token.startsWith("--")) {
          const opt = token.slice(2);
          if (opt.includes("=")) {
            index++;
            continue;
          }
          if (opt.length > 0 && ("kill-after".startsWith(opt) || "signal".startsWith(opt))) {
            index += 2;
            continue;
          }
          index++;
          continue;
        }
        if (token.startsWith("-") && token.length > 1) {
          let consumedNext = false;
          const flags = token.slice(1);
          for (let pos = 0; pos < flags.length; pos++) {
            const flag = flags[pos];
            if (flag === "k" || flag === "s") {
              if (pos + 1 === flags.length) {
                consumedNext = true;
              }
              break;
            }
          }
          index += consumedNext ? 2 : 1;
          continue;
        }
        break;
      }
      if (index >= tokens.length) return null;
      index++; // duration
      continue;
    }

    if (command === "nice") {
      index++;
      while (index < tokens.length) {
        const token = tokens[index] ?? "";
        if (token === "--") {
          index++;
          break;
        }
        if (token.startsWith("--")) {
          const opt = token.slice(2);
          if (opt.includes("=")) {
            index++;
            continue;
          }
          if (opt.length > 0 && "adjustment".startsWith(opt)) {
            index += 2;
            continue;
          }
          index++;
          continue;
        }
        if (token.startsWith("-") && token.length > 1) {
          if (token === "-n") {
            index += 2;
            continue;
          }
          if (/^-n[+-]?\d+$/.test(token) || /^-\d+$/.test(token)) {
            index++;
            continue;
          }
          index++;
          continue;
        }
        break;
      }
      continue;
    }

    break;
  }

  return index < tokens.length ? index : null;
}

function gitSubcommand(
  tokens: readonly string[],
  gitIndex: number,
): { readonly subcommand: string; readonly args: readonly string[] } | null {
  let index = gitIndex + 1;
  const valueOptions = new Set([
    "-C",
    "-c",
    "--config-env",
    "--git-dir",
    "--namespace",
    "--super-prefix",
    "--work-tree",
  ]);
  const longPrefixes = [
    "--config-env=",
    "--git-dir=",
    "--namespace=",
    "--super-prefix=",
    "--work-tree=",
  ];

  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (token === "--") {
      index++;
      break;
    }
    if (valueOptions.has(token)) {
      index += 2;
      continue;
    }
    if (longPrefixes.some((p) => token.startsWith(p))) {
      index++;
      continue;
    }
    if (token.startsWith("-c") && token !== "-c") {
      index++;
      continue;
    }
    if (token.startsWith("-")) {
      index++;
      continue;
    }
    break;
  }
  if (index >= tokens.length) return null;
  return { subcommand: tokens[index] ?? "", args: tokens.slice(index + 1) };
}

function gitGlobalRisk(tokens: readonly string[], gitIndex: number): string | null {
  let index = gitIndex + 1;
  const valueOptions = new Set(["-C", "--git-dir", "--namespace", "--super-prefix", "--work-tree"]);
  const longPrefixes = ["--git-dir=", "--namespace=", "--super-prefix=", "--work-tree="];
  const aliasError =
    "Inline Git aliases are disabled because they can hide destructive subcommands from the multi-machine safety check.";

  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (token === "--") return null;
    if (token === "-c" || token === "--config-env") {
      const next = tokens[index + 1];
      if (next !== undefined && (next.split("=", 1)[0] ?? "").toLowerCase().startsWith("alias.")) {
        return aliasError;
      }
      index += 2;
      continue;
    }
    if (token.startsWith("-c") && token !== "-c") {
      if ((token.slice(2).split("=", 1)[0] ?? "").toLowerCase().startsWith("alias.")) {
        return aliasError;
      }
      index++;
      continue;
    }
    if (token.startsWith("--config-env=")) {
      if (
        (token.slice("--config-env=".length).split("=", 1)[0] ?? "")
          .toLowerCase()
          .startsWith("alias.")
      ) {
        return aliasError;
      }
      index++;
      continue;
    }
    if (valueOptions.has(token)) {
      index += 2;
      continue;
    }
    if (longPrefixes.some((p) => token.startsWith(p))) {
      index++;
      continue;
    }
    if (token.startsWith("-")) {
      index++;
      continue;
    }
    return null;
  }
  return null;
}

function hasShortFlag(args: readonly string[], flag: string): boolean {
  return args.some(
    (arg) => arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes(flag),
  );
}

function gitRisk(subcommand: string, args: readonly string[]): string | null {
  if (subcommand === "pull") {
    return "Raw git pull is disabled for multi-machine work. Fetch first, inspect dirty/ahead/behind state, then use an explicit fast-forward, rebase, or merge in the owning worktree.";
  }
  if (subcommand === "push") {
    if (
      hasShortFlag(args, "f") ||
      args.some(
        (arg) =>
          arg === "--force" ||
          arg.startsWith("--force-with-lease") ||
          arg === "--force-if-includes",
      ) ||
      args.some((arg) => arg.startsWith("+"))
    ) {
      return "Force-push is disabled because another machine or agent may own the remote ref. Fetch and reconcile without rewriting shared history.";
    }
    if (args.includes("--mirror") || args.includes("--prune")) {
      return "git push --mirror and --prune delete remote refs that are missing locally, including branches another machine still owns. Push explicit refspecs instead.";
    }
    if (
      hasShortFlag(args, "d") ||
      args.includes("--delete") ||
      args.some((arg) => arg.startsWith("--delete=")) ||
      args.some((arg) => arg.startsWith(":") && arg.length > 1)
    ) {
      return "Remote branch deletion requires an explicit user-operated path; it is blocked in ordinary agent shell calls.";
    }
  }
  if (subcommand === "reset" && !args.includes("--soft")) {
    return "git reset is disabled because it can discard index and working-tree state; use git reset --soft to move HEAD only, or restore --staged to unstage.";
  }
  if (subcommand === "clean" && !(args.includes("--dry-run") || hasShortFlag(args, "n"))) {
    return "Destructive git clean is disabled. Inspect ignored and untracked files with --dry-run and preserve machine-local work.";
  }
  if (subcommand === "checkout") {
    return "Ambiguous git checkout is disabled because path forms can overwrite working-tree changes; use git switch for branches.";
  }
  if (subcommand === "restore") {
    const stagedOnly = args.includes("--staged") || hasShortFlag(args, "S");
    const touchesWorktree = args.includes("--worktree") || hasShortFlag(args, "W");
    if (!stagedOnly || touchesWorktree) {
      return "Working-tree git restore is disabled because it can discard another agent's changes; index-only --staged remains allowed.";
    }
  }
  if (
    subcommand === "switch" &&
    (args.includes("--discard-changes") ||
      args.includes("--force") ||
      args.includes("--force-create") ||
      args.includes("--orphan") ||
      hasShortFlag(args, "f") ||
      hasShortFlag(args, "C"))
  ) {
    return "Forced or orphan git switch is disabled because it can overwrite checkout state or an existing branch; use a non-destructive switch or a fresh worktree.";
  }
  if (
    subcommand === "branch" &&
    (args.includes("--force") ||
      hasShortFlag(args, "f") ||
      hasShortFlag(args, "D") ||
      hasShortFlag(args, "M") ||
      hasShortFlag(args, "C"))
  ) {
    return "Forced local branch movement, overwrite, or deletion is disabled because a branch may contain unpublished work.";
  }
  if (subcommand === "stash") {
    if (
      args.length >= 1 &&
      (args[0] === "list" || args[0] === "show") &&
      !args.slice(1).some((arg) => arg === "--output" || arg.startsWith("--output="))
    ) {
      return null;
    }
    return "Mutating git stash operations are disabled because stashes are shared across all linked worktrees and can cross-contaminate or drop another agent's work; keep WIP in your isolated worktree or a local branch commit. Read-only `git stash list` and `git stash show` remain allowed.";
  }
  if ((subcommand === "merge" || subcommand === "rebase") && args.includes("--autostash")) {
    return "Automatic stashing is disabled; inspect and preserve the dirty checkout before integrating remote changes.";
  }
  if (
    subcommand === "worktree" &&
    args.length > 0 &&
    args[0] === "remove" &&
    (args.includes("--force") || hasShortFlag(args, "f"))
  ) {
    return "Forced worktree removal is disabled; the active runtime owns task worktree lifecycle and unpublished changes must be preserved.";
  }
  return null;
}

function resolveConfigPath(): string {
  const envVasco = process.env["VASCO_CONFIG"];
  const envLattice = process.env["LATTICE_CONFIG"];
  const envLasso = process.env["LASSO_CONFIG"];
  const envColumbus = process.env["COLUMBUS_CONFIG"];
  for (const candidate of [
    envVasco,
    envLattice,
    envLasso,
    envColumbus,
    "/etc/columbus/config.json",
    "/etc/vasco/config.json",
    "/etc/lattice/config.json",
    "/etc/lasso/config.json",
  ]) {
    if (candidate === undefined || candidate.length === 0) continue;
    let isFile = false;
    try {
      isFile = statSync(candidate).isFile();
    } catch {
      isFile = false;
    }
    if (
      isFile ||
      candidate === envVasco ||
      candidate === envLattice ||
      candidate === envLasso ||
      candidate === envColumbus
    ) {
      return candidate;
    }
  }
  return "/etc/vasco/config.json";
}

function readHostConfig(): JsonMap | null {
  try {
    const parsed: object | string | number | boolean | null = JSON.parse(
      readFileSync(resolveConfigPath(), "utf8"),
    );
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function nixosHosts(): Set<string> {
  const cfg = readHostConfig();
  if (cfg === null) return new Set();
  const machine = cfg["machine"];
  if (!isRecord(machine)) return new Set();
  const hosts = machine["nixos_hosts"];
  if (Array.isArray(hosts) && hosts.length > 0) {
    const out = new Set<string>();
    for (const item of hosts) {
      if (typeof item === "string" && item.length > 0) out.add(item);
    }
    return out;
  }
  const machineId = machine["id"];
  if (typeof machineId === "string" && machineId.length > 0) {
    return new Set([machineId]);
  }
  return new Set();
}

function nixosRisk(command: string, args: readonly string[]): string | null {
  let machine =
    process.env["VASCO_MACHINE_ID"] ||
    process.env["LATTICE_MACHINE_ID"] ||
    process.env["LASSO_MACHINE_ID"] ||
    process.env["COLUMBUS_MACHINE_ID"] ||
    "";
  if (machine.length === 0) {
    const cfg = readHostConfig();
    const machineObj = cfg !== null ? cfg["machine"] : undefined;
    if (isRecord(machineObj) && typeof machineObj["id"] === "string") {
      machine = machineObj["id"];
    }
  }
  if (machine.length === 0) return null;
  let hosts = nixosHosts();
  if (hosts.size === 0) {
    hosts = new Set([machine]);
  }
  if (!hosts.has(machine)) return null;

  if (
    command === "nixos-rebuild" &&
    args.some((arg) => arg === "boot" || arg === "build" || arg === "switch" || arg === "test")
  ) {
    return "Direct nixos-rebuild build/boot/test/switch bypasses the committed-source host machine transaction. Use an isolated task worktree and the host-owned build/activate contract.";
  }
  if (
    command === "switch-to-configuration" &&
    args.some((arg) => arg === "boot" || arg === "switch" || arg === "test")
  ) {
    return "Direct switch-to-configuration bypasses target serialization, provenance, health checks, rollback, and receipt. Use the host-owned activate contract.";
  }
  if (command === "home-manager" && args.includes("switch")) {
    return "This host integrates Home Manager into the NixOS closure. Build and activate that complete closure through the host-owned contract.";
  }
  return null;
}

function inspectTokens(tokens: readonly string[]): string | null {
  const shells = new Set(["bash", "dash", "fish", "ksh", "sh", "zsh"]);
  for (const segment of splitSegments(tokens)) {
    const index = consumeWrappers(segment);
    if (index === null) continue;
    const command = basename(segment[index] ?? "");
    const args = segment.slice(index + 1);

    if (shells.has(command)) {
      for (let optIdx = 0; optIdx < args.length; optIdx++) {
        const option = args[optIdx] ?? "";
        if (/^-[^-]*c[^-]*$/.test(option) && optIdx + 1 < args.length) {
          let sourceIndex = optIdx + 1;
          if (args[sourceIndex] === "--") sourceIndex++;
          if (sourceIndex >= args.length) break;
          const risk = inspectGitSource(args[sourceIndex] ?? "");
          if (risk !== null) return risk;
          break;
        }
      }
    }

    if (command === "eval" && args.length > 0) {
      const risk = inspectGitSource(args.join(" "));
      if (risk !== null) return risk;
    }

    if (command === "nix" && args[0] === "develop") {
      for (const sep of ["-c", "--command"]) {
        const sepIdx = args.indexOf(sep);
        if (sepIdx !== -1) {
          const risk = inspectTokens(args.slice(sepIdx + 1));
          if (risk !== null) return risk;
          break;
        }
      }
    }

    const nixRisk = nixosRisk(command, args);
    if (nixRisk !== null) return nixRisk;

    if (command !== "git") continue;

    const globalRisk = gitGlobalRisk(segment, index);
    if (globalRisk !== null) return globalRisk;

    const parsed = gitSubcommand(segment, index);
    if (parsed === null) continue;
    const risk = gitRisk(parsed.subcommand, parsed.args);
    if (risk !== null) return risk;
  }
  return null;
}

/** Inspect a shell command string for high-risk Git or managed-NixOS operations. */
export function inspectGitSource(source: string): string | null {
  const cleaned = stripShellCommentsAndContinuations(source);
  if (!RISK_CANDIDATE.test(cleaned)) return null;
  if (hasActiveBacktick(cleaned)) {
    return "Git-related backtick command substitution is disabled because it cannot be inspected safely; use explicit commands or a parseable $(...) form.";
  }
  try {
    return inspectTokens(tokenizeForSafety(cleaned));
  } catch {
    return "A Git-related shell command could not be parsed safely; split it into explicit fetch/status/integration commands and retry.";
  }
}

/** Inspect a PreToolUse hook payload for Git/NixOS safety violations. */
export function inspectGitPayload(
  payload: object | string | number | boolean | null | undefined,
): string | null {
  if (!isRecord(payload)) return null;
  const toolInput = payload["tool_input"];
  if (!isRecord(toolInput)) return null;
  const command = toolInput["command"];
  if (typeof command !== "string") return null;
  return inspectGitSource(command);
}

/** Run standalone Git/NixOS PreToolUse hook reading JSON from stdin. */
export function runGitHookMain(): number {
  let payload: object | string | number | boolean | null;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch (err) {
    writeDeny(`Invalid PreToolUse hook input: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
  const risk = inspectGitPayload(payload);
  if (risk !== null) writeDeny(risk);
  return 0;
}

if (import.meta.main) {
  process.exit(runGitHookMain());
}
