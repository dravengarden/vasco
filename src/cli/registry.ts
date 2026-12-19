// Authoritative command metadata. Order is significant: it also drives
// help, parser diagnostics, command suggestions, and the machine-readable schema.

import { BUILTIN_SPEC_KINDS, createDiagnostic, didYouMean, type Diagnostic } from "../dsl/index.ts";
import { isHelpFlag, HELP_FLAG, parseFlags, type FlagSpec, type ParsedArgs } from "./parser.ts";

export interface ArgumentSpec {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly variadic?: boolean;
  /** Override the displayed positional syntax in help. */
  readonly usage?: string;
}

export interface CommandFlagSpec extends FlagSpec {
  readonly required?: boolean;
  /** Advertised values for an enumerated string flag. */
  readonly choices?: readonly string[];
  /** Complete usage token, including brackets; empty hides it from usage. */
  readonly usage?: string;
  readonly aliases?: readonly string[];
}

export type Confirmation = "none" | "dry_run" | "yes_required";

export const EXIT_CODES = {
  0: "Success",
  1: "Operation or validation failure (including refused confirmation)",
  2: "Invalid CLI invocation",
} as const;

export interface CommandSpec {
  readonly name: string;
  readonly summary: string;
  /** True if any supported invocation can change files, checkouts, or Git refs. */
  readonly mutates: boolean;
  /** Explicit --yes gate, if any; groups defer confirmation to the selected subcommand. */
  readonly confirmation: Confirmation;
  readonly args: readonly ArgumentSpec[];
  readonly flags: readonly CommandFlagSpec[];
  readonly exitCodes: typeof EXIT_CODES;
  readonly subcommands?: readonly CommandSpec[];
  /** Help rendering style; every command answers --help. */
  readonly help: "usage" | "flags" | "subcommands" | "spec" | "hook";
  /** The hook command reads a runtime envelope and keeps its own argv grammar. */
  readonly parser?: "hook";
  readonly notes?: string;
}

const ROOT_FLAG = {
  name: "root",
  type: "string",
  description: "Workspace root (overrides VASCO_ROOT and cwd discovery)",
  usage: "--root <dir>",
} as const satisfies CommandFlagSpec;

const VERSION_ALIAS = {
  name: "version",
  type: "boolean",
  aliases: ["-v"],
  description: "Alias for the version command as the first command token",
} as const satisfies CommandFlagSpec;

export const GLOBAL_FLAGS: readonly CommandFlagSpec[] = [ROOT_FLAG, HELP_FLAG, VERSION_ALIAS];

const tableFormat = {
  name: "format",
  type: "string",
  default: "table",
  description: "table|json",
  choices: ["table", "json"],
  usage: "[--format=table|json]",
} as const satisfies CommandFlagSpec;
const onlyFlag = {
  name: "only",
  type: "string-list",
  description: "comma-separated subset of projects",
  usage: "[--only=a,b]",
} as const satisfies CommandFlagSpec;
const confirmRemoval = {
  name: "yes",
  type: "boolean",
  default: false,
  description: "confirm removal",
  required: true,
} as const satisfies CommandFlagSpec;
const guardFlags = [
  onlyFlag,
  {
    name: "include-workspace",
    type: "boolean",
    default: true,
    description: "also manage guards on workspace root",
    usage: "[--include-workspace=true|false]",
  },
  tableFormat,
] as const satisfies readonly CommandFlagSpec[];
const guardOptionalYes = {
  name: "yes",
  type: "boolean",
  default: false,
  description: "confirm removal",
  usage: "",
} as const satisfies CommandFlagSpec;
const projectNameFlag = {
  name: "project",
  type: "string",
  description: "project name (required)",
  required: true,
} as const satisfies CommandFlagSpec;

const specOutputFlags = [
  { name: "json", type: "boolean", description: "Emit JSON", usage: "" },
  {
    name: "format",
    type: "string",
    description: "Output format: json or table",
    choices: ["json", "table"],
    usage: "[--json | --format=json|table]",
  },
] as const satisfies readonly CommandFlagSpec[];

const specDiffOutputFlags = [
  { name: "json", type: "boolean", description: "Emit JSON", usage: "" },
  {
    name: "format",
    type: "string",
    description: "Output format: json, table, or markdown",
    choices: ["json", "table", "markdown"],
    usage: "[--json | --format=json|table|markdown]",
  },
] as const satisfies readonly CommandFlagSpec[];
const specTextOutputFlags = [
  ...specOutputFlags,
  {
    name: "include-text",
    type: "boolean",
    default: false,
    description: "Include raw Markdown and metadata source in JSON",
  },
] as const satisfies readonly CommandFlagSpec[];
const summaryFlag = {
  name: "summary",
  type: "boolean",
  default: false,
  description: "Return compact JSON without the index (requires JSON, excludes --include-text)",
} as const satisfies CommandFlagSpec;
const specWorkspaceFlag = {
  name: "workspace",
  type: "string",
  description: "Read-only workspace reference lookup root",
  usage: "[--workspace <dir>]",
} as const satisfies CommandFlagSpec;
const specBaseFlag = {
  name: "base",
  type: "string",
  description: "Baseline Git ref",
  usage: "[--base=<ref>]",
} as const satisfies CommandFlagSpec;
const requireSpecsFlag = {
  name: "require-specs",
  type: "boolean",
  description: "Require a specs/ directory even without tracked specs in the baseline",
} as const satisfies CommandFlagSpec;
const changeId = {
  name: "chg-id",
  required: true,
  description: "Change package ID",
} as const satisfies ArgumentSpec;
const docFormat = {
  name: "format",
  type: "string",
  default: "human",
  description: "Output format: human or json",
  choices: ["human", "json"],
  usage: "[--format=human|json]",
} as const satisfies CommandFlagSpec;

