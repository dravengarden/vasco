// Vasco v1 (TypeScript / Bun 1.4.5) — multi-repo Git workspace, Git-guard,
// state-free worktree hygiene, and inert TS contract CLI.

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import {
  createDiagnostic,
  didYouMean,
  formatDiagnosticsText,
  hasDiagnosticErrors,
  lintContractJsdoc,
  type Diagnostic,
} from "./dsl/index.ts";
import { runGitHookMain } from "../plugins/vasco-hooks/hooks/pre-tool-use-git.ts";
import { runWorktreeHookMain } from "../plugins/vasco-hooks/hooks/pre-tool-use-worktree.ts";
import { runPreToolUseHookMain } from "../plugins/vasco-hooks/hooks/pre-tool-use.ts";
import {
  acceptsPositionals,
  commandUsage,
  resolveInvocation,
  type CommandInvocation,
  type CommandRoute,
} from "./cli/registry.ts";
import { runSchema } from "./cli/schema.ts";
import { runDoc } from "./cli/doc.ts";
import { runDocMv, runDocNew, runFix } from "./cli/doc-write.ts";
import { runCheck, runCheckAnchors, printAdvisories } from "./cli/check.ts";
import { runRatchet } from "./cli/ratchet.ts";
import { validateWorkspace } from "./cli/validate.ts";
import type { Advisory } from "./dsl/diagnostics.ts";
import {
  isBrokenPipe,
  parseOutputFormat,
  prepareOutputDrain,
  printDiagnostics,
  printJson,
  printTable,
} from "./cli/output.ts";
import { buildWorkspaceContext, resolveProjectPathStructured } from "./core/context.ts";
import { inspectGuards, installGuards, removeGuards, type GuardStatus } from "./core/guard.ts";
import {
  addProject,
  isNormalCheckout,
  removeProject,
  setupProjects,
  updateOneProject,
} from "./core/projects.ts";
import {
  loadWorkspace,
  resolveWorkspaceDefaultBranch,
  resolveWorkspaceMainRoot,
  resolveWorkspaceName,
  RetiredSelectorError,
  ROOT_ENV,
  type LoadedWorkspace,
} from "./core/root.ts";
import { DEFAULT_PROJECT_BRANCH } from "./dsl/index.ts";
import {
  createWorktree,
  listWorktrees,
  parseDurationMs,
  planGC,
  removeWorktree,
  resolveSessionRoots,
  resolveWorktreeRoot,
  runGC,
  SESSION_ROOT_ENV,
  WORKTREE_ROOT_ENV,
  WorktreeUsageError,
  type WorktreeRepo,
} from "./core/worktree.ts";
import * as spec from "./spec/index.ts";

// Injected via `bun build --define` in Nix packages; defaults identify local dev runs.
declare const VASCO_BUILD_VERSION: string | undefined;
declare const VASCO_BUILD_REVISION: string | undefined;

const VERSION = typeof VASCO_BUILD_VERSION === "string" ? VASCO_BUILD_VERSION : "1.0.0-dev";
const BUILD_REVISION = typeof VASCO_BUILD_REVISION === "string" ? VASCO_BUILD_REVISION : "unknown";
const FEATURES = [
  "bun-ts",
  "ts-contracts",
  "dsl",
  "validate",
  "doctor",
  "context",
  "worktree-print-path",
  "spec",
  "cli-schema",
  "doc-graph",
  "doc-index",
  "check-fix",
  "ratchet",
] as const;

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

async function resolveWorktreeRepo(
  loaded: LoadedWorkspace,
  projectName: string,
  options?: { readonly forCreate?: boolean },
): Promise<WorktreeRepo> {
  const ctx = await buildWorkspaceContext(loaded);
  const mainRoot = ctx.workspace.instanceRoot ?? loaded.root;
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
  const entry = ctx.projects.find((e) => e.id === projectName);
  if (options?.forCreate && entry?.access === "read-only") {
    throw new Error(
      `project ${JSON.stringify(projectName)} is read-only in .vasco/local.json; cannot create worktree`,
    );
  }
  if (p.source === "clone") {
    const pathRes = resolveProjectPathStructured(ctx, projectName);
    if (!pathRes.ok) {
      throw new Error(`${pathRes.code}: ${pathRes.message}`);
    }
    const stable = pathRes.path;
    if (!isNormalCheckout(stable)) {
      throw new Error(
        `${projectName} has no stable checkout; run \`vasco setup --only=${projectName}\``,
      );
    }
    return {
      project: projectName,
      repo: stable,
      stable,
      defaultBranch: p.defaultBranch ?? DEFAULT_PROJECT_BRANCH,
    };
  }
  return {
    project: projectName,
    repo: loaded.root,
    stable: "",
    defaultBranch: await resolveWorkspaceDefaultBranch(loaded.root),
  };
}

