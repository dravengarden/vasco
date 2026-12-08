// Classify shell commands that cannot mutate a Lattice checkout, plus shared
// POSIX shell comment/continuation stripping and lexing helpers.

import { basename } from "node:path";

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=[\s\S]*$/;
const SHELL_PUNCTUATION = ";&|()<>\n";
const SHELL_BOUNDARY = new Set([";", "&", "|", "(", ")", "\n"]);
const TWO_CHAR_OPS = new Set(["&&", "||", ";;", ">>", "<<", "<&", ">&", "&>", ">|"]);

const GENERIC_READ_ONLY = new Set([
  "[",
  "basename",
  "cat",
  "cmp",
  "cut",
  "date",
  "df",
  "diff",
  "dirname",
  "du",
  "echo",
  "file",
  "free",
  "grep",
  "head",
  "hostname",
  "id",
  "jq",
  "ls",
  "pgrep",
  "printenv",
  "printf",
  "ps",
  "pwd",
  "readlink",
  "realpath",
  "rg",
  "sha256sum",
  "sort",
  "ss",
  "stat",
  "tail",
  "test",
  "tree",
  "tr",
  "type",
  "uname",
  "uniq",
  "wc",
  "which",
  "whoami",
]);

const GIT_READ_ONLY = new Set([
  "blame",
  "cat-file",
  "check-attr",
  "check-ignore",
  "count-objects",
  "describe",
  "diff",
  "diff-index",
  "diff-tree",
  "fetch",
  "for-each-ref",
  "grep",
  "help",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "merge-base",
  "name-rev",
  "rev-list",
  "rev-parse",
  "shortlog",
  "show",
  "show-ref",
  "status",
  "version",
  "whatchanged",
]);

const SORT_READ_ONLY_SHORT = new Set(Array.from("bdfgiMhnRrVucCz"));
const SORT_READ_ONLY_LONG = new Set([
  "--ignore-leading-blanks",
  "--dictionary-order",
  "--ignore-case",
  "--general-numeric-sort",
  "--human-numeric-sort",
  "--ignore-nonprinting",
  "--month-sort",
  "--numeric-sort",
  "--random-sort",
  "--reverse",
  "--version-sort",
  "--unique",
  "--check",
  "--zero-terminated",
  "--stable",
]);

const TREE_READ_ONLY_SHORT = new Set(Array.from("adfghipqsuxACDFN"));
const TREE_READ_ONLY_VALUE_SHORT = new Set(["-L", "-I", "-P"]);
const WORD_BREAK_CHARS = new Set([" ", "\t", "\r", "\n", ";", "&", "|", "(", ")", "<", ">"]);

/**
 * Normalize Bash backslash-newline continuations and `#` comments.
 * Preserves command-ending newlines even when a comment ends with a trailing
 * backslash (Bash never treats `\` inside a `#` comment as a continuation).
 */
export function stripShellCommentsAndContinuations(source: string): string {
  const out: string[] = [];
  let inSingle = false;
  let inDouble = false;
  let atWordStart = true;
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i] ?? "";
    if (inSingle) {
      out.push(ch);
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < n) {
        const nxt = source[i + 1] ?? "";
        if (nxt === "\n") {
          i += 2;
          continue;
        }
        out.push(ch, nxt);
        i += 2;
        continue;
      }
      out.push(ch);
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (ch === "\\" && i + 1 < n) {
      const nxt = source[i + 1] ?? "";
      if (nxt === "\n") {
        i += 2;
        continue;
      }
      out.push(ch, nxt);
      atWordStart = false;
      i += 2;
      continue;
    }
    if (ch === "#" && atWordStart) {
      while (i < n && source[i] !== "\n") {
        i++;
      }
      if (i < n && source[i] === "\n") {
        out.push("\n");
        atWordStart = true;
        i++;
      }
      continue;
    }
    out.push(ch);
    if (ch === "'") {
      inSingle = true;
      atWordStart = false;
    } else if (ch === '"') {
      inDouble = true;
      atWordStart = false;
    } else if (WORD_BREAK_CHARS.has(ch)) {
      atWordStart = true;
    } else {
      atWordStart = false;
    }
    i++;
  }
  return out.join("");
}

export interface ShellToken {
  readonly word: string;
  readonly isOperator: boolean;
}

/**
 * Lex a Bash command into `(word, isOperator)` pairs.
 * Preserves quoting so quoted literals such as `"<"` or `">"` are never
 * confused with shell redirection or command-boundary operators.
 */
