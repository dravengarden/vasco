// Process boundary shared by the capture tool and the regression tests.
// All Git operations and CLI mutations are confined to disposable directories.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const sourceRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
export const fixtureRoot = join(sourceRoot, "tests/fixtures/contract-freeze-v3");

export type Files = Readonly<Record<string, string>>;

export function readFixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(fixtureRoot, name), "utf8")) as T;
}

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object.");
  return value as Record<string, unknown>;
}

export interface CliStep {
  readonly label?: string;
  readonly argv: readonly string[];
  readonly stdin?: string;
  readonly stdinJson?: unknown;
  /** Create a deterministic fixture commit before invoking the CLI. */
  readonly commit?: readonly string[];
}

export interface Scenario {
  readonly name: string;
  readonly setup: "empty" | "repo" | "workspace";
  readonly files?: Files;
  readonly steps: readonly CliStep[];
}

export interface Invocation {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CliContract {
  readonly code: number;
  readonly stdout: { readonly json: unknown } | { readonly text: string };
  readonly stderr: string;
}

export interface FrozenScenario extends Scenario {
  readonly steps: readonly (CliStep & { readonly expected: CliContract })[];
}

export interface Sandbox {
  readonly dir: string;
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  git(cwd: string, ...args: string[]): string;
  write(files: Files, root?: string): void;
  invoke(step: CliStep): Invocation;
}

function spawn(
  argv: readonly string[],
  cwd: string,
  env: Sandbox["env"],
  stdin?: string,
): Invocation {
  const result = Bun.spawnSync(argv, {
    cwd,
    env,
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function initRepo(sandbox: Sandbox, dir: string): void {
  mkdirSync(dir, { recursive: true });
  sandbox.git(dir, "init", "-b", "main", "--object-format=sha1", "--template=");
}

function commit(sandbox: Sandbox, dir: string, args: readonly string[]): void {
  sandbox.git(dir, "add", "-A");
  sandbox.git(dir, "commit", "--allow-empty", "--no-gpg-sign", ...args);
}

function setDefaultBranch(sandbox: Sandbox, dir: string): void {
  sandbox.git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  sandbox.git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
}

export function withSandbox<T>(
  scenario: Pick<Scenario, "setup" | "files">,
  run: (sandbox: Sandbox) => T,
): T {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vasco-contract-")));
  try {
    const root = join(dir, "repo");
    const cwd = join(dir, "outside");
    const home = join(dir, "user");
    for (const path of [root, cwd, home]) mkdirSync(path);
    // Do not inherit Git config, agent environment, Bun preloads, credentials,
    // workspace roots, or the caller's checkout. No command needs a network.
    const env = {
      PATH: process.env["PATH"],
      HOME: home,
      XDG_CONFIG_HOME: home,
      TMPDIR: dir,
      LC_ALL: "C",
      TZ: "UTC",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CEILING_DIRECTORIES: dir,
      GIT_AUTHOR_NAME: "Fixture Author",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture Author",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
      VASCO_WORKTREE_ROOT: join(dir, "worktrees"),
      VASCO_SESSION_WORKTREE_ROOT: join(dir, "sessions"),
    };
    const sandbox: Sandbox = {
      dir,
      root,
      env,
      git(directory, ...args) {
        const result = spawn(["git", ...args], directory, env);
        if (result.code !== 0)
          throw new Error(`Fixture git ${args.join(" ")} failed: ${result.stderr}`);
        return result.stdout.trim();
      },
      write(files, destination = root) {
        for (const [path, content] of Object.entries(files)) {
          const full = join(destination, path);
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, content, "utf8");
        }
      },
      invoke(step) {
        if (step.commit !== undefined) commit(sandbox, root, step.commit);
        const argv = step.argv.map((arg) => arg.replaceAll("$ROOT", root).replaceAll("$TMP", dir));
        return spawn(
          [
            "bun",
            "--config=" + join(sourceRoot, "bunfig.toml"),
            "--no-env-file",
            join(sourceRoot, "src/main.ts"),
            ...argv,
          ],
          cwd,
          env,
          step.stdinJson === undefined ? step.stdin : JSON.stringify(step.stdinJson),
        );
      },
    };

    sandbox.write(scenario.files ?? {});
    if (scenario.setup !== "empty") {
      initRepo(sandbox, root);
      commit(sandbox, root, ["-m", "Fixture checkpoint"]);
    }
    if (scenario.setup === "workspace") {
      setDefaultBranch(sandbox, root);
      // An already-present external checkout, with only local tracking refs.
      // This exercises setup/update/guard without a remote service.
      const component = join(root, "projects/component");
      initRepo(sandbox, component);
      sandbox.write({ "README.md": "# Component\n" }, component);
      commit(sandbox, component, ["-m", "Component checkpoint"]);
      setDefaultBranch(sandbox, component);
    }
    return run(sandbox);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CHANGE_ID = /^chg-[0-9a-hjkmnp-tv-z]{6}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function checkedPlaceholder(value: unknown, pattern: RegExp, placeholder: string): string {
  if (typeof value !== "string" || !pattern.test(value))
    throw new Error(`Invalid volatile field ${placeholder}: ${JSON.stringify(value)}`);
  return placeholder;
}

function normalizeDoctor(value: unknown, sandbox: Sandbox): void {
  const report = record(value);
  const env = record(report.env);
  const { VASCO_ROOT, VASCO_WORKTREE_ROOT, VASCO_SESSION_WORKTREE_ROOT, ...compatibility } = env;
  // Keep public values and the count/values of unset compatibility variables,
  // without publishing historical environment names in the fixtures.
  report.env = {
    VASCO_ROOT,
    VASCO_WORKTREE_ROOT,
    VASCO_SESSION_WORKTREE_ROOT,
    compatibilityValues: Object.values(compatibility).toSorted(),
  };
  const capabilities = record(report.capabilities);
  if (capabilities.tsgo_typecheck === tsgoAvailability(sandbox))
    capabilities.tsgo_typecheck = "$TSGO_AVAILABILITY";
}

function tsgoAvailability(sandbox: Sandbox): string {
  return spawn(["sh", "-c", "command -v tsgo"], sandbox.dir, sandbox.env).code === 0
    ? "available"
    : "unavailable (runtime-only host)";
}

/** Preserve exact text or deserialized JSON; normalize only known run-specific fields. */
export function cliContract(raw: Invocation, step: CliStep, sandbox: Sandbox): CliContract {
  const paths = (text: string) =>
    text.replaceAll(sandbox.dir, "$TMP").replaceAll(sourceRoot, "$SOURCE");
  const stdout = paths(raw.stdout);
  const stderr = paths(raw.stderr);
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    let text = stdout;
    if (step.argv.includes("doctor")) {
      text = text.replace(
        new RegExp("^(tsgo +)" + tsgoAvailability(sandbox).replace(/[()]/g, "\\$&") + "$", "m"),
        "$1$TSGO_AVAILABILITY",
      );
    }
    if (step.argv.includes("doctor") || step.argv.includes("setup")) {
      // The final column ruler depends on the original absolute path lengths.
      // The headers, other column widths, cells and line breaks remain exact.
      text = text.replace(/^(-+(?:  -+)*  )-+$/m, "$1$PATH_COLUMN_WIDTH");
    }
    return { code: raw.code, stdout: { text }, stderr };
  }

  if (step.argv.includes("doctor")) normalizeDoctor(value, sandbox);
  if (raw.code === 0 && step.argv.includes("spec")) {
    if (step.argv.includes("new")) {
      const change = record(value);
      const meta = record(change.meta);
      const id = meta.id;
      const replacement = checkedPlaceholder(id, CHANGE_ID, "$CHANGE_ID");
      meta.created = checkedPlaceholder(meta.created, INSTANT, "$CREATED");
      change.digest = checkedPlaceholder(change.digest, DIGEST, "$DIGEST");
      // The same minted ID must appear in each returned path and metadata.
      value = JSON.parse(JSON.stringify(change).replaceAll(String(id), replacement));
    } else if (step.argv.includes("approve") || step.argv.includes("amend")) {
      const meta = record(record(value).meta);
      const approved = record(meta.approved);
      approved.at = checkedPlaceholder(approved.at, INSTANT, "$APPROVED_AT");
      if (step.argv.includes("amend")) {
        if (!Array.isArray(meta.amendments)) throw new Error("Expected amendment log.");
        for (const amendment of meta.amendments) {
          const entry = record(amendment);
          entry.at = checkedPlaceholder(entry.at, INSTANT, "$AMENDED_AT");
        }
      }
    }
  }
  return { code: raw.code, stdout: { json: value }, stderr };
}