async function allWorktreeRepos(loaded: LoadedWorkspace): Promise<readonly WorktreeRepo[]> {
  const ctx = await buildWorkspaceContext(loaded);
  const mainRoot = ctx.workspace.instanceRoot ?? loaded.root;
  const wsName = resolveWorkspaceName(loaded, mainRoot);
  const repos: WorktreeRepo[] = [
    {
      project: wsName,
      repo: loaded.root,
      stable: mainRoot,
      defaultBranch: await resolveWorkspaceDefaultBranch(loaded.root),
    },
  ];
  for (const entry of ctx.projects) {
    if (entry.source !== "clone" || entry.state !== "present" || entry.resolvedPath === null) {
      continue;
    }
    if (!isNormalCheckout(entry.resolvedPath)) continue;
    repos.push({
      project: entry.id,
      repo: entry.resolvedPath,
      stable: entry.resolvedPath,
      defaultBranch: entry.defaultBranch ?? DEFAULT_PROJECT_BRANCH,
    });
  }
  return repos;
}

/** Discover the optional knowledge base beside the bundle, never relative to cwd or env. */
function knowledgeBasePaths(): { examples: string; conventions: string } | undefined {
  const scriptDir = dirname(Bun.main);
  const root =
    basename(Bun.main) === "main.ts" && basename(scriptDir) === "src"
      ? resolve(scriptDir, "..")
      : scriptDir;
  const paths = { examples: join(root, "examples"), conventions: join(root, "conventions") };
  try {
    if (statSync(paths.examples).isDirectory() && statSync(paths.conventions).isDirectory())
      return paths;
  } catch {
    // Standalone or incomplete distributions have no bundled knowledge base.
  }
  return undefined;
}

function availableFeatures(paths: ReturnType<typeof knowledgeBasePaths>): readonly string[] {
  return paths ? [...FEATURES, "examples"] : [...FEATURES];
}

async function handleVersion({ parsed }: CommandInvocation): Promise<number> {
  const format = parseOutputFormat(parsed.strings.format);
  const paths = knowledgeBasePaths();
  const info = {
    version: VERSION,
    build_revision: BUILD_REVISION,
    runtime: `bun ${Bun.version}`,
    features: availableFeatures(paths),
    ...(paths ? { paths } : {}),
  };
  if (format === "json") {
    printJson(info);
  } else {
    process.stdout.write(
      `vasco ${info.version} (revision ${info.build_revision}, ${info.runtime})\n`,
    );
  }
  return 0;
}