export function shellTokens(command: string): readonly ShellToken[] | null {
  const cleaned = stripShellCommentsAndContinuations(command);
  const tokens: ShellToken[] = [];
  let current: string[] = [];
  let hasWord = false;
  let inSingle = false;
  let inDouble = false;
  let i = 0;
  const n = cleaned.length;

  const flushWord = (): void => {
    if (hasWord) {
      tokens.push({ word: current.join(""), isOperator: false });
      current = [];
      hasWord = false;
    }
  };

  while (i < n) {
    const ch = cleaned[i] ?? "";
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current.push(ch);
      }
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < n) {
        const nxt = cleaned[i + 1] ?? "";
        if (nxt === '"' || nxt === "\\" || nxt === "$" || nxt === "`") {
          current.push(nxt);
        } else {
          current.push(ch, nxt);
        }
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      } else {
        current.push(ch);
      }
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      flushWord();
      i++;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= n) return null;
      current.push(cleaned[i + 1] ?? "");
      hasWord = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasWord = true;
      i++;
      continue;
    }
    if (SHELL_PUNCTUATION.includes(ch)) {
      flushWord();
      if (ch === "\n") {
        tokens.push({ word: "\n", isOperator: true });
        i++;
        continue;
      }
      if (i + 1 < n && TWO_CHAR_OPS.has(cleaned.slice(i, i + 2))) {
        tokens.push({ word: cleaned.slice(i, i + 2), isOperator: true });
        i += 2;
        continue;
      }
      tokens.push({ word: ch, isOperator: true });
      i++;
      continue;
    }
    current.push(ch);
    hasWord = true;
    i++;
  }
  if (inSingle || inDouble) return null;
  flushWord();
  return tokens;
}

/** Return flat list of lexed shell words (or null on unclosed quotes). */
export function shellWords(command: string): readonly string[] | null {
  const tokens = shellTokens(command);
  if (tokens === null) return null;
  return tokens.map((t) => t.word);
}

/**
 * Lex a shell command for Git/NixOS safety inspection using POSIX shlex rules
 * with punctuation `;&|(){}\n`. Throws an Error on unclosed quotes or dangling backslash.
 */
export function tokenizeForSafety(source: string): readonly string[] {
  const cleaned = stripShellCommentsAndContinuations(source);
  const punct = ";|&(){}\n";
  const tokens: string[] = [];
  let current: string[] = [];
  let hasWord = false;
  let inSingle = false;
  let inDouble = false;
  let i = 0;
  const n = cleaned.length;

  const flush = (): void => {
    if (hasWord) {
      tokens.push(current.join(""));
      current = [];
      hasWord = false;
    }
  };

  while (i < n) {
    const ch = cleaned[i] ?? "";
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current.push(ch);
      }
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < n) {
        const nxt = cleaned[i + 1] ?? "";
        if (nxt === '"' || nxt === "\\") {
          current.push(nxt);
        } else {
          current.push(ch, nxt);
        }
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      } else {
        current.push(ch);
      }
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      flush();
      i++;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= n) throw new Error("No escaped character");
      current.push(cleaned[i + 1] ?? "");
      hasWord = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasWord = true;
      i++;
      continue;
    }
    if (punct.includes(ch)) {
      flush();
      if (ch === "\n") {
        tokens.push("\n");
        i++;
        continue;
      }
      let end = i + 1;
      while (end < n && punct.includes(cleaned[end] ?? "") && cleaned[end] !== "\n") {
        end++;
      }
      tokens.push(cleaned.slice(i, end));
      i = end;
      continue;
    }
    current.push(ch);
    hasWord = true;
    i++;
  }
  if (inSingle || inDouble) {
    throw new Error("No closing quotation");
  }
  flush();
  return tokens;
}

function gitReadOnly(words: readonly string[]): boolean {
  let index = 1;
  const optionsWithValues = new Set([
    "-C",
    "-c",
    "--config-env",
    "--git-dir",
    "--namespace",
    "--work-tree",
  ]);
  const longValuePrefixes = ["--config-env=", "--git-dir=", "--namespace=", "--work-tree="];
  const bareFlags = new Set([
    "--bare",
    "--literal-pathspecs",
    "--no-optional-locks",
    "--no-replace-objects",
  ]);

  while (index < words.length) {
    const word = words[index] ?? "";
    if (optionsWithValues.has(word)) {
      index += 2;
      continue;
    }
    if (longValuePrefixes.some((p) => word.startsWith(p))) {
      index += 1;
      continue;
    }
    if (bareFlags.has(word)) {
      index += 1;
      continue;
    }
    if (word === "--help" || word === "--version") {
      return index === words.length - 1;
    }
    break;
  }
  if (index >= words.length) return true;

  const subcommand = words[index] ?? "";
  const args = words.slice(index + 1);

  if (subcommand === "fetch") {
    return (
      !args.includes("--update-head-ok") &&
      !args.some((arg) => !arg.startsWith("--") && arg.includes(":"))
    );
  }
  if (GIT_READ_ONLY.has(subcommand)) {
    return !args.some((arg) => arg === "--output" || arg.startsWith("--output="));
  }
  if (subcommand === "stash") {
    return (
      args.length >= 1 &&
      (args[0] === "list" || args[0] === "show") &&
      !args.slice(1).some((arg) => arg === "--output" || arg.startsWith("--output="))
    );
  }
  if (subcommand === "worktree") {
    return args.length === 0 || args[0] === "list";
  }
  if (subcommand === "remote") {
    return args.length === 0 || args[0] === "-v" || args[0] === "get-url" || args[0] === "show";
  }
  if (subcommand === "reflog") {
    return args.length === 0 || args[0] === "show";
  }
  if (subcommand === "tag") {
    return args.length === 0 || args.some((arg) => arg === "-l" || arg === "--list");
  }
  if (subcommand === "branch") {
    const listing = new Set([
      "-a",
      "-r",
      "-v",
      "-vv",
      "--contains",
      "--format",
      "--list",
      "--merged",
      "--no-contains",
      "--no-merged",
      "--points-at",
      "--show-current",
    ]);
    return args.length === 0 || args.some((arg) => listing.has(arg.split("=", 1)[0] ?? ""));
  }
  return false;
}

