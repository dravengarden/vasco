// Vasco v1 (TypeScript / Bun 1.4.5) — multi-repo Git workspace, Git-guard,
// state-free worktree hygiene, and inert TS contract CLI.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import {
  createDiagnostic,
  didYouMean,
  hasDiagnosticErrors,
  lintContractJsdoc,
  WORK_ITEM_RECIPES,
  type Diagnostic,
  type WorkItemRecipe,
} from "./dsl/index.ts";
import { runGitHookMain } from "../plugins/vasco-hooks/hooks/pre-tool-use-git.ts";
import { runWorktreeHookMain } from "../plugins/vasco-hooks/hooks/pre-tool-use-worktree.ts";
import { runPreToolUseHookMain } from "../plugins/vasco-hooks/hooks/pre-tool-use.ts";
import { parseFlags, type FlagSpec } from "./cli/parser.ts";
import {
  isBrokenPipe,
  parseOutputFormat,
  prepareOutputDrain,
  printDiagnostics,
  printJson,
  printTable,
} from "./cli/output.ts";
import { gitOut } from "./core/git.ts";
import { inspectGuards, installGuards, removeGuards, type GuardStatus } from "./core/guard.ts";
import {
  addProject,
  checkProjectIndexParity,
  isNormalCheckout,
  removeProject,
  resolveProjectCheckoutPath,
  setupProjects,
  syncProjectIndex,
  updateOneProject,
} from "./core/projects.ts";
import {
  LEGACY_LATTICE_ROOT_ENV,
  LEGACY_LASSO_ROOT_ENV,
  LEGACY_ROOT_ENV,
  loadWorkspace,
  PROJECTS_DIR,
  resolveWorkspaceDefaultBranch,
  resolveWorkspaceMainRoot,
  resolveWorkspaceName,
  ROOT_ENV,
  type LoadedWorkspace,
} from "./core/root.ts";
import {
  activeWorkItemDir,
  createWorkItem,
  listActiveWorkItems,
  loadWorkItem,
  removeWorkItem,
  validateAllWorkItems,
  workItemToWireJson,
} from "./core/work-items.ts";
import {
  createWorktree,
  LEGACY_LATTICE_SESSION_ROOT_ENV,
  LEGACY_LASSO_SESSION_ROOT_ENV,
  LEGACY_LATTICE_WORKTREE_ROOT_ENV,
  LEGACY_LASSO_WORKTREE_ROOT_ENV,
  LEGACY_SESSION_ROOT_ENV,
  LEGACY_WORKTREE_ROOT_ENV,
  listWorktrees,
  MATRIX_SESSION_ROOT_ENV,
  parseDurationMs,
  planGC,
  removeWorktree,
  resolveSessionRoots,
  resolveWorktreeRoot,
  runGC,
  SESSION_ROOT_ENV,
  WORKTREE_ROOT_ENV,
  type WorktreeRepo,
} from "./core/worktree.ts";
import * as spec from "./spec/index.ts";
import { renderLegacyWorkItemYaml } from "./legacy/yaml.ts";

// Injected via `bun build --define` in Nix packages; defaults identify local dev runs.
declare const VASCO_BUILD_VERSION: string | undefined;
declare const VASCO_BUILD_REVISION: string | undefined;

const VERSION = typeof VASCO_BUILD_VERSION === "string" ? VASCO_BUILD_VERSION : "1.0.0-dev";
const BUILD_REVISION = typeof VASCO_BUILD_REVISION === "string" ? VASCO_BUILD_REVISION : "unknown";
const API_VERSION = 2;
const FEATURES = [
  "bun-ts",
  "ts-contracts",
  "legacy-toml-yaml",
  "dsl-v1",
  "validate",
  "doctor",
  "worktree-print-path",
  "spec-v1",
] as const;

const ROOT_COMMANDS = [
  "version",
  "doctor",
  "validate",
  "setup",
  "guard",
  "project",
  "worktree",
  "work-item",
  "spec",
  "hook",
] as const;

function printRootHelp(): void {
  process.stdout.write(`vasco ${VERSION} — multi-repo Git workspace & worktree hygiene CLI (Bun/TS)

Usage:
  vasco [--root <path>] <command> [subcommand] [flags]

Commands:
  version       Print CLI, API, runtime, and source revision versions
  doctor        Diagnose workspace root, env precedence, format, and toolchain
  validate      Validate workspace contracts & read-only index parity (zero writes)
  setup         Bootstrap stable clones for external projects + install Git guards
  guard         Install, inspect, or remove runtime-agnostic POSIX Git safety hooks
  project       Manage registered projects (list, path, add, update, rm, sync-index)
  worktree      Manage canonical task worktrees (create, list, remove, gc)
  work-item     Manage minimal durable work items (list, new, show, path, validate, rm)
  spec          Manage repository specifications and change packages
  hook          Run built-in agent safety hooks (pre-tool-use)

Global flags:
  --root <dir>  Workspace root (overrides VASCO_ROOT / LASSO_ROOT / COLUMBUS_ROOT and cwd discovery)
  -h, --help    Show help
`);
}

function extractGlobalRoot(argv: readonly string[]): {
  readonly root?: string;
  readonly rest: readonly string[];
} {
  const rest: string[] = [];
  let root: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--root" && i + 1 < argv.length) {
      root = argv[i + 1];
      i++;
      continue;
    }
    if (arg.startsWith("--root=")) {
      root = arg.slice("--root=".length);
      continue;
    }
    rest.push(arg);
  }
  return root !== undefined ? { root, rest } : { rest };
}

// Diagnostics were already emitted; unwind to the stdio drain instead of
// exiting immediately and risking truncation of a large error report.
class ReportedCliError extends Error {}

function requireValidWorkspace(explicitRoot?: string): LoadedWorkspace {
  const loaded = loadWorkspace(explicitRoot);
  if (loaded.diagnostics.length > 0) {
    printDiagnostics(loaded.diagnostics, "table");
    throw new ReportedCliError();
  }
  return loaded;
}

function filterProjectNames(all: readonly string[], only: readonly string[]): readonly string[] {
  if (only.length === 0) return all;
  const known = new Set(all);
  const want = new Set<string>();
  for (const name of only) {
    if (!known.has(name)) {
      const suggestion = didYouMean(name, all);
      throw new Error(
        `unknown project in --only: ${JSON.stringify(name)}${suggestion !== undefined ? ` (did you mean ${JSON.stringify(suggestion)}?)` : ""}`,
      );
    }
    want.add(name);
  }
  return all.filter((n) => want.has(n));
}

async function resolveStableDir(
  loaded: LoadedWorkspace,
  mainRoot: string,
  name: string,
): Promise<string> {
  const local = join(loaded.root, PROJECTS_DIR, name);
  if (isNormalCheckout(local)) return local;
  const main = join(mainRoot, PROJECTS_DIR, name);
  if (isNormalCheckout(main)) return main;
  return local;
}

async function resolveWorktreeRepo(
  loaded: LoadedWorkspace,
  projectName: string,
): Promise<WorktreeRepo> {
  const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
  const wsName = resolveWorkspaceName(loaded, mainRoot);
  if (projectName === wsName) {
    return {
      project: wsName,
      repo: loaded.root,
      stable: mainRoot,
      defaultBranch: await resolveWorkspaceDefaultBranch(loaded.root),
    };
  }
  const p = loaded.projects[projectName];
  if (p === undefined) {
    const allValid = [wsName, ...loaded.projectNames];
    const suggestion = didYouMean(projectName, allValid);
    throw new Error(
      `unknown project ${JSON.stringify(projectName)}${suggestion !== undefined ? ` (did you mean ${JSON.stringify(suggestion)}?)` : ""}`,
    );
  }
  if (p.kind === "external") {
    const stable = await resolveStableDir(loaded, mainRoot, projectName);
    if (!isNormalCheckout(stable)) {
      throw new Error(
        `${projectName} has no stable checkout; run \`vasco setup --only=${projectName}\``,
      );
    }
    return { project: projectName, repo: stable, stable, defaultBranch: p.defaultBranch };
  }
  return {
    project: projectName,
    repo: loaded.root,
    stable: "",
    defaultBranch: await resolveWorkspaceDefaultBranch(loaded.root),
  };
}