async function handleDoctor({ root: explicitRoot, parsed }: CommandInvocation): Promise<number> {
  const format = parseOutputFormat(parsed.strings.format);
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
    build_revision: BUILD_REVISION,
    runtime: `bun ${Bun.version}`,
    workspace_root: loaded.root,
    workspace_root_source: loaded.rootSource,
    workspace_main_root: mainRoot,
    workspace_name: loaded.workspace.name,
    registered_projects: loaded.projectNames.length,
    worktree_root: resolveWorktreeRoot(),
    session_roots: [...resolveSessionRoots()],
    env: {
      [ROOT_ENV]: process.env[ROOT_ENV] ?? "",
      [WORKTREE_ROOT_ENV]: process.env[WORKTREE_ROOT_ENV] ?? "",
      [SESSION_ROOT_ENV]: process.env[SESSION_ROOT_ENV] ?? "",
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
        ["version", `${report.version} (rev ${report.build_revision})`],
        ["runtime", report.runtime],
        ["workspace_root", `${report.workspace_root} (via ${report.workspace_root_source})`],
        ["workspace_main_root", report.workspace_main_root],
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

async function handleContext({ root: explicitRoot, parsed }: CommandInvocation): Promise<number> {
  const format = parseOutputFormat(parsed.strings.format);
  const loaded = loadWorkspace(explicitRoot);
  const ctx = await buildWorkspaceContext(loaded);

  if (format === "json") {
    printJson(ctx);
  } else {
    printTable(
      "Workspace context",
      ["field", "value"],
      [
        ["workspace", ctx.workspace.name || "(invalid)"],
        ["root", ctx.workspace.root],
        [
          "instance_root",
          ctx.workspace.instanceRoot !== null
            ? `${ctx.workspace.instanceRoot} (${ctx.workspace.instanceRootSource})`
            : "(unavailable)",
        ],
        ["linked_worktree", ctx.workspace.inLinkedWorktree ? "yes" : "no"],
        [
          "local_overlay",
          ctx.localOverlay.present
            ? `${ctx.localOverlay.path}${ctx.localOverlay.managedBy ? ` (managedBy: ${ctx.localOverlay.managedBy})` : ""}`
            : "(none)",
        ],
        [
          "coverage",
          `cwd=${ctx.coverage.inCwdTree.length}, instance=${ctx.coverage.atInstanceRoot.length}, external=${ctx.coverage.external.length}, unverifiable=${ctx.coverage.unverifiable.length}`,
        ],
      ],
    );
    printTable(
      "Projects",
      ["id", "source", "state", "location", "access", "edit", "path", "description"],
      ctx.projects.map((p) => [
        p.id,
        p.source,
        p.state,
        p.location ?? "-",
        p.access,
        p.edit,
        p.resolvedPath ?? p.canonicalPath,
        p.description,
      ]),
    );
    if (ctx.diagnostics.length > 0) {
      printDiagnostics(ctx.diagnostics, "table");
    }
  }
  return hasDiagnosticErrors(ctx.diagnostics) ? 1 : 0;
}

async function handleValidate({ root: explicitRoot, parsed }: CommandInvocation): Promise<number> {
  const format = parseOutputFormat(parsed.strings.format);
  const { loaded, diagnostics } = await validateWorkspace(explicitRoot, parsed.booleans.typecheck);

  // Keep lintContractJsdoc imported & reachable for DSL schema checks.
  void lintContractJsdoc;

  if (hasDiagnosticErrors(diagnostics)) {
    printDiagnostics(diagnostics, format);
    return 1;
  }
  if (format === "json") {
    printJson({
      ok: true,
      projects: loaded.projectNames.length,
      diagnostics: [],
    });
  } else {
    process.stdout.write(`ok (${loaded.projectNames.length} projects)\n`);
  }
  return 0;
}

async function handleSetup({ root: explicitRoot, parsed }: CommandInvocation): Promise<number> {
  const loaded = requireValidWorkspace(explicitRoot);
  const names = filterProjectNames(loaded.projectNames, parsed.lists.only ?? []);
  const { results, failures } = await setupProjects(loaded, names, !parsed.booleans["no-guards"]);

  printTable(
    "Setup summary",
    ["project", "state", "detail"],
    results.map((r) => [r.name, r.state, r.detail]),
  );
  return failures > 0 ? 1 : 0;
}

async function handleGuard(
  { root: explicitRoot, command: { name: sub }, parsed }: CommandInvocation,
  action: (repo: string, defaultBranch: string) => Promise<GuardStatus>,
): Promise<number> {
  if (action === removeGuards && !parsed.booleans.yes) {
    process.stderr.write("error: refusing to remove Git guards without --yes\n");
    return 1;
  }

  const format = parseOutputFormat(parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const ctx = await buildWorkspaceContext(loaded);
  const only = parsed.lists.only ?? [];
  const names = filterProjectNames(loaded.projectNames, only);
  const mainRoot = ctx.workspace.instanceRoot ?? loaded.root;
  const wsName = resolveWorkspaceName(loaded, mainRoot);

  interface Target {
    readonly name: string;
    readonly repo: string;
    readonly defaultBranch: string;
  }
  const targets: Target[] = [];
  if (parsed.booleans["include-workspace"] && only.length === 0) {
    if (existsSync(join(mainRoot, ".git"))) {
      targets.push({ name: wsName, repo: mainRoot, defaultBranch: "" });
    }
  }
  const entryById = new Map(ctx.projects.map((e) => [e.id, e]));
  for (const name of names) {
    const entry = entryById.get(name);
    if (
      entry === undefined ||
      entry.source !== "clone" ||
      entry.state !== "present" ||
      entry.resolvedPath === null
    ) {
      continue;
    }
    if (!existsSync(join(entry.resolvedPath, ".git"))) continue;
    targets.push({
      name,
      repo: entry.resolvedPath,
      defaultBranch: entry.defaultBranch ?? DEFAULT_PROJECT_BRANCH,
    });
  }

  const rows: (GuardStatus & { readonly name: string })[] = [];
  let failures = 0;
  for (const t of targets) {
    const st = await action(t.repo, t.defaultBranch);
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

async function handleProjectList({
  root: explicitRoot,
  parsed,
}: CommandInvocation): Promise<number> {
  if (parsed.booleans.all === true && parsed.booleans.selected === true) {
    process.stderr.write("error: --all and --selected are mutually exclusive\n");
    return 2;
  }
  const rawFormat = parsed.strings.format ?? "table";
  const format = rawFormat === "json" || rawFormat === "paths0" ? rawFormat : "table";
  const loaded = requireValidWorkspace(explicitRoot);
  const ctx = await buildWorkspaceContext(loaded);

  const stateFilter = parsed.strings.state;
  const accessFilter = parsed.strings.access;
  const onlySelected = parsed.booleans.selected === true;

  const filtered = ctx.projects.filter((e) => {
    if (onlySelected && !e.selected) return false;
    if (stateFilter !== undefined && e.state !== stateFilter) return false;
    if (accessFilter !== undefined && e.access !== accessFilter) return false;
    return true;
  });

  if (format === "paths0") {
    for (const e of filtered) {
      if (e.state === "present" && e.resolvedPath !== null) {
        process.stdout.write(`${e.resolvedPath}\0`);
      }
    }
    return 0;
  }

  if (format === "json") {
    printJson(
      filtered.map((e) => ({
        name: e.id,
        id: e.id,
        source: e.source,
        description: e.description,
        tags: e.tags,
        ...(e.repo !== undefined ? { repo: e.repo } : {}),
        default_branch: e.defaultBranch ?? "",
        canonical_path: e.canonicalPath,
        resolved_path: e.resolvedPath,
        selected: e.selected,
        state: e.state,
        location: e.location,
        access: e.access,
        edit: e.edit,
        present: e.state === "present",
        ...(e.reason !== undefined ? { reason: e.reason } : {}),
      })),
    );
  } else {
    printTable(
      "Projects",
      ["name", "source", "state", "location", "access", "path", "description"],
      filtered.map((e) => [
        e.id,
        e.source,
        e.state,
        e.location ?? "-",
        e.access,
        e.resolvedPath ?? e.canonicalPath,
        e.description,
      ]),
    );
  }
  return 0;
}

async function handleProjectPath({
  root: explicitRoot,
  command,
  parsed,
}: CommandInvocation): Promise<number> {
  if (!acceptsPositionals(command, parsed.positionals)) {
    process.stderr.write("error: `vasco project path <name>` requires exactly 1 project name\n");
    return 2;
  }
  const format = parsed.strings.format === "json" ? "json" : "plain";
  const loaded = requireValidWorkspace(explicitRoot);
  const ctx = await buildWorkspaceContext(loaded);
  const name = parsed.positionals[0] ?? "";
  const res = resolveProjectPathStructured(ctx, name);
  if (!res.ok) {
    if (format === "json") {
      printJson(res);
    } else {
      process.stderr.write(`error [${res.code}]: ${res.message}\n  fix: ${res.fix}\n`);
    }
    return 1;
  }
  if (format === "json") {
    printJson({
      ok: true,
      id: res.id,
      path: res.path,
      source: res.project.source,
      location: res.project.location,
      access: res.project.access,
      edit: res.project.edit,
    });
  } else {
    process.stdout.write(`${res.path}\n`);
  }
  return 0;
}

async function handleProjectAdd({
  root: explicitRoot,
  parsed,
}: CommandInvocation): Promise<number> {
  const name = parsed.strings.project ?? "";
  if (name.length === 0) {
    process.stderr.write("error: --project is required\n");
    return 2;
  }
  const description = parsed.strings.description ?? "";
  if (description.trim().length === 0) {
    process.stderr.write("error: --description is required\n");
    return 2;
  }
  const loaded = requireValidWorkspace(explicitRoot);
  const source = parsed.strings.source === "inline" ? "inline" : "clone";
  const res = await addProject(loaded.root, {
    name,
    source,
    description,
    ...(parsed.strings["repo-url"] !== undefined ? { repo: parsed.strings["repo-url"] } : {}),
    ...(parsed.strings["default-branch"] !== undefined
      ? { defaultBranch: parsed.strings["default-branch"] }
      : {}),
    ...(parsed.strings.path !== undefined ? { path: parsed.strings.path } : {}),
    ...(parsed.lists.tag !== undefined && parsed.lists.tag.length > 0
      ? { tags: parsed.lists.tag }
      : {}),
  });
  process.stderr.write(`project ${JSON.stringify(name)} added (${res.configPath})\n`);
  return 0;
}

async function handleProjectRm({ root: explicitRoot, parsed }: CommandInvocation): Promise<number> {
  const name = parsed.strings.project ?? "";
  if (name.length === 0) {
    process.stderr.write("error: --project is required\n");
    return 2;
  }
  if (!parsed.booleans.yes) {
    process.stderr.write("error: permanent project removal requires --yes\n");
    return 1;
  }
  const loaded = requireValidWorkspace(explicitRoot);
  await removeProject(loaded.root, name);
  process.stderr.write(`project ${JSON.stringify(name)} removed\n`);
  return 0;
}

async function handleProjectUpdate({
  root: explicitRoot,
  parsed,
}: CommandInvocation): Promise<number> {
  const projArg = parsed.strings.project ?? "";
  const allArg = parsed.booleans["all-projects"] === true;
  if (projArg.length > 0 && allArg) {
    process.stderr.write("error: --project and --all-projects are mutually exclusive\n");
    return 2;
  }
  if (projArg.length === 0 && !allArg) {
    process.stderr.write("error: pass --project=<name> or --all-projects\n");
    return 2;
  }
  const format = parseOutputFormat(parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const names = allArg ? loaded.projectNames : [projArg];
  const results = [];
  let failures = 0;
  for (const name of names) {
    const res = await updateOneProject(loaded, name, {
      fetch: !parsed.booleans["no-fetch"],
      pullFFOnly: parsed.booleans["pull-ff-only"] !== false,
      checkOnly: parsed.booleans.check === true,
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

async function handleWorktreeCreate({
  root: explicitRoot,
  command,
  parsed,
}: CommandInvocation): Promise<number> {
  const loaded = requireValidWorkspace(explicitRoot);
  const mainRoot = await resolveWorkspaceMainRoot(loaded.root);
  const wsName = resolveWorkspaceName(loaded, mainRoot);
  const allValidProjects = new Set([wsName, ...loaded.projectNames]);

  // Targeted AI-friendly recovery when 2 positionals are passed (the #1 recorded AI mistake!)
  if (!acceptsPositionals(command, parsed.positionals)) {
    const p0 = parsed.positionals[0] ?? "";
    const p1 = parsed.positionals[1] ?? "";
    const unambiguousSwap =
      parsed.positionals.length === 2 &&
      parsed.strings.project === undefined &&
      allValidProjects.has(p0) &&
      !allValidProjects.has(p1);
    printDiagnostics(
      [
        createDiagnostic({
          code: "INVALID_POSITIONAL_ARGS",
          file: "<argv>",
          field: "positionals",
          message: `\`vasco worktree create\` accepts exactly 1 positional argument (<name>) and requires \`--project <project>\`.`,
          got: `${parsed.positionals.length} positional arg(s)`,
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

  const name = parsed.positionals[0] ?? "";
  const projectName = parsed.strings.project ?? "";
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

  const repo = await resolveWorktreeRepo(loaded, projectName, { forCreate: true });
  const wtRoot = resolveWorktreeRoot();
  const from =
    parsed.strings.from !== undefined && parsed.strings.from.length > 0
      ? parsed.strings.from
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
    ...(parsed.strings.branch !== undefined ? { branch: parsed.strings.branch } : {}),
    from,
    fetch: !parsed.booleans["no-fetch"],
  });

  if (parsed.booleans["print-path"]) {
    process.stdout.write(`${created.path}\n`);
  } else if (parseOutputFormat(parsed.strings.format) === "json") {
    printJson({ project: repo.project, name, path: created.path, branch: created.branch });
  } else {
    process.stderr.write(
      `worktree ${repo.project}/${name} created\n  path: ${created.path}\n  branch: ${created.branch}\n`,
    );
  }
  return 0;
}

async function handleWorktreeList({
  root: explicitRoot,
  parsed,
}: CommandInvocation): Promise<number> {
  const format = parseOutputFormat(parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const wtRoot = resolveWorktreeRoot();
  const projectFilter = parsed.strings.project;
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

async function handleWorktreeRemove({
  root: explicitRoot,
  command,
  parsed,
}: CommandInvocation): Promise<number> {
  if (!acceptsPositionals(command, parsed.positionals) || !parsed.strings.project) {
    process.stderr.write("error: usage: vasco worktree remove <name> --project <project> --yes\n");
    return 2;
  }
  if (!parsed.booleans.yes) {
    process.stderr.write("error: worktree removal requires --yes\n");
    return 1;
  }
  const loaded = requireValidWorkspace(explicitRoot);
  const wtRoot = resolveWorktreeRoot();
  const project = parsed.strings.project;
  const name = parsed.positionals[0] ?? "";
  const repo = await resolveWorktreeRepo(loaded, project);
  const entries = await listWorktrees(wtRoot, [repo], project);
  const match = entries.find((e) => e.name === name && e.kind === "task");
  if (match === undefined) {
    process.stderr.write(`error: canonical task worktree ${project}/${name} not found\n`);
    return 1;
  }
  await removeWorktree(match, {
    force: parsed.booleans.force === true,
    deleteBranch: parsed.booleans["delete-branch"] === true,
  });
  process.stderr.write(`removed ${match.project}/${match.name} (${match.path})\n`);
  return 0;
}

async function handleWorktreeGc({
  root: explicitRoot,
  parsed,
}: CommandInvocation): Promise<number> {
  const format = parseOutputFormat(parsed.strings.format);
  const loaded = requireValidWorkspace(explicitRoot);
  const wtRoot = resolveWorktreeRoot();
  const repos = await allWorktreeRepos(loaded);
  const minAge = parsed.strings["min-age"];
  const pruneIgnoredMinAge = parsed.strings["prune-ignored-min-age"];
  if (minAge === undefined || pruneIgnoredMinAge === undefined)
    throw new Error("Missing declared worktree GC duration defaults.");
  const gcOpts = {
    minAgeMs: parseDurationMs(minAge),
    deleteBranch: parsed.booleans["delete-branch"] === true,
    pruneRegenerable: parsed.booleans["prune-regenerable"] === true,
    pruneIgnored: parsed.lists["prune-ignored-path"] ?? [],
    pruneIgnoredMinAgeMs: parseDurationMs(pruneIgnoredMinAge),
    legacyRoots: parsed.lists["legacy-root"] ?? [],
  };

  let actions;
  try {
    actions = await planGC(wtRoot, repos, gcOpts);
  } catch (err) {
    if (err instanceof WorktreeUsageError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 2;
    }
    throw err;
  }
  if (!parsed.booleans.yes) {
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

type SpecCliResult = (
  | ReturnType<typeof spec.initSpecs>
  | spec.ChangePackage
  | spec.SpecIndexResult
  | spec.SpecContextResult
  | spec.SpecQueryResult
  | spec.EvalBundleResult
  | spec.CheckSpecResult
  | spec.CloseSpecResult
  | spec.DropSpecResult
  | spec.SpecDiffResult
  | spec.ArchivedChange
  | spec.CheckDiffResult
  | Awaited<ReturnType<typeof spec.auditSpecs>>
) & { readonly advisories?: readonly Advisory[] };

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
  status: readonly Pick<
    spec.ChangeStatus,
    "id" | "kind" | "state" | "digest" | "title" | "refStates"
  >[],
): void {
  printTable(
    "Active Changes",
    ["id", "kind", "state", "digest", "title"],
    status.map((change) => [change.id, change.kind, change.state, change.digest, change.title]),
  );
  const refs = status.flatMap((change) =>
    (change.refStates ?? []).map((ref) => [
      change.id,
      ref.ref,
      ref.state,
      ref.state === "active"
        ? ref.changeState
        : ref.state === "closed"
          ? ref.closingCommit
          : ref.state === "dropped"
            ? ref.droppingCommit
            : "",
    ]),
  );
  if (refs.length)
    printTable("Cross-repo references", ["change", "ref", "state", "evidence"], refs);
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

function printSpecDiff(result: spec.SpecDiffResult): void {
  printSpecFields("spec diff", {
    ok: result.ok,
    base: result.base,
    mergeBase: result.mergeBase,
    head: result.head ?? "(unborn)",
    contractDigest: result.contractDigest,
    added: result.summary.added,
    modified: result.summary.modified,
    removed: result.summary.removed,
    anchorOnly: result.summary.anchorOnly,
    moved: result.summary.moved,
    reviewFlags: result.summary.reviewFlags,
  });
  if (result.changes.length) {
    printTable(
      "Requirement changes",
      ["operation", "reqId", "path", "normative", "anchors", "title"],
      result.changes.map((entry) => [
        entry.operation,
        entry.reqId,
        entry.previousPath ? `${entry.previousPath} -> ${entry.path}` : entry.path,
        entry.normativeChanged ? "yes" : entry.moved ? "moved" : "anchor-only",
        `+${entry.anchors.added.length}/-${entry.anchors.removed.length}${entry.anchors.downgraded ? " (downgraded)" : ""}`,
        entry.title,
      ]),
    );
  }
  if (result.reviewFlags.length) {
    printTable(
      "Review flags",
      ["code", "target", "message"],
      result.reviewFlags.map((flag) => [
        flag.code,
        flag.reqId ? `${flag.reqId} (${flag.path})` : flag.path,
        flag.message,
      ]),
    );
  }
}

function closeLocation({ path, line, endLine }: spec.CloseLocation) {
  return `${path}:${line}-${endLine}`;
}

function printClosePreview(preview: spec.ClosePreview): void {
  printSpecFields("Close preview", {
    id: preview.id,
    checkpointCommit: preview.checkpointCommit,
    ok: preview.ok,
  });
  printTable(
    "Mappings",
    ["reqId", "operation", "source", "destination", "integrated"],
    preview.mappings.map((row) => [
      row.reqId,
      row.operation,
      closeLocation(row.source),
      closeLocation(row.destination),
      String(row.integrated),
    ]),
  );
  for (const file of preview.files)
    process.stdout.write(`\n${file.action} ${file.path}\n${file.diff}`);
  for (const key of ["preExisting", "resulting", "blockers"] as const) {
    const findings = preview[key];
    process.stdout.write(`\n${key} (${findings.length})\n`);
    if (findings.length) process.stdout.write(formatDiagnosticsText(findings) + "\n");
  }
}

async function handleSpec({
  root: explicitRoot,
  command,
  parsed,
}: CommandInvocation): Promise<number> {
  const sub = command.name;
  const invalid = (message: string): number => {
    printDiagnostics(
      [
        createDiagnostic({
          code: "INVALID_SPEC_ARGUMENT",
          file: "<argv>",
          message,
          fix: `Use \`${commandUsage(command, "spec")}\`.`,
        }),
      ],
      "table",
    );
    return 2;
  };
  const { positionals, strings, booleans, lists } = parsed;
  if (!acceptsPositionals(command, positionals))
    return invalid("Incorrect number of positional arguments.");
  for (const flag of command.flags) {
    if (flag.required && flag.type === "string" && !strings[flag.name])
      return invalid(`Missing required --${flag.name}.`);
  }
  const formats = command.flags.find((flag) => flag.name === "format")?.choices ?? [];
  if (strings.format !== undefined && !formats.includes(strings.format))
    return invalid(
      `Expected --format=${formats.join(" or --format=") || "json or --format=table"}.`,
    );
  if (
    sub === "check" &&
    (lists["allow-warning"] ?? []).some(
      (code) =>
        !/^[A-Z][A-Z0-9_]*$/.test(code) ||
        !spec.SPEC_CHECK_WARNING_CODES.some((known) => known === code),
    )
  )
    return invalid("--allow-warning requires a known spec-check warning code per occurrence.");
  const format =
    booleans.json || strings.format === "json" || sub === "eval-bundle"
      ? "json"
      : strings.format === "markdown"
        ? "markdown"
        : "table";
  if (booleans["dry-run"] && parsed.explicitBooleans.has("apply") && !booleans.apply)
    return invalid("--dry-run cannot be combined with an explicitly disabled --apply.");
  const selectChange = sub === "status" && positionals.length === 1;
  const project = selectChange || booleans.summary || booleans["diagnostics-only"];
  if (project && (format !== "json" || booleans["include-text"]))
    return invalid("Compact output requires JSON without --include-text.");
  if (selectChange && booleans.summary) return invalid("Choose a change ID or --summary.");
  const output = <T extends SpecCliResult>(
    result: T,
    table: (result: T) => void,
    projection?: (result: T) => object,
  ): number => {
    const diagnostics = "diagnostics" in result ? result.diagnostics : [];
    if (format === "json") {
      if (project && projection)
        printJson({ ...projection(result), advisories: result.advisories });
      else printJson(booleans["include-text"] ? result : compactSpecOutput(result));
    } else {
      table(result);
      if (diagnostics.length) printDiagnostics(diagnostics, "table");
      printAdvisories(result.advisories);
    }
    return ("ok" in result && result.ok === false) || hasDiagnosticErrors(diagnostics) ? 1 : 0;
  };
  try {
    // This entrypoint deliberately bypasses all workspace and repository discovery.
    if (sub === "eval-bundle") {
      if (!booleans.stdin) return invalid("eval-bundle requires --stdin.");
      // Bundle consumers receive the complete EvalBundleResult, including all source.
      const result = spec.evalBundle(JSON.parse(readFileSync(0, "utf8")) as spec.SpecBundle);
      printJson(result);
      return hasDiagnosticErrors(result.diagnostics) ? 1 : 0;
    }
    const root = await spec.resolveSpecRepoRoot(resolve(explicitRoot ?? process.cwd()));
    const id = positionals[0] ?? "";
    const base = {
      ...(strings.base === undefined ? {} : { base: strings.base }),
      ...(strings.workspace === undefined ? {} : { workspace: resolve(strings.workspace) }),
    };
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
        return output(
          await spec.specStatus(root, base),
          ({ status }) => printSpecStatus(status),
          ({ status, diagnostics }) => {
            if (!selectChange) return { status, diagnostics };
            const matches = status.filter((row) => row.id === id);
            if (matches.length !== 1)
              throw new spec.SpecOperationError([
                createDiagnostic({
                  code: "CHANGE_NOT_FOUND",
                  file: "specs/changes",
                  message: `Expected one active change with ID ${id}.`,
                  fix: "Use a unique chg-<6char> from vasco spec index.",
                }),
              ]);
            return { status: matches, diagnostics };
          },
        );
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
        if (booleans["dry-run"]) {
          const preview = await spec.previewClose(root, id, {
            ...base,
            allowOpenRefs: booleans["allow-open-refs"] === true,
          });
          if (format === "json") printJson(preview);
          else printClosePreview(preview);
          return preview.ok ? 0 : 1;
        }
        return output(
          await spec.closeSpec(root, id, {
            ...base,
            apply: booleans.apply === true,
            allowOpenRefs: booleans["allow-open-refs"] === true,
          }),
          (result) =>
            printSpecFields("Closed change", {
              id: result.id,
              checkpointCommit: result.checkpointCommit,
              appliedPaths: result.appliedPaths.join(", "),
              trailer: result.trailer,
            }),
        );
      case "drop":
        return output(
          await spec.dropSpec(
            root,
            id,
            strings.reason === undefined ? {} : { reason: strings.reason },
          ),
          (result) =>
            printSpecFields("Dropped change", {
              id: result.id,
              dir: result.dir,
              removedPaths: result.removedPaths.join(", "),
              inboundRefs: result.inboundRefs.join(", ") || "(none)",
              ...(result.reason === undefined ? {} : { reason: result.reason }),
              trailer: result.trailer,
            }),
        );
      case "diff": {
        const result = await spec.specDiff(root, { base: strings.base ?? "" });
        if (format === "markdown") {
          process.stdout.write(spec.formatSpecDiffMarkdown(result));
          return result.ok && !hasDiagnosticErrors(result.diagnostics) ? 0 : 1;
        }
        return output(result, printSpecDiff);
      }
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
            allowWarnings: [...new Set(lists["allow-warning"])],
            fixAnchors: booleans["fix-anchors"] === true,
            requireSpecs: booleans["require-specs"] === true,
          }),
          (result) =>
            printSpecCheck(
              "spec check",
              result.index,
              result.diagnostics,
              result.ok,
              result.fixedAnchors.length,
            ),
          ({ ok, diagnostics, anchorFixes, fixedAnchors }) => ({
            ok,
            diagnostics,
            anchorFixes,
            fixedAnchors,
          }),
        );
      case "check-diff":
        return output(await spec.checkDiff(root, id), (result) =>
          printSpecFields("spec check-diff", {
            ok: result.ok,
            checkedCommits: result.checkedCommits.length,
            ...specDiagnosticCounts(result.diagnostics),
          }),
        );
      case "audit": {
        const audit = await spec.auditSpecs(root);
        const evaluation: spec.LiveEvalBundleResult = audit.evaluation;
        const { advisories, ...rest } = evaluation;
        return output(
          { ...audit, evaluation: rest, ...(advisories === undefined ? {} : { advisories }) },
          (result) => {
            printSpecCheck(
              "spec audit",
              result.evaluation.index,
              result.diagnostics,
              !hasDiagnosticErrors(result.diagnostics),
              0,
            );
            if (result.overlappingFiles) {
              process.stdout.write(
                `Overlapping files: ${result.overlappingFiles.length}${result.overlappingFiles.length === 100 ? " (first 100; display limit reached)" : ""}\n`,
              );
              for (const row of result.overlappingFiles)
                process.stdout.write(`  ${row.file}: ${row.areas.join(", ")}\n`);
            }
            if (result.uncoveredSummary) {
              process.stdout.write(
                `Uncovered files: ${result.uncoveredSummary.totalFiles} in ${result.uncoveredSummary.totalDirectories} directories${result.uncoveredSummary.totalDirectories > 100 ? " (first 100 groups shown)" : ""}\n`,
              );
              for (const row of result.uncoveredAreas ?? [])
                process.stdout.write(`  ${row.directory}: ${row.fileCount}\n`);
            }
          },
          ({ evaluation: { index }, ...findings }) => {
            const limits = index.config.bloatLimits;
            return {
              ...findings,
              headroom: index.livingSpecs.map((file) => ({
                path: file.path,
                remainingLines: (limits?.maxLines ?? 300) - file.lineCount,
                remainingReqs: (limits?.maxReqs ?? 25) - file.requirements.length,
              })),
            };
          },
        );
      }
      default:
        return invalid("Unknown spec subcommand.");
    }
  } catch (error) {
    if (isBrokenPipe(error)) throw error;
    printDiagnostics(
      error instanceof spec.SpecOperationError
        ? error.diagnostics
        : error instanceof RetiredSelectorError
          ? [error.diagnostic]
          : [
              createDiagnostic({
                code: "SPEC_ERROR",
                file: "<spec>",
                message: String(error),
                fix: "Check the input and repository state.",
              }),
            ],
      format === "json" ? "json" : "table",
    );
    return 1;
  }
}

function handleHook({ command, parsed }: CommandInvocation): number {
  const policy = parsed.strings.policy;
  if (policy === "combined") return runPreToolUseHookMain();
  if (policy === "git") return runGitHookMain();
  if (policy === "worktree") return runWorktreeHookMain();
  const choices = command.flags.find((flag) => flag.name === "policy")?.choices ?? [];
  const expected = [...choices.slice(0, -1), "or " + choices.at(-1)].join(", ");
  process.stderr.write(
    `error: unknown --policy ${JSON.stringify(policy)} (expected ${expected})\n`,
  );
  return 2;
}

type CliHandler = (invocation: CommandInvocation) => number | Promise<number>;

const COMMAND_HANDLERS = {
  version: handleVersion,
  doctor: handleDoctor,
  context: handleContext,
  validate: handleValidate,
  setup: handleSetup,
  "guard install": (invocation) => handleGuard(invocation, installGuards),
  "guard status": (invocation) => handleGuard(invocation, inspectGuards),
  "guard remove": (invocation) => handleGuard(invocation, removeGuards),
  "project list": handleProjectList,
  "project path": handleProjectPath,
  "project add": handleProjectAdd,
  "project update": handleProjectUpdate,
  "project rm": handleProjectRm,
  "worktree create": handleWorktreeCreate,
  "worktree list": handleWorktreeList,
  "worktree remove": handleWorktreeRemove,
  "worktree gc": handleWorktreeGc,
  "spec init": handleSpec,
  "spec new": handleSpec,
  "spec delta-init": handleSpec,
  "spec index": handleSpec,
  "spec context": handleSpec,
  "spec query": handleSpec,
  "spec status": handleSpec,
  "spec approve": handleSpec,
  "spec amend": handleSpec,
  "spec close": handleSpec,
  "spec drop": handleSpec,
  "spec diff": handleSpec,
  "spec history": handleSpec,
  "spec check": handleSpec,
  "spec check-diff": handleSpec,
  "spec eval-bundle": handleSpec,
  "spec audit": handleSpec,
  "spec check-anchors": runCheckAnchors,
  "hook pre-tool-use": handleHook,
  schema: (invocation) => runSchema(invocation, availableFeatures(knowledgeBasePaths())),
  "doc outline": runDoc,
  "doc show": runDoc,
  "doc find": runDoc,
  "doc refs": runDoc,
  "doc new": runDocNew,
  "doc mv": runDocMv,
  check: runCheck,
  fix: runFix,
  "ratchet snapshot": runRatchet,
  "ratchet check": runRatchet,
  "ratchet tighten": runRatchet,
  "ratchet approve": runRatchet,
} satisfies Readonly<Record<CommandRoute, CliHandler>>;

export async function runCli(argv: readonly string[]): Promise<number> {
  const invocation = resolveInvocation(argv, VERSION);
  switch (invocation.kind) {
    case "help":
      process.stdout.write(invocation.text);
      return 0;
    case "diagnostics":
      printDiagnostics(invocation.diagnostics, "table");
      return 2;
    case "error":
      process.stderr.write(invocation.text);
      return 2;
    case "command":
      try {
        return await COMMAND_HANDLERS[invocation.route](invocation);
      } catch (error) {
        if (!(error instanceof RetiredSelectorError)) throw error;
        const { strings, booleans } = invocation.parsed;
        printDiagnostics(
          [error.diagnostic],
          strings.format === "json" || booleans.json === true ? "json" : "table",
        );
        return 1;
      }
  }
}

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