function simpleCommandReadOnly(inputWords: readonly string[]): boolean {
  let start = 0;
  while (start < inputWords.length && ASSIGNMENT.test(inputWords[start] ?? "")) {
    start++;
  }
  const words = inputWords.slice(start);
  if (words.length === 0) return true;
  const command = words[0] ?? "";
  if (basename(command) !== command) return false;
  if (command === "git") return gitReadOnly(words);
  if (command === "command") {
    return words.length >= 2 && (words[1] === "-v" || words[1] === "-V");
  }
  if (!GENERIC_READ_ONLY.has(command)) return false;
  if (
    command === "rg" &&
    words.slice(1).some((word) => word === "--pre" || word.startsWith("--pre="))
  ) {
    return false;
  }
  if (command === "sort") {
    let index = 1;
    while (index < words.length) {
      const word = words[index] ?? "";
      if (word === "--") break;
      if (word === "-") {
        index++;
        continue;
      }
      if (word.startsWith("--")) {
        if (!SORT_READ_ONLY_LONG.has(word)) return false;
        index++;
        continue;
      }
      if (word.startsWith("-")) {
        const flags = word.slice(1);
        if (flags === "k" || flags === "t") {
          if (index + 1 >= words.length) return false;
          index += 2;
          continue;
        }
        if ((flags.startsWith("k") || flags.startsWith("t")) && flags.length > 1) {
          index++;
          continue;
        }
        if (flags.length === 0 || Array.from(flags).some((ch) => !SORT_READ_ONLY_SHORT.has(ch))) {
          return false;
        }
        index++;
        continue;
      }
      index++;
    }
    return true;
  }
  if (command === "tree") {
    let index = 1;
    while (index < words.length) {
      const word = words[index] ?? "";
      if (word === "--") break;
      if (word.startsWith("--")) {
        if (word !== "--noreport" && word !== "--dirsfirst" && word !== "--gitignore") {
          return false;
        }
        index++;
        continue;
      }
      if (word.startsWith("-") && word !== "-") {
        if (TREE_READ_ONLY_VALUE_SHORT.has(word)) {
          if (index + 1 >= words.length) return false;
          index += 2;
          continue;
        }
        const flags = word.slice(1);
        if (flags.length === 0 || Array.from(flags).some((ch) => !TREE_READ_ONLY_SHORT.has(ch))) {
          return false;
        }
        index++;
        continue;
      }
      index++;
    }
    return true;
  }
  return true;
}

/** Return true only when the shell command is provably read-only. */
export function shellReadOnly(command: string): boolean {
  if (command.includes("$(") || command.includes("`")) {
    return false;
  }
  const tokens = shellTokens(command);
  if (tokens === null) return false;

  const current: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    const tok = tokens[index];
    if (tok === undefined) break;
    const { word, isOperator } = tok;

    if (
      isOperator &&
      (word === "<" || word === ">" || word === ">>" || word === "<&" || word === ">&")
    ) {
      if (current.length > 0 && /^\d+$/.test(current[current.length - 1] ?? "")) {
        current.pop();
      }
      if (index + 1 >= tokens.length) return false;
      const target = tokens[index + 1];
      if (target === undefined || target.isOperator) return false;
      if (word === "<") {
        index += 2;
        continue;
      }
      if ((word === "<&" || word === ">&") && (/^\d+$/.test(target.word) || target.word === "-")) {
        index += 2;
        continue;
      }
      if ((word === ">" || word === ">>") && target.word === "/dev/null") {
        index += 2;
        continue;
      }
      return false;
    }

    if (isOperator && (word.includes("<") || word.includes(">"))) {
      return false;
    }

    if (isOperator && word.length > 0 && Array.from(word).every((ch) => SHELL_BOUNDARY.has(ch))) {
      if (!simpleCommandReadOnly(current)) return false;
      current.length = 0;
    } else {
      current.push(word);
    }
    index++;
  }
  return simpleCommandReadOnly(current);
}