async function allWorktreeRepos(loaded: LoadedWorkspace): Promise<readonly WorktreeRepo[]> {
  const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
  const wsName = resolveWorkspaceName(loaded, mainRoot);
  const repos: WorktreeRepo[] = [
    {
      project: wsName,
      repo: loaded.root,
      stable: mainRoot,
      defaultBranch: await resolveWorkspaceDefaultBranch(loaded.root),
    },
  ];
  for (const name of loaded.projectNames) {
    const p = loaded.projects[name];
    if (p === undefined || p.kind !== "external") continue;
    const stable = await resolveStableDir(loaded, mainRoot, name);
    if (!isNormalCheckout(stable)) continue;
    repos.push({
      project: name,
      repo: stable,
      stable,
      defaultBranch: p.defaultBranch,
    });
  }
  return repos;
}

async function handleVersion(argv: readonly string[]): Promise<number> {
  const specs: readonly FlagSpec[] = [
    { name: "format", type: "string", default: "table", description: "table|json|yaml" },
  ];
  const parsed = parseFlags(argv, specs, "vasco version");
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  if (parsed.parsed.helpRequested) {
    process.stdout.write("Usage: vasco version [--format=table|json]\n");
    return 0;
  }
  const format = parseOutputFormat(parsed.parsed.strings.format);
  const info = {
    version: VERSION,
    api_version: API_VERSION,
    build_revision: BUILD_REVISION,
    runtime: `bun ${Bun.version}`,
    features: [...FEATURES],
  };
  if (format === "json") {
    printJson(info);
  } else {
    process.stdout.write(
      `vasco ${info.version} (API ${info.api_version}, revision ${info.build_revision}, ${info.runtime})\n`,
    );
  }
  return 0;
}