const dryRunFlag = {
  name: "dry-run",
  type: "boolean",
  default: false,
  description: "Report planned edits without modifying files",
} as const satisfies CommandFlagSpec;

const ratchetSnapshotFlag = {
  name: "snapshot",
  type: "string",
  default: "commit",
  choices: ["commit", "staged"],
  description: "Git snapshot to evaluate: commit or staged",
  usage: "[--snapshot=commit|staged]",
} as const satisfies CommandFlagSpec;

export const COMMANDS = [
  {
    name: "version",
    summary: "Print CLI, API, runtime, and source revision versions",
    mutates: false,
    confirmation: "none",
    args: [],
    flags: [tableFormat],
    exitCodes: EXIT_CODES,
    help: "usage",
  },
  {
    name: "doctor",
    summary: "Diagnose workspace root, env precedence, format, and toolchain",
    mutates: false,
    confirmation: "none",
    args: [],
    flags: [tableFormat],
    exitCodes: EXIT_CODES,
    help: "usage",
  },
  {
    name: "context",
    summary: "Report AI-first workspace topology, local overlay coverage, and edit boundaries",
    mutates: false,
    confirmation: "none",
    args: [],
    flags: [tableFormat],
    exitCodes: EXIT_CODES,
    help: "usage",
  },
  {
    name: "validate",
    summary:
      "Validate workspace contracts, .vasco/local.json, and managed .gitignore (zero writes)",
    mutates: false,
    confirmation: "none",
    args: [],
    flags: [
      tableFormat,
      {
        name: "typecheck",
        type: "boolean",
        default: false,
        description: "also run tsgo --noEmit when available",
      },
    ],
    exitCodes: EXIT_CODES,
    help: "usage",
  },
  {
    name: "setup",
    summary:
      "Bootstrap stable clones for selected projects, reconcile .gitignore, and install Git guards",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [
      onlyFlag,
      {
        name: "no-guards",
        type: "boolean",
        default: false,
        description: "skip installing Git safety guards",
      },
    ],
    exitCodes: EXIT_CODES,
    help: "usage",
  },
  {
    name: "guard",
    summary: "Install, inspect, or remove runtime-agnostic POSIX Git safety hooks",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "subcommands",
    subcommands: [
      {
        name: "install",
        summary: "Install or update Vasco Git guards in stable checkouts",
        mutates: true,
        confirmation: "none",
        args: [],
        flags: [...guardFlags, guardOptionalYes],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "status",
        summary: "Inspect Vasco Git guard status across stable checkouts",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [...guardFlags, guardOptionalYes],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "remove",
        summary: "Remove only Vasco-managed Git guards (requires --yes)",
        mutates: true,
        confirmation: "yes_required",
        args: [],
        flags: [...guardFlags, confirmRemoval],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
    ],
  },
  {
    name: "project",
    summary: "Manage registered projects (list, path, add, update, rm)",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "usage",
    subcommands: [
      {
        name: "list",
        summary: "List registered projects and their checkout status",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [
          {
            name: "all",
            type: "boolean",
            default: false,
            description: "list all declared projects (default)",
          },
          {
            name: "selected",
            type: "boolean",
            default: false,
            description: "filter to locally selected projects only",
          },
          {
            name: "state",
            type: "string",
            choices: ["present", "not_cloned", "not_selected", "broken"],
            description: "filter by checkout state",
            usage: "[--state=present|not_cloned|not_selected|broken]",
          },
          {
            name: "access",
            type: "string",
            choices: ["read-write", "read-only"],
            description: "filter by local access mode",
            usage: "[--access=read-write|read-only]",
          },
          {
            name: "format",
            type: "string",
            default: "table",
            choices: ["table", "json", "paths0"],
            description: "table|json|paths0",
            usage: "[--format=table|json|paths0]",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "path",
        summary: "Print the resolved checkout path of a registered project",
        mutates: false,
        confirmation: "none",
        args: [{ name: "name", required: true, description: "Registered project name" }],
        flags: [
          {
            name: "format",
            type: "string",
            default: "plain",
            choices: ["plain", "json"],
            description: "plain|json",
            usage: "[--format=plain|json]",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "add",
        summary: "Add a project to vasco.config.ts and reconcile managed .gitignore",
        mutates: true,
        confirmation: "none",
        args: [],
        flags: [
          projectNameFlag,
          {
            name: "source",
            type: "string",
            default: "clone",
            choices: ["clone", "inline"],
            description: "clone|inline",
            usage: "[--source=clone|inline]",
          },
          {
            name: "description",
            type: "string",
            required: true,
            description: "concise single-line project summary (1-120 chars)",
          },
          { name: "repo-url", type: "string", description: "Git repository URL (clone projects)" },
          {
            name: "default-branch",
            type: "string",
            description: "default branch override (default: main)",
          },
          {
            name: "path",
            type: "string",
            description: "optional explicit repo-relative path override",
          },
          {
            name: "tag",
            type: "string-list",
            description: "repeatable classification tag",
            usage: "[--tag=<tag>]...",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
        notes: "Clone projects require --repo-url; all projects require --description.",
      },
      {
        name: "update",
        summary: "Refresh project refs and optionally fast-forward stable checkouts",
        mutates: true,
        confirmation: "none",
        args: [],
        flags: [
          { name: "project", type: "string", description: "single project to update" },
          {
            name: "all-projects",
            type: "boolean",
            default: false,
            description: "update every registered project",
          },
          {
            name: "no-fetch",
            type: "boolean",
            default: false,
            description: "use cached remote-tracking refs only",
          },
          {
            name: "pull-ff-only",
            type: "boolean",
            default: true,
            description: "fast-forward clean expected branch",
          },
          {
            name: "check",
            type: "boolean",
            default: false,
            description: "report status without modifying checkouts",
          },
          tableFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
        notes:
          "Pass exactly one of --project or --all-projects. For read-only inspection, use --check --no-fetch.",
      },
      {
        name: "rm",
        summary: "Permanently remove a project from vasco.config.ts and reconcile .gitignore",
        mutates: true,
        confirmation: "yes_required",
        args: [],
        flags: [projectNameFlag, { ...confirmRemoval, description: "confirm permanent removal" }],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
    ],
  },
  {
    name: "worktree",
    summary: "Manage canonical task worktrees (create, list, remove, gc)",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "usage",
    subcommands: [
      {
        name: "create",
        summary: "Create a canonical task worktree",
        mutates: true,
        confirmation: "none",
        args: [{ name: "name", required: true, description: "Task worktree name" }],
        flags: [
          {
            name: "project",
            type: "string",
            description: "registered project owning the worktree (required)",
            required: true,
          },
          {
            name: "branch",
            type: "string",
            description: "local branch to create (default: codex/<name>)",
          },
          {
            name: "from",
            type: "string",
            description: "source ref (default: origin/<default-branch>)",
          },
          {
            name: "no-fetch",
            type: "boolean",
            default: false,
            description: "skip git fetch before creating",
          },
          {
            name: "print-path",
            type: "boolean",
            default: false,
            description: "print ONLY the created path to stdout",
          },
          tableFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "list",
        summary: "List stable and task worktrees with safety status",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [
          tableFormat,
          { name: "project", type: "string", description: "filter by registered project" },
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "remove",
        summary: "Remove a canonical task worktree",
        mutates: true,
        confirmation: "yes_required",
        args: [{ name: "name", required: true, description: "Task worktree name" }],
        flags: [
          {
            name: "project",
            type: "string",
            description: "owning registered project (required)",
            required: true,
          },
          {
            name: "force",
            type: "boolean",
            default: false,
            description: "bypass dirty/unmerged safety checks",
          },
          {
            name: "delete-branch",
            type: "boolean",
            default: false,
            description: "also delete local branch",
          },
          confirmRemoval,
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
      {
        name: "gc",
        summary: "Plan or apply conservative garbage collection of idle worktrees",
        mutates: true,
        confirmation: "dry_run",
        args: [],
        flags: [
          {
            name: "min-age",
            type: "string",
            default: "168h",
            description: "minimum idle age (e.g. 168h, 7d)",
          },
          {
            name: "prune-regenerable",
            type: "boolean",
            default: false,
            description: "allow regenerable caches & nix out-links",
          },
          {
            name: "prune-ignored-path",
            type: "string-list",
            description: "exact repo-relative disposable ignored directory (repeatable)",
          },
          {
            name: "prune-ignored-min-age",
            type: "string",
            default: "336h",
            description: "minimum idle age for declared ignored dirs",
          },
          {
            name: "legacy-root",
            type: "string-list",
            description:
              "absolute directory whose nested legacy worktrees may be evaluated (repeatable)",
          },
          {
            name: "delete-branch",
            type: "boolean",
            default: false,
            description: "also delete merged local branch",
          },
          {
            name: "yes",
            type: "boolean",
            default: false,
            description: "apply removals (default: dry-run)",
          },
          tableFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
      },
    ],
  },
  {
    name: "spec",
    summary: "Manage repository specifications and change packages",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "spec",
    subcommands: [
      {
        name: "init",
        summary: "Initialize repository specifications",
        mutates: true,
        confirmation: "none",
        args: [],
        flags: specOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "new",
        summary: "Create a draft change package",
        mutates: true,
        confirmation: "none",
        args: [{ name: "slug", required: true, description: "Change package slug" }],
        flags: [
          {
            name: "kind",
            type: "string",
            description: `Change kind (${BUILTIN_SPEC_KINDS.values.join(", ")}) or custom kind from specs/vasco-spec.ts`,
            required: true,
          },
          { name: "title", type: "string", description: "Change title" },
          { name: "area", type: "string-list", description: "Affected area" },
          {
            name: "target",
            type: "string-list",
            description: "Living Spec path, e.g. --target=specs/domains/transport.md",
            usage: "[--target=<path>]...",
          },
          {
            name: "ref",
            type: "string-list",
            description:
              "Change or ADR ID, e.g. --ref=adr-a1b2c3 or --ref=repo:chg-k9m2p4. Cite req- IDs in spec.md.",
          },
          ...specTextOutputFlags,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "delta-init",
        summary: "Initialize requirement deltas in a draft change package",
        mutates: true,
        confirmation: "none",
        args: [
          changeId,
          { name: "req-id", required: true, variadic: true, description: "Requirement ID" },
        ],
        flags: specTextOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "index",
        summary: "Index Living Specs and active change packages",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: specTextOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "context",
        summary: "Find specifications and changes relevant to paths",
        mutates: false,
        confirmation: "none",
        args: [
          {
            name: "paths",
            required: true,
            variadic: true,
            description: "Repository-relative paths",
            usage: "<paths...>",
          },
        ],
        flags: specTextOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "query",
        summary: "Search specifications and changes",
        mutates: false,
        confirmation: "none",
        args: [{ name: "term", required: true, description: "Search term" }],
        flags: specOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "status",
        summary: "Report active change package states",
        mutates: false,
        confirmation: "none",
        args: [
          { ...changeId, required: false, description: "Select one active change (JSON only)" },
        ],
        flags: [specBaseFlag, ...specTextOutputFlags, specWorkspaceFlag, summaryFlag],
        notes:
          "An optional change ID selects one row in compact JSON. Omit --summary and --include-text with an ID.",
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "approve",
        summary: "Record approval of an explicitly reviewed change digest",
        mutates: true,
        confirmation: "none",
        args: [changeId],
        flags: [
          {
            name: "digest",
            type: "string",
            description: "Explicitly reviewed digest",
            required: true,
            usage: "--digest=<sha256:...>",
          },
          { name: "by", type: "string", description: "Approver identity", usage: "[--by=<actor>]" },
          ...specTextOutputFlags,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "amend",
        summary: "Amend an approved change and record the reason",
        mutates: true,
        confirmation: "none",
        args: [changeId],
        flags: [
          {
            name: "reason",
            type: "string",
            description: "Amendment reason",
            required: true,
            usage: "--reason=<why>",
          },
          ...specTextOutputFlags,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "close",
        summary: "Close a checkpointed change and stage its package deletion",
        mutates: true,
        confirmation: "none",
        args: [changeId],
        flags: [
          {
            name: "dry-run",
            type: "boolean",
            default: false,
            description:
              "Preview --apply with requirement mappings, patches and before/after diagnostics. Never write or stage files.",
          },
          {
            name: "apply",
            type: "boolean",
            description:
              "Create targets and register new area paths in specs/vasco-spec.ts manually. ADDED appends to a sole target. With multiple targets, place additions manually or get AMBIGUOUS_DELTA_TARGET. MODIFIED/REMOVED use the committed ID and baseline regardless of target order.",
          },
          ...specOutputFlags,
          specWorkspaceFlag,
          {
            name: "allow-open-refs",
            type: "boolean",
            default: false,
            description: "Allow closing with open cross-repo child refs",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes:
          "Without --dry-run, successful close stages package deletion even without --apply. Dry run implies --apply and rejects --no-apply.",
      },
      {
        name: "drop",
        summary: "Drop an active change package without approval or checkpoint",
        mutates: true,
        confirmation: "none",
        args: [changeId],
        flags: [
          {
            name: "reason",
            type: "string",
            description: "Reason for dropping the change",
            usage: "[--reason=<why>]",
          },
          ...specOutputFlags,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes:
          "Removes the active package directory (staging git rm for tracked files) without committing. Emits a Vasco-Dropped trailer.",
      },
      {
        name: "diff",
        summary:
          "Compute range-native Living Spec requirement diff, contract digest, and co-mutation review flags",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [
          {
            name: "base",
            type: "string",
            required: true,
            description: "Base Git ref to diff against (uses merge-base(base, HEAD))",
            usage: "--base=<ref>",
          },
          ...specDiffOutputFlags,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes:
          "Compares Living Specs from merge-base(base, HEAD) to the current working tree. Compatible with Squash & Merge; use --format=markdown for PR/MR comments.",
      },
      {
        name: "history",
        summary: "Read a closed change from Git history",
        mutates: false,
        confirmation: "none",
        args: [changeId],
        flags: specTextOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "check",
        summary: "Check specifications and optionally repair relocated anchors",
        mutates: true,
        confirmation: "none",
        args: [],
        flags: [
          specBaseFlag,
          { name: "strict", type: "boolean", description: "Fail on warnings" },
          { name: "fix-anchors", type: "boolean", description: "Repair relocated anchors" },
          ...specTextOutputFlags,
          {
            name: "diagnostics-only",
            type: "boolean",
            default: false,
            description:
              "Return only JSON findings, anchor fixes and ok (requires JSON, excludes --include-text)",
          },
          requireSpecsFlag,
          specWorkspaceFlag,
          {
            name: "allow-warning",
            type: "string-list",
            description:
              "Repeatable warning code to exempt from --strict (one uppercase code per flag)",
            usage: "[--allow-warning=<CODE>]...",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes: "Read-only unless --fix-anchors is passed.",
      },
      {
        name: "check-diff",
        summary: "Check spec lifecycle constraints across a Git range",
        mutates: false,
        confirmation: "none",
        args: [{ name: "range", required: true, description: "Git revision range" }],
        flags: specOutputFlags,
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "eval-bundle",
        summary: "Evaluate a preloaded spec bundle without repository discovery",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [
          {
            name: "stdin",
            type: "boolean",
            description: "Read preloaded JSON bundle from stdin",
            required: true,
          },
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes: "Always emits JSON, including source text.",
      },
      {
        name: "audit",
        summary: "Audit specification hygiene and verification evidence",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [...specTextOutputFlags, summaryFlag],
        notes: "--summary includes coverage and signed per-file headroom against L1 limits.",
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "check-anchors",
        summary: "Preflight proposed verification anchors without executing tests or editing specs",
        mutates: false,
        confirmation: "none",
        args: [
          {
            name: "anchor",
            required: false,
            variadic: true,
            description:
              "test:<identity>, story:<path>::<export>, check:<recipe>, or manual:<note>",
            usage: "[<anchor...>]",
          },
        ],
        flags: [
          docFormat,
          {
            name: "all",
            type: "boolean",
            description: "Check all live verification anchors instead of positional anchors",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
    ],
  },
  {
    name: "hook",
    summary: "Run built-in agent safety hooks (pre-tool-use)",
    mutates: false,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "hook",
    subcommands: [
      {
        name: "pre-tool-use",
        summary:
          "Runs the built-in TypeScript/Bun PreToolUse safety guardrail reading JSON from stdin.",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [
          {
            name: "policy",
            type: "string",
            default: "combined",
            description: "Select the hook policy",
            choices: ["combined", "git", "worktree"],
            usage: "[--policy=combined|git|worktree]",
          },
        ],
        exitCodes: EXIT_CODES,
        help: "usage",
        parser: "hook",
        notes:
          "Hook decisions are returned through the hook protocol, including denials on exit 0.",
      },
    ],
  },
  {
    name: "schema",
    summary: "Inspect the machine-readable CLI command registry",
    mutates: false,
    confirmation: "none",
    args: [
      { name: "cmd", required: false, description: "Command name" },
      { name: "sub", required: false, description: "Subcommand name" },
    ],
    flags: [
      {
        name: "format",
        type: "string",
        default: "json",
        description: "json|human",
        choices: ["json", "human"],
        usage: "[--format=json|human]",
      },
    ],
    exitCodes: EXIT_CODES,
    help: "usage",
  },
  {
    name: "doc",
    summary: "Explore repository Markdown and specification references",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "subcommands",
    subcommands: [
      {
        name: "outline",
        summary: "List heading sections and normative requirement spans",
        mutates: false,
        confirmation: "none",
        args: [{ name: "file", required: true, description: "Repository-relative Markdown file" }],
        flags: [docFormat],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "show",
        summary: "Resolve a document, section, or specification symbol",
        mutates: false,
        confirmation: "none",
        args: [
          {
            name: "target",
            required: true,
            description: "Path, path#anchor, requirement ID/alias, ADR or change ID",
          },
        ],
        flags: [
          {
            name: "span-only",
            type: "boolean",
            default: false,
            description: "Omit the Markdown source slice",
          },
          docFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes:
          "Missing targets and ambiguous symbols exit 1; use a specific file or fragment to disambiguate.",
      },
      {
        name: "find",
        summary: "Search document regions and filter by specification metadata",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [
          {
            name: "text",
            type: "string",
            description: "Case-insensitive substring (exact symbols rank first)",
          },
          {
            name: "scope",
            type: "string",
            default: "all",
            choices: ["all", "specs", "docs"],
            description:
              "Logical scope (all Markdown, Spec Set or other docs), independent of directory prefix. JSON results are in .matches.",
            usage: "[--scope=all|specs|docs]",
          },
          {
            name: "area",
            type: "string-list",
            description: "Match any named area (comma-separated or repeatable)",
            usage: "[--area=a,b]",
          },
          {
            name: "status",
            type: "string",
            choices: ["draft", "current", "deprecated", "historical"],
            description: "Document status",
            usage: "[--status=draft|current|deprecated|historical]",
          },
          {
            name: "kind",
            type: "string",
            choices: ["living", "adr", "change", "doc"],
            description: "Document kind",
            usage: "[--kind=living|adr|change|doc]",
          },
          {
            name: "unverified",
            type: "boolean",
            default: false,
            description: "Only normative blocks without Verified-by anchors",
          },
          {
            name: "in",
            type: "string",
            choices: ["headings", "requirements", "frontmatter", "body"],
            description: "Restrict search to one document region",
            usage: "[--in=headings|requirements|frontmatter|body]",
          },
          docFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "refs",
        summary: "Find incoming Markdown and specification references",
        mutates: false,
        confirmation: "none",
        args: [
          {
            name: "target",
            required: true,
            description: "Specification symbol, document path/fragment, or code/test path",
          },
        ],
        flags: [docFormat],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "new",
        summary: "Scaffold an ordinary Markdown document and refresh its nearest managed index",
        mutates: true,
        confirmation: "dry_run",
        args: [
          { name: "path", required: true, description: "New repository-relative Markdown file" },
        ],
        flags: [
          {
            name: "description",
            type: "string",
            required: true,
            description: "Document description",
          },
          {
            name: "status",
            type: "string",
            default: "current",
            choices: ["draft", "current", "deprecated", "historical"],
            description: "Document status",
            usage: "[--status=draft|current|deprecated|historical]",
          },
          { name: "category", type: "string", description: "Optional documentation category" },
          {
            name: "title",
            type: "string",
            description: "Document heading (default: from filename)",
          },
          dryRunFlag,
          docFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes:
          "Refuses existing paths, symlinks and Spec Set files; never creates indexes implicitly.",
      },
      {
        name: "mv",
        summary: "Move an ordinary Markdown document and transactionally update repository links",
        mutates: true,
        confirmation: "dry_run",
        args: [
          {
            name: "old-path",
            required: true,
            description: "Existing repository-relative Markdown file",
          },
          {
            name: "new-path",
            required: true,
            description: "New repository-relative Markdown file",
          },
        ],
        flags: [
          dryRunFlag,
          {
            name: "plan-digest",
            type: "string",
            description: "Require the exact SHA-256 plan digest from a dry run",
            usage: "[--plan-digest <sha256>]",
          },
          docFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
        notes:
          "Refuses Spec Set paths and protected inbound links; reports remaining literal mentions without editing source code.",
      },
    ],
  },
  {
    name: "check",
    summary: "Check specification and documentation hygiene across the repository",
    mutates: false,
    confirmation: "none",
    args: [],
    flags: [
      {
        name: "only",
        type: "string",
        description: "Comma-separated subset of spec,doc,index,fmt,ratchet (default: all)",
        usage: "[--only=spec,doc,index,fmt,ratchet]",
      },
      {
        name: "ratchet-snapshot",
        type: "string",
        default: "commit",
        choices: ["commit", "staged"],
        description: "Git snapshot evaluated by the ratchet sub-check: commit or staged",
        usage: "[--ratchet-snapshot=commit|staged]",
      },
      {
        name: "changed",
        type: "boolean",
        description:
          "Report changed (working tree vs HEAD, including untracked) and related files; --base adds the branch diff. CI gates must run full vasco check, never --changed.",
      },
      specBaseFlag,
      { name: "strict", type: "boolean", description: "Fail on warnings; advisories never block" },
      {
        name: "strict-specs",
        type: "boolean",
        description: "Fail on spec sub-check warnings only",
      },
      {
        name: "allow-warning",
        type: "string-list",
        description:
          "Repeatable warning code to exempt from --strict (one uppercase code per flag)",
        usage: "[--allow-warning=<CODE>]...",
      },
      requireSpecsFlag,
      docFormat,
      specWorkspaceFlag,
    ],
    exitCodes: EXIT_CODES,
    help: "flags",
    notes:
      "Checks the full graphs before filtering. CI gates must run full vasco check, never --changed.",
  },
  {
    name: "fix",
    summary: "Refresh managed documentation indexes and normalize safe Markdown whitespace",
    mutates: true,
    confirmation: "dry_run",
    args: [
      {
        name: "paths",
        required: false,
        variadic: true,
        description: "Repository-relative file or directory prefixes (default: all)",
      },
    ],
    flags: [
      {
        name: "only",
        type: "string",
        default: "index,fmt",
        description: "Comma-separated subset of index,fmt",
        usage: "[--only=index,fmt]",
      },
      {
        name: "include-protected",
        type: "boolean",
        default: false,
        description:
          "Allow digest-preserving Living Spec whitespace edits (never change packages or protected indexes' managed blocks)",
      },
      dryRunFlag,
      docFormat,
    ],
    exitCodes: EXIT_CODES,
    help: "flags",
    notes:
      "Independent safe edits continue when other files are skipped. Never repairs spec anchors or rewrites spec.ts.",
  },
  {
    name: "ratchet",
    summary: "Evaluate, tighten, and govern deterministic monotonic ratchets",
    mutates: true,
    confirmation: "none",
    args: [],
    flags: [],
    exitCodes: EXIT_CODES,
    help: "subcommands",
    subcommands: [
      {
        name: "snapshot",
        summary: "Report the deterministic Git tree OID for commit or staged snapshots",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [ratchetSnapshotFlag, tableFormat],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "check",
        summary: "Evaluate declared ratchets and verify governed transitions against base",
        mutates: false,
        confirmation: "none",
        args: [],
        flags: [specBaseFlag, ratchetSnapshotFlag, tableFormat],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "tighten",
        summary: "Tighten strictly improved ratchet bounds in the working-tree baseline file",
        mutates: true,
        confirmation: "dry_run",
        args: [],
        flags: [
          ratchetSnapshotFlag,
          {
            name: "ratchet",
            type: "string-list",
            description: "Ratchet ID to tighten (repeatable; default: all)",
            usage: "[--ratchet=<id>]...",
          },
          dryRunFlag,
          tableFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
      {
        name: "approve",
        summary:
          "Append an explicit human-approved governed transition record to the baseline file",
        mutates: true,
        confirmation: "none",
        args: [{ name: "id", required: true, description: "Ratchet ID with a pending transition" }],
        flags: [
          {
            name: "digest",
            type: "string",
            required: true,
            description: "Explicitly reviewed transition digest",
            usage: "--digest=<sha256:...>",
          },
          {
            name: "reason",
            type: "string",
            required: true,
            description: "Non-empty single-line reason for the governed transition",
            usage: "--reason=<text>",
          },
          {
            name: "by",
            type: "string",
            description: "Approver identity",
            usage: "[--by=<identity>]",
          },
          specBaseFlag,
          ratchetSnapshotFlag,
          tableFormat,
        ],
        exitCodes: EXIT_CODES,
        help: "flags",
      },
    ],
  },
] as const satisfies readonly CommandSpec[];

// A handler must exist for every leaf in this registry, and for no other path.
type RegisteredRoot = (typeof COMMANDS)[number];
type LeafRoute<C extends RegisteredRoot> = C extends {
  readonly subcommands: readonly CommandSpec[];
}
  ? `${C["name"]} ${C["subcommands"][number]["name"]}`
  : C["name"];
export type CommandRoute = LeafRoute<RegisteredRoot>;

function commandNames(commands: readonly CommandSpec[]): string[] {
  return commands.map((command) => command.name);
}

function findCommand(commands: readonly CommandSpec[], name: string): CommandSpec | undefined {
  return commands.find((command) => command.name === name);
}

function suggestCommand(commands: readonly CommandSpec[], name: string): string | undefined {
  return didYouMean(name, commandNames(commands));
}

export function acceptsPositionals(command: CommandSpec, positionals: readonly string[]): boolean {
  const min = command.args.filter((arg) => arg.required).length;
  const max = command.args.some((arg) => arg.variadic) ? Infinity : command.args.length;
  return positionals.length >= min && positionals.length <= max;
}

function argumentUsage(arg: ArgumentSpec): string {
  const value = `<${arg.name}>${arg.variadic ? "..." : ""}`;
  return arg.usage ?? (arg.required ? value : `[${value}]`);
}

function flagUsage(flag: CommandFlagSpec): string {
  if (flag.usage !== undefined) return flag.usage;
  const value = `--${flag.name}${flag.type === "boolean" ? "" : `=<${flag.name}>`}`;
  return (flag.required ? value : `[${value}]`) + (flag.type === "string-list" ? "..." : "");
}

export function commandUsage(command: CommandSpec, parent?: string): string {
  const label = parent === undefined ? `vasco ${command.name}` : `vasco ${parent} ${command.name}`;
  if (command.subcommands)
    return `${label} <${commandNames(command.subcommands).join("|")}> [flags]`;
  return [label, ...command.args.map(argumentUsage), ...command.flags.map(flagUsage)]
    .filter(Boolean)
    .join(" ");
}

export function renderRootHelp(version: string): string {
  return `vasco ${version} — multi-repo Git workspace & worktree hygiene CLI (Bun/TS)

Usage:
  vasco [--root <path>] <command> [subcommand] [flags]

Commands:
${COMMANDS.map(({ name, summary }) => `  ${name.padEnd(14)}${summary}`).join("\n")}

Global flags:
  ${ROOT_FLAG.usage.padEnd(14)}${ROOT_FLAG.description}
  ${[...HELP_FLAG.aliases, `--${HELP_FLAG.name}`].join(", ").padEnd(14)}${HELP_FLAG.description}
`;
}

export function renderCommandHelp(command: CommandSpec, parent?: string): string {
  if (command.subcommands && command.help === "spec") {
    return (
      "Usage (global --root <dir> supported):\n" +
      command.subcommands.map((sub) => `  ${commandUsage(sub, command.name)}\n`).join("")
    );
  }
  if (command.subcommands && command.help === "hook") {
    return (
      "Usage:\n" +
      command.subcommands.map((sub) => `  ${commandUsage(sub, command.name)}\n`).join("") +
      "\n" +
      command.subcommands.map((sub) => `${sub.summary}\n`).join("")
    );
  }
  const usage = `Usage: ${commandUsage(command, parent)}\n`;
  if (command.subcommands && command.help === "subcommands") {
    return (
      usage +
      "\nSubcommands:\n" +
      command.subcommands.map(({ name, summary }) => `  ${name.padEnd(10)}${summary}\n`).join("")
    );
  }
  if (command.help === "flags")
    return usage + command.flags.map((flag) => `  --${flag.name}  ${flag.description}\n`).join("");
  return usage;
}

function extractGlobalRoot(argv: readonly string[]): {
  readonly root: string | undefined;
  readonly rest: readonly string[];
} {
  const rest: string[] = [];
  let root: string | undefined;
  const flag = `--${ROOT_FLAG.name}`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === flag && i + 1 < argv.length) {
      root = argv[i + 1];
      i++;
      continue;
    }
    if (arg.startsWith(flag + "=")) {
      root = arg.slice(flag.length + 1);
      continue;
    }
    rest.push(arg);
  }
  return { root, rest };
}

export interface CommandInvocation {
  readonly kind: "command";
  readonly root: string | undefined;
  readonly route: CommandRoute;
  readonly command: CommandSpec;
  readonly parsed: ParsedArgs;
}

type UsageError =
  | { readonly kind: "diagnostics"; readonly diagnostics: readonly Diagnostic[] }
  | { readonly kind: "error"; readonly text: string };

export type CliInvocation =
  | CommandInvocation
  | { readonly kind: "help"; readonly text: string }
  | UsageError;

function unknownCommand(name: string, parent?: CommandSpec): UsageError {
  const commands = parent?.subcommands ?? COMMANDS;
  if (parent?.help === "hook") {
    return {
      kind: "error",
      text: `error: unknown hook subcommand ${JSON.stringify(name)} (expected ${commandNames(commands).join(", ")})\n`,
    };
  }
  const suggestion = suggestCommand(commands, name);
  const suggest = suggestion === undefined ? {} : { didYouMean: suggestion };
  const label = parent ? `vasco ${parent.name}` : "vasco";
  const diagnostic =
    parent?.help === "spec"
      ? createDiagnostic({
          code: "UNKNOWN_COMMAND",
          file: "<argv>",
          message: `Unknown spec subcommand: ${name}`,
          ...suggest,
          fix: "Run `vasco spec --help`.",
        })
      : createDiagnostic({
          code: parent ? "UNKNOWN_SUBCOMMAND" : "UNKNOWN_COMMAND",
          file: "<argv>",
          field: "argv[0]",
          message: `Unknown \`${label}\` ${parent ? "subcommand" : "command"}.`,
          got: name,
          expected: commandNames(commands).join(" | "),
          ...suggest,
          fix: parent
            ? suggestion
              ? `Did you mean \`${label} ${suggestion}\`?`
              : `Run \`${label} --help\`.`
            : suggestion
              ? `Did you mean \`vasco ${suggestion}\`? Run \`vasco --help\` for all commands.`
              : "Run `vasco --help` to list valid commands.",
        });
  return { kind: "diagnostics", diagnostics: [diagnostic] };
}

// Hook argv predates parseFlags. Preserve its strict token grammar and plain
// error text, then use the common parser for the declared string flag/default.
function checkHookArgv(command: CommandSpec, argv: readonly string[]): UsageError | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const flag = command.flags.find(
      (spec) => arg === `--${spec.name}` || arg.startsWith(`--${spec.name}=`),
    );
    if (flag && arg === `--${flag.name}` && i + 1 < argv.length) {
      i++;
      continue;
    }
    if (flag && arg.startsWith(`--${flag.name}=`)) continue;
    return { kind: "error", text: `error: unknown flag ${JSON.stringify(arg)}\n` };
  }
}

// Registry-level checks shared by every leaf: enumerated flag values, and
// positionals on leaves that declare none. Leaves with declared arguments keep
// their targeted arity guidance in the handler.
function invalidInvocation(
  command: CommandSpec,
  route: string,
  parsed: ParsedArgs,
): UsageError | undefined {
  const label = `vasco ${route}`;
  for (const flag of command.flags) {
    const value = parsed.strings[flag.name];
    if (flag.choices === undefined || value === undefined || flag.choices.includes(value)) continue;
    return {
      kind: "diagnostics",
      diagnostics: [
        createDiagnostic({
          code: "INVALID_FLAG_VALUE",
          file: "<argv>",
          field: `--${flag.name}`,
          message: `Invalid value for \`--${flag.name}\` on \`${label}\`.`,
          got: value,
          expected: flag.choices.join(" | "),
          fix: `Pass \`--${flag.name}=${flag.choices[0] ?? ""}\` or another listed value.`,
        }),
      ],
    };
  }
  if (command.parser !== "hook" && command.args.length === 0 && parsed.positionals.length > 0)
    return {
      kind: "diagnostics",
      diagnostics: [
        createDiagnostic({
          code: "UNEXPECTED_ARGUMENT",
          file: "<argv>",
          field: "positionals[0]",
          message: `\`${label}\` takes no positional arguments.`,
          got: parsed.positionals.join(" "),
          expected: commandUsage(command, route.includes(" ") ? route.split(" ")[0] : undefined),
          fix: `Run \`${label} --help\`.`,
        }),
      ],
    };
  return undefined;
}

/** Resolve a CLI path, apply the declared parser and help policy, then dispatch only a known leaf. */
export function resolveInvocation(argv: readonly string[], version: string): CliInvocation {
  const { root, rest } = extractGlobalRoot(argv);
  const first = rest[0];
  if (first === undefined || isHelpFlag(first))
    return { kind: "help", text: renderRootHelp(version) };

  const versionAlias =
    first === `--${VERSION_ALIAS.name}` || VERSION_ALIAS.aliases.some((alias) => alias === first);
  let command = findCommand(COMMANDS, versionAlias ? VERSION_ALIAS.name : first);
  if (!command) return unknownCommand(first);
  let tail = versionAlias ? [] : rest.slice(1);
  let parent: string | undefined;
  if (command.subcommands) {
    const sub = tail[0];
    if (sub === undefined || isHelpFlag(sub) || (command.help === "spec" && sub === ""))
      return { kind: "help", text: renderCommandHelp(command) };
    const child = findCommand(command.subcommands, sub);
    if (!child) return unknownCommand(sub, command);
    parent = command.name;
    command = child;
    tail = tail.slice(1);
  }
  // Both segments came from registry lookups, not arbitrary argv.
  const route = (parent ? `${parent} ${command.name}` : command.name) as CommandRoute;
  if (command.parser === "hook") {
    if (tail.some(isHelpFlag)) return { kind: "help", text: renderCommandHelp(command, parent) };
    const error = checkHookArgv(command, tail);
    if (error) return error;
  }
  const result = parseFlags(tail, command.flags, `vasco ${route}`);
  if (!result.ok) return { kind: "diagnostics", diagnostics: result.diagnostics };
  if (result.parsed.helpRequested)
    return { kind: "help", text: renderCommandHelp(command, parent) };
  const invalid = invalidInvocation(command, route, result.parsed);
  if (invalid) return invalid;
  return { kind: "command", root, route, command, parsed: result.parsed };
}

export interface CommandSchema {
  readonly name: string;
  readonly summary: string;
  readonly mutates: boolean;
  readonly confirmation: Confirmation;
  readonly args: readonly ArgumentSpec[];
  readonly flags: readonly CommandFlagSpec[];
  readonly exitCodes: typeof EXIT_CODES;
  readonly usage: string;
  readonly notes?: string;
  readonly subcommands?: readonly CommandSchema[];
}

export interface CliSchema {
  readonly features: readonly string[];
  readonly global_flags: readonly CommandFlagSpec[];
  readonly exit_codes: typeof EXIT_CODES;
  readonly commands: readonly CommandSchema[];
}

export function describeCommand(command: CommandSpec, parent?: string): CommandSchema {
  return {
    name: command.name,
    summary: command.summary,
    mutates: command.mutates,
    confirmation: command.confirmation,
    args: command.args,
    flags: command.flags,
    exitCodes: command.exitCodes,
    usage: commandUsage(command, parent),
    ...(command.notes === undefined ? {} : { notes: command.notes }),
    ...(command.subcommands === undefined
      ? {}
      : { subcommands: command.subcommands.map((sub) => describeCommand(sub, command.name)) }),
  };
}

export function describeCli(features: readonly string[]): CliSchema {
  return {
    features,
    global_flags: GLOBAL_FLAGS,
    exit_codes: EXIT_CODES,
    commands: COMMANDS.map((command) => describeCommand(command)),
  };
}

/** Schema targets use exactly the same lookup and suggestion candidates as dispatch. */
export function describeTarget(
  name: string,
  sub?: string,
):
  | { readonly ok: true; readonly schema: CommandSchema }
  | { readonly ok: false; readonly diagnostic: Diagnostic } {
  const command = findCommand(COMMANDS, name);
  if (command && sub === undefined) return { ok: true, schema: describeCommand(command) };
  const child =
    command && sub !== undefined ? findCommand(command.subcommands ?? [], sub) : undefined;
  if (command && child) return { ok: true, schema: describeCommand(child, command.name) };

  const commands = command ? (command.subcommands ?? []) : COMMANDS;
  const unknown = command ? (sub ?? "") : name;
  const suggestion = suggestCommand(commands, unknown);
  const prefix = command ? `vasco schema ${command.name}` : "vasco schema";
  return {
    ok: false,
    diagnostic: createDiagnostic({
      code: "UNKNOWN_COMMAND",
      file: "<argv>",
      field: command ? "positionals[1]" : "positionals[0]",
      message: command
        ? `Unknown \`vasco ${command.name}\` subcommand.`
        : "Unknown `vasco` command.",
      got: unknown,
      expected: commands.length ? commandNames(commands).join(" | ") : "no subcommands",
      ...(suggestion === undefined ? {} : { didYouMean: suggestion }),
      fix: suggestion
        ? `Did you mean \`${prefix} ${suggestion}\`?`
        : `Run \`${prefix}\` to inspect available commands.`,
    }),
  };
}