async function handleDoctor(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const specs: readonly FlagSpec[] = [
    { name: "format", type: "string", default: "table", description: "table|json" },
  ];
  const parsed = parseFlags(argv, specs, "vasco doctor");
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  if (parsed.parsed.helpRequested) {
    process.stdout.write("Usage: vasco doctor [--format=table|json]\n");
    return 0;
  }
  const format = parseOutputFormat(parsed.parsed.strings.format);
  const loaded = loadWorkspace(explicitRoot);
  const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
  const tsgoProbe = Bun.spawn(["sh", "-c", "command -v tsgo >/dev/null 2>&1"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const tsgoAvailable = (await tsgoProbe.exited) === 0;

  const report = {
    version: VERSION,
    api_version: API_VERSION,
    build_revision: BUILD_REVISION,
    runtime: `bun ${Bun.version}`,
    workspace_root: loaded.root,
    workspace_root_source: loaded.rootSource,
    workspace_main_root: mainRoot,
    workspace_format: loaded.format,
    workspace_name: loaded.workspace.name,
    registered_projects: loaded.projectNames.length,
    worktree_root: resolveWorktreeRoot(),
    session_roots: [...resolveSessionRoots()],
    env: {
      [ROOT_ENV]: process.env[ROOT_ENV] ?? "",
      [LEGACY_LATTICE_ROOT_ENV]: process.env[LEGACY_LATTICE_ROOT_ENV] ?? "",
      [LEGACY_LASSO_ROOT_ENV]: process.env[LEGACY_LASSO_ROOT_ENV] ?? "",
      [LEGACY_ROOT_ENV]: process.env[LEGACY_ROOT_ENV] ?? "",
      [WORKTREE_ROOT_ENV]: process.env[WORKTREE_ROOT_ENV] ?? "",
      [LEGACY_LATTICE_WORKTREE_ROOT_ENV]: process.env[LEGACY_LATTICE_WORKTREE_ROOT_ENV] ?? "",
      [LEGACY_LASSO_WORKTREE_ROOT_ENV]: process.env[LEGACY_LASSO_WORKTREE_ROOT_ENV] ?? "",
      [LEGACY_WORKTREE_ROOT_ENV]: process.env[LEGACY_WORKTREE_ROOT_ENV] ?? "",
      [SESSION_ROOT_ENV]: process.env[SESSION_ROOT_ENV] ?? "",
      [LEGACY_LATTICE_SESSION_ROOT_ENV]: process.env[LEGACY_LATTICE_SESSION_ROOT_ENV] ?? "",
      [LEGACY_LASSO_SESSION_ROOT_ENV]: process.env[LEGACY_LASSO_SESSION_ROOT_ENV] ?? "",
      [MATRIX_SESSION_ROOT_ENV]: process.env[MATRIX_SESSION_ROOT_ENV] ?? "",
      [LEGACY_SESSION_ROOT_ENV]: process.env[LEGACY_SESSION_ROOT_ENV] ?? "",
    },
    capabilities: {
      inert_validate: true,
      tsgo_typecheck: tsgoAvailable ? "available" : "unavailable (runtime-only host)",
    },
    diagnostics_count: loaded.diagnostics.length,
  };

  if (format === "json") {
    printJson(report);
  } else {
    printTable(
      "Vasco doctor",
      ["check", "value"],
      [
        ["version", `${report.version} (API ${report.api_version}, rev ${report.build_revision})`],
        ["runtime", report.runtime],
        ["workspace_root", `${report.workspace_root} (via ${report.workspace_root_source})`],
        ["workspace_main_root", report.workspace_main_root],
        ["format", report.workspace_format],
        ["projects", String(report.registered_projects)],
        ["worktree_root", report.worktree_root],
        ["session_roots", report.session_roots.join(", ") || "(none)"],
        ["tsgo", report.capabilities.tsgo_typecheck],
        ["diagnostics", String(report.diagnostics_count)],
      ],
    );
    if (loaded.diagnostics.length > 0) {
      printDiagnostics(loaded.diagnostics, "table");
    }
  }
  return loaded.diagnostics.length > 0 ? 1 : 0;
}

async function handleValidate(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const specs: readonly FlagSpec[] = [
    { name: "format", type: "string", default: "table", description: "table|json" },
    {
      name: "typecheck",
      type: "boolean",
      default: false,
      description: "also run tsgo --noEmit when available",
    },
  ];
  const parsed = parseFlags(argv, specs, "vasco validate");
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  if (parsed.parsed.helpRequested) {
    process.stdout.write("Usage: vasco validate [--format=table|json] [--typecheck]\n");
    return 0;
  }
  const format = parseOutputFormat(parsed.parsed.strings.format);
  const loaded = loadWorkspace(explicitRoot);
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];

  if (loaded.diagnostics.length === 0) {
    diagnostics.push(...checkProjectIndexParity(loaded));
    diagnostics.push(...validateAllWorkItems(loaded));
  } else {
    diagnostics.push(
      createDiagnostic({
        code: "SKIPPED_DEPENDENT_CHECK",
        file: ".",
        message:
          "Skipped dependent index parity and work-item reference checks due to workspace parse errors.",
        fix: "Fix the reported workspace/project manifest errors above and re-run `vasco validate`.",
      }),
    );
  }

  if (parsed.parsed.booleans.typecheck && loaded.format === "ts") {
    const tsgo = Bun.spawn(["tsgo", "--noEmit"], {
      cwd: loaded.root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await tsgo.exited;
    if (code !== 0) {
      diagnostics.push(
        createDiagnostic({
          code: "TSGO_TYPECHECK_FAILED",
          file: "tsconfig.json",
          message: "`tsgo --noEmit` reported TypeScript type errors.",
          fix: "Run `tsgo --noEmit` in the workspace root and resolve the reported type errors.",
        }),
      );
    }
  }

  // Keep lintContractJsdoc imported & reachable for DSL schema checks.
  void lintContractJsdoc;

  if (hasDiagnosticErrors(diagnostics)) {
    printDiagnostics(diagnostics, format);
    return 1;
  }
  if (format === "json") {
    printJson({
      ok: true,
      format: loaded.format,
      projects: loaded.projectNames.length,
      diagnostics: [],
    });
  } else {
    process.stdout.write(
      `ok (${loaded.format} workspace, ${loaded.projectNames.length} projects)\n`,
    );
  }
  return 0;
}

async function handleSetup(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const specs: readonly FlagSpec[] = [
    { name: "only", type: "string-list", description: "comma-separated subset of projects" },
    {
      name: "no-guards",
      type: "boolean",
      default: false,
      description: "skip installing Git safety guards",
    },
  ];
  const parsed = parseFlags(argv, specs, "vasco setup");
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  if (parsed.parsed.helpRequested) {
    process.stdout.write("Usage: vasco setup [--only=a,b] [--no-guards]\n");
    return 0;
  }
  const loaded = requireValidWorkspace(explicitRoot);
  const names = filterProjectNames(loaded.projectNames, parsed.parsed.lists.only ?? []);
  const { results, failures } = await setupProjects(
    loaded,
    names,
    !parsed.parsed.booleans["no-guards"],
  );

  printTable(
    "Setup summary",
    ["project", "state", "detail"],
    results.map((r) => [r.name, r.state, r.detail]),
  );
  return failures > 0 ? 1 : 0;
}

async function handleGuard(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const sub = argv[0];
  if (sub === undefined || sub === "--help" || sub === "-h") {
    process.stdout.write(`Usage: vasco guard <install|status|remove> [flags]

Subcommands:
  install   Install or update Vasco Git guards in stable checkouts
  status    Inspect Vasco Git guard status across stable checkouts
  remove    Remove only Vasco-managed Git guards (requires --yes)
`);
    return 0;
  }
  const validSubs = ["install", "status", "remove"] as const;
  if (!validSubs.includes(sub as "install" | "status" | "remove")) {
    const suggestion = didYouMean(sub, validSubs);
    printDiagnostics(
      [
        createDiagnostic({
          code: "UNKNOWN_SUBCOMMAND",
          file: "<argv>",
          field: "argv[0]",
          message: "Unknown `vasco guard` subcommand.",
          got: sub,
          expected: validSubs.join(" | "),
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix:
            suggestion !== undefined
              ? `Did you mean \`vasco guard ${suggestion}\`?`
              : "Run `vasco guard --help`.",
        }),
      ],
      "table",
    );
    return 2;
  }

  const specs: readonly FlagSpec[] = [
    { name: "only", type: "string-list", description: "comma-separated subset of projects" },
    {
      name: "include-workspace",
      type: "boolean",
      default: true,
      description: "also manage guards on workspace root",
    },
    { name: "format", type: "string", default: "table", description: "table|json" },
    { name: "yes", type: "boolean", default: false, description: "confirm removal" },
  ];
  const parsed = parseFlags(argv.slice(1), specs, `vasco guard ${sub}`);
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  if (parsed.parsed.helpRequested) {
    process.stdout.write(
      `Usage: vasco guard ${sub} [--only=a,b] [--include-workspace=true|false] [--format=table|json]${sub === "remove" ? " --yes" : ""}\n`,
    );
    return 0;
  }
  if (sub === "remove" && !parsed.parsed.booleans.yes) {
    process.stderr.write("error: refusing to remove Git guards without --yes\n");
    return 1;
  }

  const format = parseOutputFormat(parsed.parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const only = parsed.parsed.lists.only ?? [];
  const names = filterProjectNames(loaded.projectNames, only);
  const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
  const wsName = resolveWorkspaceName(loaded, mainRoot);

  interface Target {
    readonly name: string;
    readonly repo: string;
    readonly defaultBranch: string;
  }
  const targets: Target[] = [];
  if (parsed.parsed.booleans["include-workspace"] && only.length === 0) {
    if (existsSync(join(mainRoot, ".git"))) {
      targets.push({ name: wsName, repo: mainRoot, defaultBranch: "" });
    }
  }
  for (const name of names) {
    const p = loaded.projects[name];
    if (p === undefined || p.kind !== "external") continue;
    const dir = await resolveStableDir(loaded, mainRoot, name);
    if (!existsSync(join(dir, ".git"))) continue;
    targets.push({ name, repo: dir, defaultBranch: p.defaultBranch });
  }

  const rows: (GuardStatus & { readonly name: string })[] = [];
  let failures = 0;
  for (const t of targets) {
    const st =
      sub === "install"
        ? await installGuards(t.repo, t.defaultBranch)
        : sub === "status"
          ? await inspectGuards(t.repo, t.defaultBranch)
          : await removeGuards(t.repo);
    if (st.state === "error") failures++;
    rows.push({ name: t.name, ...st });
  }

  if (format === "json") {
    printJson(rows);
  } else {
    printTable(
      `Git guards (${sub})`,
      ["project", "branch", "state", "detail"],
      rows.map((r) => [r.name, r.default_branch, r.state, r.detail ?? ""]),
    );
  }
  return failures > 0 ? 1 : 0;
}

async function handleProject(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const sub = argv[0];
  if (sub === undefined || sub === "--help" || sub === "-h") {
    process.stdout.write(`Usage: vasco project <list|path|add|update|rm|sync-index> [flags]
`);
    return 0;
  }
  const validSubs = ["list", "path", "add", "update", "rm", "sync-index"] as const;
  if (!validSubs.includes(sub as (typeof validSubs)[number])) {
    const suggestion = didYouMean(sub, validSubs);
    printDiagnostics(
      [
        createDiagnostic({
          code: "UNKNOWN_SUBCOMMAND",
          file: "<argv>",
          field: "argv[0]",
          message: "Unknown `vasco project` subcommand.",
          got: sub,
          expected: validSubs.join(" | "),
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix:
            suggestion !== undefined
              ? `Did you mean \`vasco project ${suggestion}\`?`
              : "Run `vasco project --help`.",
        }),
      ],
      "table",
    );
    return 2;
  }

  const rest = argv.slice(1);
  if (sub === "list") {
    const parsed = parseFlags(
      rest,
      [{ name: "format", type: "string", default: "table", description: "table|json" }],
      "vasco project list",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const format = parseOutputFormat(parsed.parsed.strings.format);
    const loaded = requireValidWorkspace(explicitRoot);
    const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
    const entries = loaded.projectNames.map((name) => {
      const p = loaded.projects[name];
      const localPresent = existsSync(join(loaded.root, PROJECTS_DIR, name));
      const mainPresent = existsSync(join(mainRoot, PROJECTS_DIR, name));
      return {
        name,
        kind: p?.kind ?? "",
        default_branch: p?.kind === "external" ? p.defaultBranch : "",
        present: localPresent || (p?.kind === "external" && mainPresent),
      };
    });
    if (format === "json") {
      printJson(entries);
    } else {
      printTable(
        "Projects",
        ["name", "kind", "default branch", "present"],
        entries.map((e) => [e.name, e.kind, e.default_branch, e.present ? "✓" : "·"]),
      );
    }
    return 0;
  }

  if (sub === "path") {
    const parsed = parseFlags(rest, [], "vasco project path");
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    if (parsed.parsed.positionals.length !== 1) {
      process.stderr.write("error: `vasco project path <name>` requires exactly 1 project name\n");
      return 2;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const p = await resolveProjectCheckoutPath(loaded, parsed.parsed.positionals[0] ?? "");
    process.stdout.write(`${p}\n`);
    return 0;
  }

  if (sub === "add") {
    const parsed = parseFlags(
      rest,
      [
        { name: "project", type: "string", description: "project name (required)" },
        { name: "kind", type: "string", default: "external", description: "external|subdir" },
        { name: "repo-url", type: "string", description: "Git repository URL" },
        { name: "default-branch", type: "string", description: "default branch override" },
      ],
      "vasco project add",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const name = parsed.parsed.strings.project ?? "";
    if (name.length === 0) {
      process.stderr.write("error: --project is required\n");
      return 2;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const kind = parsed.parsed.strings.kind === "subdir" ? "subdir" : "external";
    const res = await addProject(loaded.root, {
      name,
      kind,
      ...(parsed.parsed.strings["repo-url"] !== undefined
        ? { repo: parsed.parsed.strings["repo-url"] }
        : {}),
      ...(parsed.parsed.strings["default-branch"] !== undefined
        ? { defaultBranch: parsed.parsed.strings["default-branch"] }
        : {}),
    });
    process.stderr.write(`project ${JSON.stringify(name)} added (${res.defPath})\n`);
    return 0;
  }

  if (sub === "rm") {
    const parsed = parseFlags(
      rest,
      [
        { name: "project", type: "string", description: "project name (required)" },
        { name: "force", type: "boolean", default: false, description: "ignore active work items" },
        { name: "yes", type: "boolean", default: false, description: "confirm permanent removal" },
      ],
      "vasco project rm",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const name = parsed.parsed.strings.project ?? "";
    if (name.length === 0) {
      process.stderr.write("error: --project is required\n");
      return 2;
    }
    if (!parsed.parsed.booleans.yes) {
      process.stderr.write("error: permanent project removal requires --yes\n");
      return 1;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const res = await removeProject(loaded.root, name, {
      force: parsed.parsed.booleans.force === true,
    });
    process.stderr.write(`project ${JSON.stringify(name)} removed\n`);
    if (res.activeWorkItems.length > 0) {
      process.stderr.write(
        `warning: ${res.activeWorkItems.length} work item(s) still reference ${name}: ${res.activeWorkItems.join(", ")}\n`,
      );
    }
    return 0;
  }

  if (sub === "sync-index") {
    const loaded = requireValidWorkspace(explicitRoot);
    const res = await syncProjectIndex(loaded.root);
    if (res.diagnostics.length > 0) {
      printDiagnostics(res.diagnostics, "table");
      return 1;
    }
    process.stderr.write(
      res.written.length > 0
        ? `updated ${res.written.join(", ")}\n`
        : "project-defs/index.ts already up to date\n",
    );
    return 0;
  }

  // sub === "update"
  const parsed = parseFlags(
    rest,
    [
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
      { name: "format", type: "string", default: "table", description: "table|json" },
    ],
    "vasco project update",
  );
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  const projArg = parsed.parsed.strings.project ?? "";
  const allArg = parsed.parsed.booleans["all-projects"] === true;
  if (projArg.length > 0 && allArg) {
    process.stderr.write("error: --project and --all-projects are mutually exclusive\n");
    return 2;
  }
  if (projArg.length === 0 && !allArg) {
    process.stderr.write("error: pass --project=<name> or --all-projects\n");
    return 2;
  }
  const format = parseOutputFormat(parsed.parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const names = allArg ? loaded.projectNames : [projArg];
  const results = [];
  let failures = 0;
  for (const name of names) {
    const res = await updateOneProject(loaded, name, {
      fetch: !parsed.parsed.booleans["no-fetch"],
      pullFFOnly: parsed.parsed.booleans["pull-ff-only"] !== false,
      checkOnly: parsed.parsed.booleans.check === true,
    });
    if (
      res.state === "fetch-failed" ||
      res.state === "status-failed" ||
      res.pulled_fast_forward === false
    ) {
      failures++;
    }
    results.push(res);
  }

  if (format === "json") {
    printJson(results);
  } else {
    printTable(
      "Project update",
      ["project", "branch", "dirty", "state", "detail"],
      results.map((r) => [
        r.name,
        r.branch || "(detached)",
        r.dirty ? "yes" : "no",
        r.state,
        r.pulled_fast_forward === true
          ? "fast-forwarded"
          : (r.pull_blocked_reason ?? r.error ?? ""),
      ]),
    );
  }
  return failures > 0 ? 1 : 0;
}

async function handleWorktree(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const sub = argv[0];
  if (sub === undefined || sub === "--help" || sub === "-h") {
    process.stdout.write(`Usage: vasco worktree <create|list|remove|gc> [flags]
`);
    return 0;
  }
  const validSubs = ["create", "list", "remove", "gc"] as const;
  if (!validSubs.includes(sub as (typeof validSubs)[number])) {
    const suggestion = didYouMean(sub, validSubs);
    printDiagnostics(
      [
        createDiagnostic({
          code: "UNKNOWN_SUBCOMMAND",
          file: "<argv>",
          field: "argv[0]",
          message: "Unknown `vasco worktree` subcommand.",
          got: sub,
          expected: validSubs.join(" | "),
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix:
            suggestion !== undefined
              ? `Did you mean \`vasco worktree ${suggestion}\`?`
              : "Run `vasco worktree --help`.",
        }),
      ],
      "table",
    );
    return 2;
  }

  const rest = argv.slice(1);
  if (sub === "create") {
    const parsed = parseFlags(
      rest,
      [
        {
          name: "project",
          type: "string",
          description: "registered project owning the worktree (required)",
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
        { name: "format", type: "string", default: "table", description: "table|json" },
      ],
      "vasco worktree create",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
    const wsName = resolveWorkspaceName(loaded, mainRoot);
    const allValidProjects = new Set([wsName, ...loaded.projectNames]);

    // Targeted AI-friendly recovery when 2 positionals are passed (the #1 recorded AI mistake!)
    if (parsed.parsed.positionals.length !== 1) {
      const p0 = parsed.parsed.positionals[0] ?? "";
      const p1 = parsed.parsed.positionals[1] ?? "";
      const unambiguousSwap =
        parsed.parsed.positionals.length === 2 &&
        parsed.parsed.strings.project === undefined &&
        allValidProjects.has(p0) &&
        !allValidProjects.has(p1);
      printDiagnostics(
        [
          createDiagnostic({
            code: "INVALID_POSITIONAL_ARGS",
            file: "<argv>",
            field: "positionals",
            message: `\`vasco worktree create\` accepts exactly 1 positional argument (<name>) and requires \`--project <project>\`.`,
            got: `${parsed.parsed.positionals.length} positional arg(s)`,
            expected: "vasco worktree create <name> --project <project>",
            fix: unambiguousSwap
              ? `Pass project via flag: \`vasco worktree create ${p1} --project ${p0}\`.`
              : "Specify a single `<name>` positional argument and pass `--project <registered-project>`.",
          }),
        ],
        "table",
      );
      return 2;
    }

    const name = parsed.parsed.positionals[0] ?? "";
    const projectName = parsed.parsed.strings.project ?? "";
    if (projectName.length === 0) {
      printDiagnostics(
        [
          createDiagnostic({
            code: "MISSING_REQUIRED_FLAG",
            file: "<argv>",
            field: "--project",
            message: "`--project` is required for `vasco worktree create`.",
            fix: `Pass \`--project <project>\`, e.g. \`vasco worktree create ${name} --project ${wsName}\`.`,
          }),
        ],
        "table",
      );
      return 2;
    }

    const repo = await resolveWorktreeRepo(loaded, projectName);
    const wtRoot = resolveWorktreeRoot();
    const from =
      parsed.parsed.strings.from !== undefined && parsed.parsed.strings.from.length > 0
        ? parsed.parsed.strings.from
        : repo.defaultBranch.length > 0
          ? `origin/${repo.defaultBranch}`
          : "";
    if (from.length === 0) {
      process.stderr.write(
        `error: cannot determine default branch for ${repo.project}; pass --from or run \`git remote set-head origin --auto\`\n`,
      );
      return 1;
    }

    const created = await createWorktree(repo, wtRoot, name, {
      ...(parsed.parsed.strings.branch !== undefined
        ? { branch: parsed.parsed.strings.branch }
        : {}),
      from,
      fetch: !parsed.parsed.booleans["no-fetch"],
    });

    if (parsed.parsed.booleans["print-path"]) {
      process.stdout.write(`${created.path}\n`);
    } else if (parseOutputFormat(parsed.parsed.strings.format) === "json") {
      printJson({ project: repo.project, name, path: created.path, branch: created.branch });
    } else {
      process.stderr.write(
        `worktree ${repo.project}/${name} created\n  path: ${created.path}\n  branch: ${created.branch}\n`,
      );
    }
    return 0;
  }

  if (sub === "list") {
    const parsed = parseFlags(
      rest,
      [
        { name: "format", type: "string", default: "table", description: "table|json" },
        { name: "project", type: "string", description: "filter by registered project" },
      ],
      "vasco worktree list",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const format = parseOutputFormat(parsed.parsed.strings.format);
    const loaded = requireValidWorkspace(explicitRoot);
    const wtRoot = resolveWorktreeRoot();
    const projectFilter = parsed.parsed.strings.project;
    const repos =
      projectFilter !== undefined && projectFilter.length > 0
        ? [await resolveWorktreeRepo(loaded, projectFilter)]
        : await allWorktreeRepos(loaded);
    const entries = await listWorktrees(wtRoot, repos, projectFilter);
    if (format === "json") {
      printJson(entries);
    } else if (entries.length === 0) {
      process.stdout.write("(no worktrees)\n");
    } else {
      printTable(
        "Worktrees",
        ["project", "name", "kind", "branch", "dirty", "merged", "age(d)"],
        entries.map((e) => [
          e.project,
          e.name,
          e.kind,
          e.branch,
          e.dirty ? "✓" : "·",
          e.merged ? "✓" : "·",
          String(e.age_days),
        ]),
      );
    }
    return 0;
  }

  if (sub === "remove") {
    const parsed = parseFlags(
      rest,
      [
        { name: "project", type: "string", description: "owning registered project (required)" },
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
        { name: "yes", type: "boolean", default: false, description: "confirm removal" },
      ],
      "vasco worktree remove",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    if (parsed.parsed.positionals.length !== 1 || !parsed.parsed.strings.project) {
      process.stderr.write(
        "error: usage: vasco worktree remove <name> --project <project> --yes\n",
      );
      return 2;
    }
    if (!parsed.parsed.booleans.yes) {
      process.stderr.write("error: worktree removal requires --yes\n");
      return 1;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const wtRoot = resolveWorktreeRoot();
    const project = parsed.parsed.strings.project;
    const name = parsed.parsed.positionals[0] ?? "";
    const repo = await resolveWorktreeRepo(loaded, project);
    const entries = await listWorktrees(wtRoot, [repo], project);
    const match = entries.find((e) => e.name === name && e.kind === "task");
    if (match === undefined) {
      process.stderr.write(`error: canonical task worktree ${project}/${name} not found\n`);
      return 1;
    }
    await removeWorktree(match, {
      force: parsed.parsed.booleans.force === true,
      deleteBranch: parsed.parsed.booleans["delete-branch"] === true,
    });
    process.stderr.write(`removed ${match.project}/${match.name} (${match.path})\n`);
    return 0;
  }

  // sub === "gc"
  const parsed = parseFlags(
    rest,
    [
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
      { name: "format", type: "string", default: "table", description: "table|json" },
    ],
    "vasco worktree gc",
  );
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  const format = parseOutputFormat(parsed.parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const wtRoot = resolveWorktreeRoot();
  const repos = await allWorktreeRepos(loaded);
  const gcOpts = {
    minAgeMs: parseDurationMs(parsed.parsed.strings["min-age"] ?? "168h"),
    deleteBranch: parsed.parsed.booleans["delete-branch"] === true,
    pruneRegenerable: parsed.parsed.booleans["prune-regenerable"] === true,
    pruneIgnored: parsed.parsed.lists["prune-ignored-path"] ?? [],
    pruneIgnoredMinAgeMs: parseDurationMs(parsed.parsed.strings["prune-ignored-min-age"] ?? "336h"),
  };

  const actions = await planGC(wtRoot, repos, gcOpts);
  if (!parsed.parsed.booleans.yes) {
    if (format === "json") {
      printJson(
        actions.map((a) => ({
          project: a.entry.project,
          name: a.entry.name,
          path: a.entry.path,
          action: a.action,
          reason: a.reason,
        })),
      );
    } else {
      const toRemove = actions.filter((a) => a.action === "remove");
      const skipped = actions.filter((a) => a.action === "skip");
      for (const a of toRemove) {
        process.stdout.write(
          `would remove ${a.entry.project}/${a.entry.name} (${a.entry.path}): ${a.reason}\n`,
        );
      }
      process.stderr.write(`dry-run: ${toRemove.length} candidate(s), ${skipped.length} skipped\n`);
    }
    return 0;
  }

  const res = await runGC(actions, gcOpts);
  if (format === "json") {
    printJson({
      removed: res.removed.map((a) => a.entry.path),
      skipped: res.skipped.length,
      failed: res.failed.map((f) => ({ path: f.action.entry.path, error: f.error })),
    });
  } else {
    for (const a of res.removed) {
      process.stderr.write(`removed ${a.entry.project}/${a.entry.name} (${a.entry.path})\n`);
    }
    for (const f of res.failed) {
      process.stderr.write(`failed ${f.action.entry.project}/${f.action.entry.name}: ${f.error}\n`);
    }
    process.stderr.write(
      `gc complete: ${res.removed.length} removed, ${res.skipped.length} skipped, ${res.failed.length} failed\n`,
    );
  }
  return res.failed.length > 0 ? 1 : 0;
}

async function inferCurrentProject(loaded: LoadedWorkspace): Promise<string> {
  const cwd = resolve(process.cwd());
  const top = await gitOut(cwd, ["rev-parse", "--show-toplevel"]);
  const target = top ?? cwd;
  const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
  for (const name of loaded.projectNames) {
    const pLocal = resolve(loaded.root, PROJECTS_DIR, name);
    const pMain = resolve(mainRoot, PROJECTS_DIR, name);
    if (
      target === pLocal ||
      target.startsWith(`${pLocal}/`) ||
      target === pMain ||
      target.startsWith(`${pMain}/`)
    ) {
      return name;
    }
  }
  return "";
}

async function handleWorkItem(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const sub = argv[0];
  if (sub === undefined || sub === "--help" || sub === "-h") {
    process.stdout.write(`Usage: vasco work-item <list|new|show|path|validate|rm> [flags]
`);
    return 0;
  }
  const validSubs = ["list", "new", "show", "path", "validate", "rm"] as const;
  if (!validSubs.includes(sub as (typeof validSubs)[number])) {
    const suggestion = didYouMean(sub, validSubs);
    printDiagnostics(
      [
        createDiagnostic({
          code: "UNKNOWN_SUBCOMMAND",
          file: "<argv>",
          field: "argv[0]",
          message: "Unknown `vasco work-item` subcommand.",
          got: sub,
          expected: validSubs.join(" | "),
          ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
          fix:
            suggestion !== undefined
              ? `Did you mean \`vasco work-item ${suggestion}\`?`
              : "Run `vasco work-item --help`.",
        }),
      ],
      "table",
    );
    return 2;
  }

  const rest = argv.slice(1);
  if (sub === "list") {
    const parsed = parseFlags(
      rest,
      [
        { name: "format", type: "string", default: "table", description: "table|json" },
        {
          name: "current",
          type: "boolean",
          default: false,
          description: "filter to current registered project",
        },
      ],
      "vasco work-item list",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const format = parseOutputFormat(parsed.parsed.strings.format);
    const loaded = requireValidWorkspace(explicitRoot);
    const res = listActiveWorkItems(loaded.root, loaded.format, loaded.projectNames);
    if (res.diagnostics.length > 0) {
      printDiagnostics(res.diagnostics, format);
      return 1;
    }
    let items = res.items;
    if (parsed.parsed.booleans.current) {
      const cur = await inferCurrentProject(loaded);
      if (cur.length === 0) {
        process.stderr.write(
          "error: current directory is the Vasco workspace, not a registered project\n",
        );
        return 1;
      }
      items = items.filter((it) => it.projects !== undefined && it.projects.includes(cur));
    }
    const entries = items.map((it) => ({
      id: it.id,
      title: it.title,
      ...(it.projects !== undefined ? { projects: [...it.projects] } : {}),
      ...(it.recipe !== undefined ? { recipe: it.recipe } : {}),
      blocked: it.blockedReason !== undefined && it.blockedReason.length > 0,
    }));
    if (format === "json") {
      printJson(entries);
    } else if (entries.length === 0) {
      process.stdout.write("(no active work items)\n");
    } else {
      printTable(
        "Active work items",
        ["id", "recipe", "projects", "blocked"],
        entries.map((e) => [
          e.id,
          e.recipe ?? "",
          (e.projects ?? []).join(", "),
          e.blocked ? "true" : "false",
        ]),
      );
    }
    return 0;
  }

  if (sub === "new") {
    const parsed = parseFlags(
      rest,
      [
        { name: "title", type: "string", description: "work item title (required)" },
        {
          name: "projects",
          type: "string-list",
          description: "comma-separated registered project IDs",
        },
        { name: "recipe", type: "string", description: WORK_ITEM_RECIPES.values.join("|") },
        { name: "blocked-reason", type: "string", description: "concrete external blocker" },
      ],
      "vasco work-item new",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    if (parsed.parsed.positionals.length !== 1 || !parsed.parsed.strings.title) {
      process.stderr.write(
        "error: usage: vasco work-item new <id> --title=<title> [--projects=a,b] [--recipe=design]\n",
      );
      return 2;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const recipeRaw = parsed.parsed.strings.recipe;
    const recipe: WorkItemRecipe | undefined =
      recipeRaw !== undefined && WORK_ITEM_RECIPES.is(recipeRaw) ? recipeRaw : undefined;
    if (recipeRaw !== undefined && recipe === undefined) {
      process.stderr.write(
        `error: invalid --recipe ${JSON.stringify(recipeRaw)} (${WORK_ITEM_RECIPES.expected})\n`,
      );
      return 2;
    }
    const created = createWorkItem(loaded, {
      id: parsed.parsed.positionals[0] ?? "",
      title: parsed.parsed.strings.title,
      ...(parsed.parsed.lists.projects !== undefined && parsed.parsed.lists.projects.length > 0
        ? { projects: parsed.parsed.lists.projects }
        : {}),
      ...(recipe !== undefined ? { recipe } : {}),
      ...(parsed.parsed.strings["blocked-reason"] !== undefined
        ? { blockedReason: parsed.parsed.strings["blocked-reason"] }
        : {}),
    });
    if (!created.ok) {
      printDiagnostics(created.diagnostics, "table");
      return 1;
    }
    process.stdout.write(`${created.dir}\n`);
    return 0;
  }

  if (sub === "show") {
    const parsed = parseFlags(
      rest,
      [{ name: "format", type: "string", default: "yaml", description: "yaml|json" }],
      "vasco work-item show",
    );
    if (!parsed.ok || parsed.parsed.positionals.length !== 1) {
      process.stderr.write("error: usage: vasco work-item show <id> [--format=yaml|json]\n");
      return 2;
    }
    const format = parseOutputFormat(parsed.parsed.strings.format);
    const loaded = requireValidWorkspace(explicitRoot);
    const res = loadWorkItem(loaded.root, loaded.format, parsed.parsed.positionals[0] ?? "");
    if (!res.ok) {
      printDiagnostics(res.diagnostics, format);
      return 1;
    }
    if (format === "json") {
      printJson(workItemToWireJson(res.item));
    } else {
      process.stdout.write(renderLegacyWorkItemYaml(res.item));
    }
    return 0;
  }

  if (sub === "path") {
    const parsed = parseFlags(rest, [], "vasco work-item path");
    if (!parsed.ok || parsed.parsed.positionals.length !== 1) {
      process.stderr.write("error: usage: vasco work-item path <id>\n");
      return 2;
    }
    const loaded = requireValidWorkspace(explicitRoot);
    const id = parsed.parsed.positionals[0] ?? "";
    const res = loadWorkItem(loaded.root, loaded.format, id);
    if (!res.ok) {
      printDiagnostics(res.diagnostics, "table");
      return 1;
    }
    process.stdout.write(`${activeWorkItemDir(loaded.root, id)}\n`);
    return 0;
  }

  if (sub === "validate") {
    const parsed = parseFlags(
      rest,
      [{ name: "format", type: "string", default: "table", description: "table|json" }],
      "vasco work-item validate",
    );
    if (!parsed.ok) {
      printDiagnostics(parsed.diagnostics, "table");
      return 2;
    }
    const format = parseOutputFormat(parsed.parsed.strings.format);
    const loaded = requireValidWorkspace(explicitRoot);
    const diagnostics = validateAllWorkItems(loaded);
    if (hasDiagnosticErrors(diagnostics)) {
      printDiagnostics(diagnostics, format);
      return 1;
    }
    if (format === "json") {
      printJson({ ok: true, diagnostics: [] });
    } else {
      process.stderr.write("clean\n");
    }
    return 0;
  }

  // sub === "rm"
  const parsed = parseFlags(
    rest,
    [{ name: "yes", type: "boolean", default: false, description: "confirm permanent deletion" }],
    "vasco work-item rm",
  );
  if (!parsed.ok || parsed.parsed.positionals.length !== 1) {
    process.stderr.write("error: usage: vasco work-item rm <id> --yes\n");
    return 2;
  }
  if (!parsed.parsed.booleans.yes) {
    process.stderr.write("error: permanent removal requires --yes\n");
    return 1;
  }
  const loaded = requireValidWorkspace(explicitRoot);
  const removedPath = removeWorkItem(
    loaded.root,
    loaded.format,
    parsed.parsed.positionals[0] ?? "",
  );
  const rel = relative(loaded.root, removedPath) || removedPath;
  process.stderr.write(`removed ${rel}\n`);
  return 0;
}

const specOutputFlags: readonly FlagSpec[] = [
  { name: "json", type: "boolean", description: "Emit JSON" },
  { name: "format", type: "string", description: "Output format: json or table" },
];
const specIncludeTextFlag: FlagSpec = {
  name: "include-text",
  type: "boolean",
  default: false,
  description: "Include raw Markdown and metadata source in JSON",
};
const specTextOutputFlags = [...specOutputFlags, specIncludeTextFlag];
const specBaseFlag: FlagSpec = { name: "base", type: "string", description: "Baseline Git ref" };

const specCommands: Readonly<
  Record<
    string,
    {
      usage: string;
      min: number;
      max: number;
      flags: readonly FlagSpec[];
      required?: readonly string[];
    }
  >
> = {
  init: { usage: "", min: 0, max: 0, flags: specOutputFlags },
  new: {
    usage:
      "<slug> --kind=<kind> [--title=<title>] [--area=<area>]... [--target=<path>]... [--ref=<ref>]...",
    min: 1,
    max: 1,
    required: ["kind"],
    flags: [
      { name: "kind", type: "string", description: "Change kind" },
      { name: "title", type: "string", description: "Change title" },
      { name: "area", type: "string-list", description: "Affected area" },
      { name: "target", type: "string-list", description: "Living spec target" },
      { name: "ref", type: "string-list", description: "Related specification" },
      ...specTextOutputFlags,
    ],
  },
  "delta-init": {
    usage: "<chg-id> <req-id>...",
    min: 2,
    max: Infinity,
    flags: specTextOutputFlags,
  },
  index: { usage: "", min: 0, max: 0, flags: specTextOutputFlags },
  context: { usage: "<paths...>", min: 1, max: Infinity, flags: specTextOutputFlags },
  query: { usage: "<term>", min: 1, max: 1, flags: specOutputFlags },
  status: {
    usage: "[--base=<ref>]",
    min: 0,
    max: 0,
    flags: [specBaseFlag, ...specTextOutputFlags],
  },
  approve: {
    usage: "<chg-id> --digest=<sha256:...> [--by=<actor>]",
    min: 1,
    max: 1,
    required: ["digest"],
    flags: [
      { name: "digest", type: "string", description: "Explicitly reviewed digest" },
      { name: "by", type: "string", description: "Approver identity" },
      ...specTextOutputFlags,
    ],
  },
  amend: {
    usage: "<chg-id> --reason=<why>",
    min: 1,
    max: 1,
    required: ["reason"],
    flags: [
      { name: "reason", type: "string", description: "Amendment reason" },
      ...specTextOutputFlags,
    ],
  },
  close: {
    usage: "<chg-id> [--apply]",
    min: 1,
    max: 1,
    flags: [
      { name: "apply", type: "boolean", description: "Integrate delta mechanically" },
      ...specOutputFlags,
    ],
  },
  history: { usage: "<chg-id>", min: 1, max: 1, flags: specTextOutputFlags },
  check: {
    usage: "[--base=<ref>] [--strict] [--fix-anchors]",
    min: 0,
    max: 0,
    flags: [
      specBaseFlag,
      { name: "strict", type: "boolean", description: "Fail on warnings" },
      { name: "fix-anchors", type: "boolean", description: "Repair relocated anchors" },
      ...specTextOutputFlags,
    ],
  },
  "check-diff": { usage: "<range>", min: 1, max: 1, flags: specOutputFlags },
  "eval-bundle": {
    usage: "--stdin",
    min: 0,
    max: 0,
    flags: [
      { name: "stdin", type: "boolean", description: "Read preloaded JSON bundle from stdin" },
    ],
  },
  audit: { usage: "", min: 0, max: 0, flags: specTextOutputFlags },
};

function specUsage(sub: string, command: (typeof specCommands)[string]): string {
  if (!command) return "";
  const output = command.flags.includes(specOutputFlags[0]!)
    ? " [--json | --format=json|table]"
    : "";
  const text = command.flags.includes(specIncludeTextFlag) ? " [--include-text]" : "";
  return `vasco spec ${sub}${command.usage ? " " + command.usage : ""}${output}${text}`;
}

type SpecCliResult =
  | ReturnType<typeof spec.initSpecs>
  | spec.ChangePackage
  | spec.SpecIndexResult
  | spec.SpecContextResult
  | spec.SpecQueryResult
  | spec.EvalBundleResult
  | spec.CheckSpecResult
  | spec.CloseSpecResult
  | spec.ArchivedChange
  | spec.CheckDiffResult
  | Awaited<ReturnType<typeof spec.auditSpecs>>;

// Project only the raw source fields out of CLI responses; never change the
// core index or strip arbitrary keys from maps (e.g. an area named "text").
function compactRequirement({
  markdown: _markdown,
  body: _body,
  ...block
}: spec.Requirement | spec.DeltaEntry) {
  return block;
}

function compactChange({
  text: _text,
  metadataText: _metadataText,
  deltas,
  ...change
}: spec.ChangePackage) {
  return { ...change, deltas: deltas.map(compactRequirement) };
}

function compactSpecCollections(result: Pick<spec.SpecIndex, "livingSpecs" | "changes">): object {
  return {
    ...result,
    livingSpecs: result.livingSpecs.map(({ text: _text, requirements, ...living }) => ({
      ...living,
      requirements: requirements.map(compactRequirement),
    })),
    changes: result.changes.map(compactChange),
  };
}

function compactSpecOutput(result: SpecCliResult): object {
  if ("evaluation" in result)
    return { ...result, evaluation: compactSpecOutput(result.evaluation) };
  if ("index" in result) return { ...result, index: compactSpecCollections(result.index) };
  if ("livingSpecs" in result) return compactSpecCollections(result);
  if ("change" in result) return { ...result, change: compactChange(result.change) };
  if ("markdownPath" in result) return compactChange(result);
  return result;
}

function printSpecFields(
  title: string,
  fields: Readonly<Record<string, string | number | boolean>>,
): void {
  printTable(
    title,
    ["Field", "Value"],
    Object.entries(fields).map(([key, value]) => [key, String(value)]),
  );
}

function specChangeFields(change: spec.ChangePackage) {
  return {
    id: change.meta.id,
    title: change.meta.title,
    kind: change.meta.kind,
    state: change.state,
    dir: change.dir,
    digest: change.digest,
    areas: change.meta.areas.join(", "),
    targets: change.meta.targets.join(", "),
  };
}

function printSpecChange(change: spec.ChangePackage): void {
  printSpecFields("Change package", specChangeFields(change));
}

function printSpecStatus(
  status: readonly Pick<spec.ChangeStatus, "id" | "kind" | "state" | "digest" | "title">[],
): void {
  printTable(
    "Active Changes",
    ["id", "kind", "state", "digest", "title"],
    status.map((change) => [change.id, change.kind, change.state, change.digest, change.title]),
  );
}

function printSpecIndex({ index }: spec.SpecIndexResult): void {
  printTable(
    "Living Specs",
    ["path", "title", "areas", "requirements", "lines"],
    index.livingSpecs.map((living) => [
      living.path,
      living.title,
      living.areas.join(", "),
      String(living.requirements.length),
      String(living.lineCount),
    ]),
  );
  printSpecStatus(
    index.changes.map((change) => ({
      ...change.meta,
      state: change.state,
      digest: change.digest,
    })),
  );
}

function printSpecContext(result: spec.SpecContextResult): void {
  printSpecFields("Matched context", { areas: result.areas.join(", ") || "(none)" });
  printTable(
    "Living Specs",
    ["path", "title"],
    result.livingSpecs.map((living) => [living.path, living.title]),
  );
  printTable(
    "Active Changes",
    ["id", "state", "title"],
    result.changes.map((change) => [change.meta.id, change.state, change.meta.title]),
  );
}

function specDiagnosticCounts(diagnostics: readonly Diagnostic[]) {
  return {
    errors: diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
    warnings: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length,
  };
}

function printSpecCheck(
  title: string,
  index: spec.SpecIndex,
  diagnostics: readonly Diagnostic[],
  ok: boolean,
  fixedAnchors: number,
): void {
  printSpecFields(title, {
    ok,
    livingSpecs: index.livingSpecs.length,
    changes: index.changes.length,
    ...specDiagnosticCounts(diagnostics),
    fixedAnchors,
  });
}

async function handleSpec(
  explicitRoot: string | undefined,
  argv: readonly string[],
): Promise<number> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h") {
    process.stdout.write(
      "Usage (global --root <dir> supported):\n" +
        Object.entries(specCommands)
          .map(([name, command]) => "  " + specUsage(name, command))
          .join("\n") +
        "\n",
    );
    return 0;
  }
  const command = Object.hasOwn(specCommands, sub) ? specCommands[sub] : undefined;
  const invalid = (
    message: string,
    code = "INVALID_SPEC_ARGUMENT",
    suggestion?: string,
  ): number => {
    printDiagnostics(
      [
        createDiagnostic({
          code,
          file: "<argv>",
          message,
          ...(suggestion === undefined ? {} : { didYouMean: suggestion }),
          fix: command ? `Use \`${specUsage(sub, command)}\`.` : "Run `vasco spec --help`.",
        }),
      ],
      "table",
    );
    return 2;
  };
  if (!command)
    return invalid(
      `Unknown spec subcommand: ${sub}`,
      "UNKNOWN_COMMAND",
      didYouMean(sub, Object.keys(specCommands)),
    );
  const parsed = parseFlags(argv.slice(1), command.flags, `vasco spec ${sub}`);
  if (!parsed.ok) {
    printDiagnostics(parsed.diagnostics, "table");
    return 2;
  }
  const { positionals, strings, booleans, lists, helpRequested } = parsed.parsed;
  if (helpRequested) {
    process.stdout.write(
      `Usage: ${specUsage(sub, command)}\n` +
        command.flags.map((flag) => `  --${flag.name}  ${flag.description}`).join("\n") +
        "\n",
    );
    return 0;
  }
  if (positionals.length < command.min || positionals.length > command.max)
    return invalid("Incorrect number of positional arguments.");
  for (const flag of command.required ?? []) {
    if (!strings[flag]) return invalid(`Missing required --${flag}.`);
  }
  if (strings.format !== undefined && strings.format !== "json" && strings.format !== "table")
    return invalid("Expected --format=json or --format=table.");
  const format =
    booleans.json || strings.format === "json" || sub === "eval-bundle" ? "json" : "table";
  const output = <T extends SpecCliResult>(result: T, table: (result: T) => void): number => {
    const diagnostics = "diagnostics" in result ? result.diagnostics : [];
    if (format === "json") printJson(booleans["include-text"] ? result : compactSpecOutput(result));
    else {
      table(result);
      if (diagnostics.length) printDiagnostics(diagnostics, format);
    }
    return ("ok" in result && result.ok === false) || hasDiagnosticErrors(diagnostics) ? 1 : 0;
  };
  try {
    // This entrypoint deliberately bypasses all workspace and repository discovery.
    if (sub === "eval-bundle") {
      if (!booleans.stdin) return invalid("eval-bundle requires --stdin.");
      // Matrix consumes the complete EvalBundleResult, including all source.
      const result = spec.evalBundle(JSON.parse(readFileSync(0, "utf8")) as spec.SpecBundle);
      printJson(result);
      return hasDiagnosticErrors(result.diagnostics) ? 1 : 0;
    }
    const root = await spec.resolveSpecRepoRoot(resolve(explicitRoot ?? process.cwd()));
    const id = positionals[0] ?? "";
    const base = strings.base === undefined ? {} : { base: strings.base };
    switch (sub) {
      case "init":
        return output(spec.initSpecs(root), ({ created }) =>
          printTable(
            "Created paths",
            ["path"],
            created.map((path) => [path]),
          ),
        );
      case "new":
        return output(
          await spec.newSpec(root, id, {
            kind: strings.kind ?? "",
            ...(strings.title === undefined ? {} : { title: strings.title }),
            areas: lists.area ?? [],
            targets: lists.target ?? [],
            ...(lists.ref?.length ? { refs: lists.ref } : {}),
          }),
          printSpecChange,
        );
      case "delta-init":
        return output(await spec.deltaInit(root, id, positionals.slice(1)), printSpecChange);
      case "index":
        return output(spec.indexSpecs(root), printSpecIndex);
      case "context":
        return output(spec.context(root, positionals), printSpecContext);
      case "query":
        return output(spec.query(root, id), ({ matches }) =>
          printTable(
            "Matches",
            ["kind", "id", "path", "title", "areas"],
            matches.map((match) => [
              match.kind,
              match.id ?? "",
              match.path,
              match.title,
              match.areas.join(", "),
            ]),
          ),
        );
      case "status":
        return output(await spec.specStatus(root, base), ({ status }) => printSpecStatus(status));
      case "approve":
        return output(
          await spec.approveSpec(root, id, {
            digest: strings.digest ?? "",
            ...(strings.by === undefined ? {} : { by: strings.by }),
          }),
          printSpecChange,
        );
      case "amend":
        return output(spec.amendSpec(root, id, { reason: strings.reason ?? "" }), printSpecChange);
      case "close":
        return output(
          await spec.closeSpec(root, id, { apply: booleans.apply === true }),
          (result) =>
            printSpecFields("Closed change", {
              id: result.id,
              checkpointCommit: result.checkpointCommit,
              appliedPaths: result.appliedPaths.join(", "),
              trailer: result.trailer,
            }),
        );
      case "history":
        return output(await spec.specHistory(root, id), (result) =>
          printSpecFields("Archived change", {
            ...specChangeFields(result.change),
            closingCommit: result.closingCommit,
            checkpointCommit: result.checkpointCommit,
            trailer: `Vasco-Closed: ${result.id}`,
          }),
        );
      case "check":
        return output(
          await spec.checkSpecs(root, {
            ...base,
            strict: booleans.strict === true,
            fixAnchors: booleans["fix-anchors"] === true,
          }),
          (result) =>
            printSpecCheck(
              "spec check",
              result.index,
              result.diagnostics,
              result.ok,
              result.fixedAnchors.length,
            ),
        );
      case "check-diff":
        return output(await spec.checkDiff(root, id), (result) =>
          printSpecFields("spec check-diff", {
            ok: result.ok,
            checkedCommits: result.checkedCommits.length,
            ...specDiagnosticCounts(result.diagnostics),
          }),
        );
      case "audit":
        return output(await spec.auditSpecs(root), (result) =>
          printSpecCheck(
            "spec audit",
            result.evaluation.index,
            result.diagnostics,
            !hasDiagnosticErrors(result.diagnostics),
            0,
          ),
        );
      default:
        return invalid("Unknown spec subcommand.");
    }
  } catch (error) {
    if (isBrokenPipe(error)) throw error;
    printDiagnostics(
      error instanceof spec.SpecOperationError
        ? error.diagnostics
        : [
            createDiagnostic({
              code: "SPEC_ERROR",
              file: "<spec>",
              message: String(error),
              fix: "Check the input and repository state.",
            }),
          ],
      format,
    );
    return 1;
  }
}

function handleHook(argv: readonly string[]): number {
  const sub = argv[0];
  if (sub === undefined || sub === "-h" || sub === "--help") {
    process.stdout.write(`Usage:
  vasco hook pre-tool-use [--policy=combined|git|worktree]

Runs the built-in TypeScript/Bun PreToolUse safety guardrail reading JSON from stdin.
`);
    return 0;
  }
  if (sub !== "pre-tool-use") {
    process.stderr.write(
      `error: unknown hook subcommand ${JSON.stringify(sub)} (expected pre-tool-use)\n`,
    );
    return 2;
  }
  const rest = argv.slice(1);
  if (rest.includes("-h") || rest.includes("--help")) {
    process.stdout.write("Usage: vasco hook pre-tool-use [--policy=combined|git|worktree]\n");
    return 0;
  }
  let policy = "combined";
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--policy" && i + 1 < rest.length) {
      policy = rest[i + 1] ?? "combined";
      i++;
    } else if (arg.startsWith("--policy=")) {
      policy = arg.slice("--policy=".length);
    } else {
      process.stderr.write(`error: unknown flag ${JSON.stringify(arg)}\n`);
      return 2;
    }
  }
  if (policy === "combined") return runPreToolUseHookMain();
  if (policy === "git") return runGitHookMain();
  if (policy === "worktree") return runWorktreeHookMain();
  process.stderr.write(
    `error: unknown --policy ${JSON.stringify(policy)} (expected combined, git, or worktree)\n`,
  );
  return 2;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const { root, rest } = extractGlobalRoot(argv);
  const cmd = rest[0];
  if (cmd === undefined || cmd === "--help" || cmd === "-h") {
    printRootHelp();
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    return handleVersion([]);
  }

  const subArgv = rest.slice(1);
  switch (cmd) {
    case "version":
      return handleVersion(subArgv);
    case "doctor":
      return handleDoctor(root, subArgv);
    case "validate":
      return handleValidate(root, subArgv);
    case "setup":
      return handleSetup(root, subArgv);
    case "guard":
      return handleGuard(root, subArgv);
    case "project":
      return handleProject(root, subArgv);
    case "worktree":
      return handleWorktree(root, subArgv);
    case "work-item":
      return handleWorkItem(root, subArgv);
    case "spec":
      return handleSpec(root, subArgv);
    case "hook":
      return handleHook(subArgv);
    default: {
      const suggestion = didYouMean(cmd, ROOT_COMMANDS);
      printDiagnostics(
        [
          createDiagnostic({
            code: "UNKNOWN_COMMAND",
            file: "<argv>",
            field: "argv[0]",
            message: "Unknown `vasco` command.",
            got: cmd,
            expected: ROOT_COMMANDS.join(" | "),
            ...(suggestion !== undefined ? { didYouMean: suggestion } : {}),
            fix:
              suggestion !== undefined
                ? `Did you mean \`vasco ${suggestion}\`? Run \`vasco --help\` for all commands.`
                : "Run `vasco --help` to list valid commands.",
          }),
        ],
        "table",
      );
      return 2;
    }
  }
}

// Keep unused-import guard clean across future helper use.
void dirname;

if (import.meta.main) {
  const drainOutput = prepareOutputDrain();
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (err) {
    process.exitCode = isBrokenPipe(err) ? 0 : 1;
    if (!isBrokenPipe(err) && !(err instanceof ReportedCliError)) {
      try {
        process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
      } catch (error) {
        if (!isBrokenPipe(error)) throw error;
      }
    }
  } finally {
    await drainOutput();
  }
}
