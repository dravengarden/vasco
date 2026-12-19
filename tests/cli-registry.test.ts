import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  acceptsPositionals,
  COMMANDS,
  commandUsage,
  describeCli,
  describeTarget,
  EXIT_CODES,
  GLOBAL_FLAGS,
  renderCommandHelp,
  resolveInvocation,
  type CliSchema,
  type CommandInvocation,
  type CommandSpec,
  type Confirmation,
} from "../src/cli/registry.ts";
import { record, withSandbox, type Invocation } from "./cli-sandbox.ts";

// Independent inventory of CLI paths, mutation gates, positional shapes,
// and flag order. A registry omission must not pass merely because discovery
// and dispatch both consult the same incomplete list.
const specOutput = "json format";
const specText = specOutput + " include-text";
const guardFlags = "only include-workspace format yes";
const EXPECTED = [
  ["version", false, "none", "", "format"],
  ["doctor", false, "none", "", "format"],
  ["context", false, "none", "", "format"],
  ["validate", false, "none", "", "format typecheck"],
  ["setup", true, "none", "", "only no-guards"],
  ["guard", true, "none", "", ""],
  ["guard install", true, "none", "", guardFlags],
  ["guard status", false, "none", "", guardFlags],
  ["guard remove", true, "yes_required", "", guardFlags],
  ["project", true, "none", "", ""],
  ["project list", false, "none", "", "all selected state access format"],
  ["project path", false, "none", "name", "format"],
  ["project add", true, "none", "", "project source description repo-url default-branch path tag"],
  ["project update", true, "none", "", "project all-projects no-fetch pull-ff-only check format"],
  ["project rm", true, "yes_required", "", "project yes"],
  ["worktree", true, "none", "", ""],
  ["worktree create", true, "none", "name", "project branch from no-fetch print-path format"],
  ["worktree list", false, "none", "", "format project"],
  ["worktree remove", true, "yes_required", "name", "project force delete-branch yes"],
  [
    "worktree gc",
    true,
    "dry_run",
    "",
    "min-age prune-regenerable prune-ignored-path prune-ignored-min-age legacy-root delete-branch yes format",
  ],
  ["spec", true, "none", "", ""],
  ["spec init", true, "none", "", specOutput],
  ["spec new", true, "none", "slug", "kind title area target ref " + specText],
  ["spec delta-init", true, "none", "chg-id req-id...", specText],
  ["spec index", false, "none", "", specText],
  ["spec context", false, "none", "paths...", specText],
  ["spec query", false, "none", "term", specOutput],
  ["spec status", false, "none", "?chg-id", "base " + specText + " workspace summary"],
  ["spec approve", true, "none", "chg-id", "digest by " + specText],
  ["spec amend", true, "none", "chg-id", "reason " + specText],
  [
    "spec close",
    true,
    "none",
    "chg-id",
    "dry-run apply " + specOutput + " workspace allow-open-refs",
  ],
  ["spec drop", true, "none", "chg-id", "reason " + specOutput],
  ["spec diff", false, "none", "", "base " + specOutput],
  ["spec history", false, "none", "chg-id", specText],
  [
    "spec check",
    true,
    "none",
    "",
    "base strict fix-anchors " +
      specText +
      " diagnostics-only require-specs workspace allow-warning",
  ],
  ["spec check-diff", false, "none", "range", specOutput],
  ["spec eval-bundle", false, "none", "", "stdin"],
  ["spec audit", false, "none", "", specText + " summary"],
  ["spec check-anchors", false, "none", "?anchor...", "format all"],
  ["hook", false, "none", "", ""],
  ["hook pre-tool-use", false, "none", "", "policy"],
  ["schema", false, "none", "?cmd ?sub", "format"],
  ["doc", true, "none", "", ""],
  ["doc outline", false, "none", "file", "format"],
  ["doc show", false, "none", "target", "span-only format"],
  ["doc find", false, "none", "", "text scope area status kind unverified in format"],
  ["doc refs", false, "none", "target", "format"],
  ["doc new", true, "dry_run", "path", "description status category title dry-run format"],
  ["doc mv", true, "dry_run", "old-path new-path", "dry-run plan-digest format"],
  [
    "check",
    false,
    "none",
    "",
    "only ratchet-snapshot changed base strict strict-specs allow-warning require-specs format workspace",
  ],
  ["fix", true, "dry_run", "?paths...", "only include-protected dry-run format"],
  ["ratchet", true, "none", "", ""],
  ["ratchet snapshot", false, "none", "", "snapshot format"],
  ["ratchet check", false, "none", "", "base snapshot format"],
  ["ratchet tighten", true, "dry_run", "", "snapshot ratchet dry-run format"],
  ["ratchet approve", true, "none", "id", "digest reason by base snapshot format"],
] as const satisfies readonly (readonly [string, boolean, Confirmation, string, string])[];

interface Entry {
  readonly path: string;
  readonly parent: string | undefined;
  readonly spec: CommandSpec;
}

function flatten(commands: readonly CommandSpec[], parent?: string): Entry[] {
  return commands.flatMap((spec) => [
    { path: parent ? parent + " " + spec.name : spec.name, parent, spec },
    ...flatten(spec.subcommands ?? [], spec.name),
  ]);
}

const entries = flatten(COMMANDS);
const leaves = entries.filter(({ spec }) => spec.subcommands === undefined);

function declared(path: string): CommandSpec {
  const entry = entries.find((candidate) => candidate.path === path);
  if (!entry) throw new Error("Missing registry entry: " + path);
  return entry.spec;
}

function resolveLeaf(path: string, ...args: string[]): CommandInvocation {
  const result = resolveInvocation([...path.split(" "), ...args], "test");
  if (result.kind !== "command")
    throw new Error("Expected leaf invocation of " + path + ": " + JSON.stringify(result));
  expect<string>(result.route).toBe(path);
  expect(result.command).toBe(declared(path));
  return result;
}

function parseJson(raw: Invocation): unknown {
  expect(raw.code).toBe(0);
  expect(raw.stderr).toBe("");
  return JSON.parse(raw.stdout) as unknown;
}

function target(cmd: string, sub: string) {
  const result = describeTarget(cmd, sub);
  if (!result.ok) throw new Error(result.diagnostic.message);
  return result.schema;
}

describe("typed CLI registry", () => {
  test("complete ordered command tree with explicit mutation and confirmation metadata", () => {
    expect(
      entries.map(({ path, spec }) => [
        path,
        spec.mutates,
        spec.confirmation,
        spec.args
          .map((arg) => (arg.required ? "" : "?") + arg.name + (arg.variadic ? "..." : ""))
          .join(" "),
        spec.flags.map((flag) => flag.name).join(" "),
      ]),
    ).toEqual(EXPECTED.map((expected) => [...expected]));
    expect(new Set(entries.map(({ path }) => path)).size).toBe(entries.length);
    expect(Object.keys(EXIT_CODES)).toEqual(["0", "1", "2"]);
    expect(EXIT_CODES[0]).toBe("Success");
    expect(EXIT_CODES[1]).toContain("Operation or validation failure");
    expect(EXIT_CODES[2]).toBe("Invalid CLI invocation");
    for (const { spec } of entries) {
      expect(spec.summary.trim().length).toBeGreaterThan(0);
      expect(spec.exitCodes).toEqual(EXIT_CODES);
      expect(new Set(spec.flags.map((flag) => flag.name)).size).toBe(spec.flags.length);
      expect(new Set(spec.args.map((arg) => arg.name)).size).toBe(spec.args.length);
      for (const [index, arg] of spec.args.entries()) {
        expect(arg.description.length).toBeGreaterThan(0);
        if (arg.variadic) expect(index).toBe(spec.args.length - 1);
        if (!arg.required)
          expect(spec.args.slice(index + 1).every((following) => !following.required)).toBe(true);
      }
      for (const flag of spec.flags) {
        expect(flag.description.length).toBeGreaterThan(0);
        if (flag.default !== undefined) expect<string>(typeof flag.default).toBe(flag.type);
        if (flag.choices) expect(flag.type).toBe("string");
      }
      if (spec.subcommands) {
        expect(spec.mutates).toBe(spec.subcommands.some((child) => child.mutates));
        expect(spec.confirmation).toBe("none");
        expect(spec.subcommands.every((child) => child.subcommands === undefined)).toBe(true);
      }
      if (spec.confirmation !== "none") {
        const yes = spec.flags.find((flag) => flag.name === "yes");
        const dryRun = spec.flags.find((flag) => flag.name === "dry-run");
        expect(spec.mutates).toBe(true);
        if (spec.confirmation === "dry_run" && dryRun !== undefined) {
          expect(dryRun.type).toBe("boolean");
          expect(dryRun.default).toBe(false);
          expect(dryRun.required === true).toBe(false);
          expect(yes).toBe(undefined);
        } else {
          expect(yes?.type).toBe("boolean");
          expect(yes?.default).toBe(false);
          expect(yes?.required === true).toBe(spec.confirmation === "yes_required");
        }
      }
    }
  });

  test("registry argument shapes drive existing arity checks, including optional and variadic args", () => {
    for (const path of ["project path", "worktree create", "worktree remove", "spec approve"]) {
      expect(acceptsPositionals(declared(path), [])).toBe(false);
      expect(acceptsPositionals(declared(path), ["one"])).toBe(true);
      expect(acceptsPositionals(declared(path), ["one", "two"])).toBe(false);
    }
    expect(acceptsPositionals(declared("spec delta-init"), ["chg-123456"])).toBe(false);
    expect(
      acceptsPositionals(declared("spec delta-init"), ["chg-123456", "req-123456", "req-234567"]),
    ).toBe(true);
    expect(acceptsPositionals(declared("spec context"), [])).toBe(false);
    expect(acceptsPositionals(declared("spec context"), ["a", "b", "c"])).toBe(true);
    expect(acceptsPositionals(declared("spec init"), ["extra"])).toBe(false);
    for (const args of [[], ["version"], ["spec", "index"]])
      expect(acceptsPositionals(declared("schema"), args)).toBe(true);
    expect(acceptsPositionals(declared("schema"), ["spec", "index", "extra"])).toBe(false);
    for (const [path, flag] of [
      ["project add", "project"],
      ["project rm", "project"],
      ["worktree create", "project"],
      ["worktree remove", "project"],
      ["spec new", "kind"],
      ["spec approve", "digest"],
      ["spec amend", "reason"],
      ["spec eval-bundle", "stdin"],
      ["doc new", "description"],
    ] as const) {
      expect(declared(path).flags.find((spec) => spec.name === flag)?.required).toBe(true);
    }
  });

  test("dispatch parses each declared flag and default through the same registry", () => {
    for (const { path, spec } of leaves) {
      const defaults = resolveLeaf(path).parsed;
      for (const flag of spec.flags) {
        const token = "--" + flag.name;
        if (flag.type === "boolean") {
          expect(defaults.booleans[flag.name]).toBe(flag.default === true);
          expect(resolveLeaf(path, token).parsed.booleans[flag.name]).toBe(true);
          expect(resolveLeaf(path, token + "=false").parsed.booleans[flag.name]).toBe(false);
          expect(resolveLeaf(path, token, "--no-" + flag.name).parsed.booleans[flag.name]).toBe(
            false,
          );
        } else if (flag.type === "string") {
          const value = flag.choices?.[0] ?? "sample";
          expect<string | boolean | undefined>(defaults.strings[flag.name]).toBe(flag.default);
          expect(resolveLeaf(path, token + "=" + value).parsed.strings[flag.name]).toBe(value);
          expect(resolveLeaf(path, token, value).parsed.strings[flag.name]).toBe(value);
        } else {
          expect(defaults.lists[flag.name]).toEqual([]);
          expect(
            resolveLeaf(path, token + "=first", token, "second").parsed.lists[flag.name],
          ).toEqual(["first", "second"]);
        }
      }
      const unknown = resolveInvocation([...path.split(" "), "--unregistered-flag"], "test");
      if (spec.parser === "hook") {
        expect(unknown).toEqual({
          kind: "error",
          text: 'error: unknown flag "--unregistered-flag"\n',
        });
      } else {
        if (unknown.kind !== "diagnostics") throw new Error("Unknown flag accepted by " + path);
        expect(unknown.diagnostics.length).toBe(1);
        expect(unknown.diagnostics[0]?.code).toBe("UNKNOWN_FLAG");
        expect(unknown.diagnostics[0]?.file).toBe("<argv>");
        expect(unknown.diagnostics[0]?.expected).toBe(
          spec.flags.length ? spec.flags.map((flag) => "--" + flag.name).join(", ") : "no flags",
        );
      }
    }
    expect(resolveLeaf("setup", "--only=a,b", "--only", "c").parsed.lists.only).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(
      resolveLeaf("worktree gc", "--prune-ignored-path=a,b", "--prune-ignored-path=c").parsed.lists[
        "prune-ignored-path"
      ],
    ).toEqual(["a,b", "c"]);
    expect(
      resolveLeaf("worktree gc", "--legacy-root=/a", "--legacy-root", "/b").parsed.lists[
        "legacy-root"
      ],
    ).toEqual(["/a", "/b"]);
  });

  test("every leaf answers help and rejects trailing arguments through the registry", () => {
    for (const { path, parent, spec } of leaves) {
      const argv = path.split(" ");
      expect(resolveInvocation([...argv, "--help"], "test")).toEqual({
        kind: "help",
        text: renderCommandHelp(spec, parent),
      });
      if (spec.parser === "hook" || spec.args.length > 0) continue;
      const extra = resolveInvocation([...argv, "extra"], "test");
      if (extra.kind !== "diagnostics") throw new Error("Trailing argument accepted by " + path);
      expect(extra.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "UNEXPECTED_ARGUMENT",
      ]);
      expect(extra.diagnostics[0]?.got).toBe("extra");
    }
    const ctxUnknown = resolveInvocation(["context", "--unknown"], "test");
    if (ctxUnknown.kind !== "diagnostics") throw new Error("context accepted an unknown flag.");
    expect(ctxUnknown.diagnostics[0]?.code).toBe("UNKNOWN_FLAG");
  });

  test("format flags accept only declared choices and reject empty values", () => {
    const formatted = leaves.filter(({ spec }) =>
      spec.flags.some((flag) => flag.name === "format" && flag.choices !== undefined),
    );
    expect(formatted.length).toBeGreaterThan(0);
    for (const { path, spec } of formatted) {
      const choices = spec.flags.find((flag) => flag.name === "format")?.choices ?? [];
      expect(choices).not.toContain("yaml");
      expect(choices).not.toContain("");
      for (const value of ["yaml", ""]) {
        const result = resolveInvocation([...path.split(" "), "--format=" + value], "test");
        if (result.kind !== "diagnostics") throw new Error(`--format=${value} accepted by ${path}`);
        expect(result.diagnostics[0]?.code).toBe("INVALID_FLAG_VALUE");
        expect(result.diagnostics[0]?.expected).toBe(choices.join(" | "));
      }
    }
  });

  test("warning allowances and strict-specs are registered in dispatch, help, and schema", () => {
    expect(
      entries
        .filter(({ spec }) => spec.flags.some((flag) => flag.name === "allow-warning"))
        .map(({ path }) => path),
    ).toEqual(["spec check", "check"]);
    expect(resolveLeaf("check").parsed.lists["allow-warning"]).toEqual([]);
    expect(
      resolveLeaf(
        "check",
        "--allow-warning=STALE_CHANGE",
        "--allow-warning",
        "DOC_DESCRIPTION_MISSING",
        "--allow-warning",
        "STALE_CHANGE",
      ).parsed.lists["allow-warning"],
    ).toEqual(["STALE_CHANGE", "DOC_DESCRIPTION_MISSING", "STALE_CHANGE"]);

    withSandbox({ setup: "empty" }, (sandbox) => {
      const schema = parseJson(sandbox.invoke({ argv: ["schema", "--format=json"] })) as CliSchema;
      expect(Object.hasOwn(schema, "api_version")).toBe(false);
      const command = schema.commands.find(({ name }) => name === "check");
      expect(command?.flags.find(({ name }) => name === "allow-warning")?.type).toBe("string-list");
      expect(command?.usage).toContain("[--allow-warning=<CODE>]...");
      expect(parseJson(sandbox.invoke({ argv: ["schema", "check"] }))).toEqual(command);
      const spec = schema.commands.find(({ name }) => name === "spec");
      const sub = spec?.subcommands?.find(({ name }) => name === "check");
      expect(sub?.flags.some(({ name }) => name === "allow-warning")).toBe(true);
      expect(sub?.flags.some(({ name }) => name === "strict-specs")).toBe(false);
      expect(command?.flags.find(({ name }) => name === "strict-specs")?.type).toBe("boolean");
      expect(sub?.usage).toContain("--allow-warning");

      const help = sandbox.invoke({ argv: ["check", "--help"] });
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("[--allow-warning=<CODE>]...");
      expect(help.stdout).toContain("Repeatable warning code to exempt from --strict");
      const specHelp = sandbox.invoke({ argv: ["spec", "check", "--help"] });
      expect(specHelp.code).toBe(0);
      expect(specHelp.stdout).toContain("--allow-warning");
      const rejected = sandbox.invoke({ argv: ["spec", "check", "--allow-warning=UNKNOWN"] });
      expect(rejected.code).toBe(2);
      expect(rejected.stderr).toContain("INVALID_SPEC_ARGUMENT");
    });
  });

  test("root extraction, help and parser precedence use the registry", () => {
    const explicit = resolveInvocation(
      ["--root", "first", "spec", "--root=second", "index", "--json"],
      "test",
    );
    if (explicit.kind !== "command") throw new Error("Expected spec index invocation.");
    expect(explicit.route).toBe("spec index");
    expect(explicit.root).toBe("second");
    expect(explicit.parsed.booleans.json).toBe(true);
    const alias = resolveInvocation(["-v", "--format=json", "--unknown"], "test");
    if (alias.kind !== "command") throw new Error("Expected version alias.");
    expect(alias.route).toBe("version");
    expect(alias.parsed.strings.format).toBe("table");
    expect(resolveInvocation(["version", "--help", "--unknown"], "test").kind).toBe("diagnostics");
    expect(resolveInvocation(["hook", "pre-tool-use", "--unknown", "--help"], "test").kind).toBe(
      "help",
    );
    expect(resolveInvocation(["hook", "pre-tool-use", "--policy"], "test")).toEqual({
      kind: "error",
      text: 'error: unknown flag "--policy"\n',
    });
    expect(resolveInvocation(["hook", "pre-tool-use", "--"], "test").kind).toBe("error");
    // Root and subcommand suggestions use the same registry candidates.
    const flag = resolveInvocation(["worktree", "create", "--print-pat"], "test");
    if (flag.kind !== "diagnostics") throw new Error("Expected flag suggestion.");
    expect(flag.diagnostics[0]?.didYouMean).toBe("--print-path");
    for (const [args, suggestion, code] of [
      [["schem"], "schema", "UNKNOWN_COMMAND"],
      [["spec", "indx"], "index", "UNKNOWN_COMMAND"],
      [["worktree", "creat"], "create", "UNKNOWN_SUBCOMMAND"],
    ] as const) {
      const result = resolveInvocation(args, "test");
      if (result.kind !== "diagnostics") throw new Error("Expected command suggestion.");
      expect(result.diagnostics[0]?.didYouMean).toBe(suggestion);
      expect(result.diagnostics[0]?.code).toBe(code);
    }
  });

  test("all supported CLI help is rendered from registry metadata", () => {
    withSandbox({ setup: "empty" }, (sandbox) => {
      const root = sandbox.invoke({ argv: ["--help"] });
      expect(root.code).toBe(0);
      expect(root.stderr).toBe("");
      for (const command of COMMANDS)
        expect(root.stdout).toContain(command.name.padEnd(14) + command.summary);
      for (const { path, parent, spec } of entries) {
        const raw = sandbox.invoke({ argv: [...path.split(" "), "--help"] });
        expect(raw.code).toBe(0);
        expect(raw.stderr).toBe("");
        expect(raw.stdout).toBe(renderCommandHelp(spec, parent));
        const allowed = new Set([
          ...GLOBAL_FLAGS.map((flag) => flag.name),
          ...flatten([spec]).flatMap((entry) => entry.spec.flags.map((flag) => flag.name)),
        ]);
        for (const match of raw.stdout.matchAll(/--([a-z][a-z-]*)/g))
          expect(allowed.has(match[1] ?? "")).toBe(true);
        if (spec.help === "flags")
          for (const flag of spec.flags)
            expect(raw.stdout).toContain(`  --${flag.name}  ${flag.description}\n`);
        if (spec.help === "usage" && !spec.subcommands)
          expect(raw.stdout).toBe(`Usage: ${commandUsage(spec, parent)}\n`);
      }
    });
  });
});

describe("vasco schema CLI", () => {
  test("default JSON is deterministic, complete, read-only and independent of workspace discovery", () => {
    const invalidWorkspace = "not a workspace contract\n";
    withSandbox({ setup: "empty", files: { "vasco.config.ts": invalidWorkspace } }, (sandbox) => {
      const raw = sandbox.invoke({ argv: ["schema"] });
      const schema = parseJson(raw) as CliSchema;
      expect(Object.keys(schema)).toEqual(["features", "global_flags", "exit_codes", "commands"]);
      expect(Object.hasOwn(schema, "api_version")).toBe(false);
      expect(schema.features).toContain("cli-schema");
      const version = record(parseJson(sandbox.invoke({ argv: ["version", "--format=json"] })));
      expect<unknown>(schema.features).toEqual(version.features);
      expect(schema.global_flags.map((flag) => flag.name)).toEqual(["root", "help", "version"]);
      expect(schema.global_flags.find((flag) => flag.name === "help")?.aliases).toEqual(["-h"]);
      expect(schema.global_flags.find((flag) => flag.name === "version")?.aliases).toEqual(["-v"]);
      expect(schema).toEqual(describeCli(schema.features));
      expect(schema.exit_codes).toEqual(EXIT_CODES);
      expect(schema.commands.map((command) => command.name)).toEqual(
        EXPECTED.filter(([path]) => !path.includes(" ")).map(([path]) => path),
      );
      for (const argv of [
        ["schema", "--format=json"],
        ["--root", "$ROOT", "schema", "--format", "json"],
        ["schema", "--root=$TMP/missing"],
      ]) {
        const again = sandbox.invoke({ argv });
        expect(again).toEqual(raw);
      }

      // Each targeted schema is exactly the corresponding node in the tree,
      // not a separate DTO that could omit flags/help or select the wrong leaf.
      for (const command of schema.commands) {
        const targeted = parseJson(sandbox.invoke({ argv: ["schema", command.name] }));
        expect(targeted).toEqual(command);
        for (const sub of command.subcommands ?? []) {
          const subTarget = parseJson(
            sandbox.invoke({
              argv: ["--root", "$ROOT", "schema", command.name, sub.name, "--format=json"],
            }),
          );
          expect(subTarget).toEqual(sub);
        }
      }
      expect(readdirSync(sandbox.root)).toEqual(["vasco.config.ts"]);
      expect(readFileSync(join(sandbox.root, "vasco.config.ts"), "utf8")).toBe(invalidWorkspace);
    });
  });

  test("targeted JSON exposes useful required flags, defaults, variadics, and legacy help", () => {
    const create = target("worktree", "create");
    expect(create.args).toEqual([
      { name: "name", required: true, description: "Task worktree name" },
    ]);
    expect(create.flags.find((flag) => flag.name === "project")?.required).toBe(true);
    expect(create.flags.find((flag) => flag.name === "format")?.default).toBe("table");
    const gc = target("worktree", "gc");
    expect(gc.mutates).toBe(true);
    expect(gc.confirmation).toBe("dry_run");
    expect(gc.flags.find((flag) => flag.name === "min-age")?.default).toBe("168h");
    expect(gc.flags.find((flag) => flag.name === "prune-ignored-path")?.type).toBe("string-list");
    expect(gc.flags.find((flag) => flag.name === "legacy-root")?.type).toBe("string-list");
    const delta = target("spec", "delta-init");
    expect(delta.args[1]?.variadic).toBe(true);
    const approve = target("spec", "approve");
    expect(approve.flags.find((flag) => flag.name === "digest")?.required).toBe(true);
    expect(approve.usage).toContain("--digest=<sha256:...>");
  });

  test("human root, command, and subcommand schemas describe their metadata", () => {
    withSandbox({ setup: "empty" }, (sandbox) => {
      const human = (...args: string[]): string => {
        const result = sandbox.invoke({ argv: ["schema", ...args, "--format=human"] });
        expect(result.code).toBe(0);
        expect(result.stderr).toBe("");
        return result.stdout;
      };
      const all = human();
      expect(all).toContain("Vasco CLI schema");
      expect(all).not.toContain("API ");
      expect(all).toContain("cli-schema");
      expect(all).toContain("Global flags:");
      expect(all).toContain("Exit codes:");
      for (const { path, spec } of entries)
        expect(all).toContain(
          `  ${path}  ${spec.summary} (mutates: ${spec.mutates}; confirmation: ${spec.confirmation})`,
        );
      const group = human("worktree");
      expect(group).toContain("Usage: vasco worktree <create|list|remove|gc> [flags]");
      expect(group).toContain("Subcommands:");
      expect(group).toContain("confirmation: yes_required");
      expect(group).toContain("confirmation: dry_run");
      const create = human("worktree", "create");
      expect(create).toContain("Usage: vasco worktree create <name> --project=<project>");
      expect(create).toContain("name  Task worktree name (required)");
      expect(create).toContain(
        "--project  registered project owning the worktree (required) (string; required)",
      );
      expect(create).toContain('default: "table"');
      expect(create).not.toContain("--help is ignored");
      expect(human("spec", "delta-init")).toContain("Requirement ID (required; repeatable)");
      expect(human("schema")).toContain('default: "json"');
      expect(human("worktree", "create")).toBe(create);
    });
  });

  test("unknown targets exit 2 with registry-based UNKNOWN_COMMAND diagnostics and suggestions", () => {
    withSandbox({ setup: "empty" }, (sandbox) => {
      for (const [args, suggestion, expected] of [
        [
          ["versoin"],
          "version",
          "version | doctor | context | validate | setup | guard | project | worktree | spec | hook | schema | doc | check | fix | ratchet",
        ],
        [
          ["schmea"],
          "schema",
          "version | doctor | context | validate | setup | guard | project | worktree | spec | hook | schema | doc | check | fix | ratchet",
        ],
        [
          ["spec", "indx"],
          "index",
          "init | new | delta-init | index | context | query | status | approve | amend | close | drop | diff | history | check | check-diff | eval-bundle | audit | check-anchors",
        ],
        [["worktree", "creat", "--format=human"], "create", "create | list | remove | gc"],
        [["hook", "pre-tool-us"], "pre-tool-use", "pre-tool-use"],
      ] as const) {
        const result = sandbox.invoke({ argv: ["schema", ...args] });
        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("[UNKNOWN_COMMAND] <argv>#positionals[");
        expect(result.stderr).toContain("  expected: " + expected + "\n");
        expect(result.stderr).toContain("  suggest:  " + suggestion + "\n");
        expect(result.stderr).toContain("Did you mean `vasco schema ");
      }
      for (const args of [
        ["zzzzzzzzzz"],
        ["__proto__"],
        ["spec", "constructor"],
        ["version", "extra"],
      ]) {
        const result = sandbox.invoke({ argv: ["schema", ...args] });
        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("[UNKNOWN_COMMAND]");
        expect(result.stderr).not.toContain("  suggest:");
      }
      const leaf = sandbox.invoke({ argv: ["schema", "version", "extra"] });
      expect(leaf.stderr).toContain("expected: no subcommands");
    });
  });

  test("schema usage errors preserve CLI parsing conventions", () => {
    withSandbox({ setup: "empty" }, (sandbox) => {
      for (const [argv, code] of [
        [["schema", "--format=xml"], "INVALID_FLAG_VALUE"],
        [["schema", "--format="], "INVALID_FLAG_VALUE"],
        [["schema", "spec", "index", "extra"], "INVALID_POSITIONAL_ARGS"],
        [["schema", "--format"], "MISSING_FLAG_VALUE"],
        [["schema", "--formt=json"], "UNKNOWN_FLAG"],
        [["schema", "--help", "--unknown"], "UNKNOWN_FLAG"],
      ] as const) {
        const result = sandbox.invoke({ argv });
        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(`[${code}] <argv>`);
      }
      const typo = sandbox.invoke({ argv: ["schema", "--formt=json"] });
      expect(typo.stderr).toContain("suggest:  --format");
      for (const help of ["-h", "--help"]) {
        const result = sandbox.invoke({ argv: ["schema", help] });
        expect(result.code).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("Usage: vasco schema [<cmd>] [<sub>] [--format=json|human]\n");
      }
    });
  });

  test("ratchet command group and check flags are registered in dispatch, help and schema", () => {
    const snapshot = resolveLeaf("ratchet snapshot", "--snapshot=staged", "--format=json");
    expect(snapshot.parsed.strings.snapshot).toBe("staged");
    expect(snapshot.parsed.strings.format).toBe("json");

    const check = resolveLeaf("ratchet check", "--base=main", "--snapshot=commit");
    expect(check.parsed.strings.base).toBe("main");
    expect(check.parsed.strings.snapshot).toBe("commit");

    const tighten = resolveLeaf(
      "ratchet tighten",
      "--snapshot=staged",
      "--ratchet=a",
      "--ratchet=b",
      "--dry-run",
    );
    expect(tighten.command.mutates).toBe(true);
    expect(tighten.command.confirmation).toBe("dry_run");
    expect(tighten.parsed.lists.ratchet).toEqual(["a", "b"]);
    expect(tighten.parsed.booleans["dry-run"]).toBe(true);

    const approve = resolveLeaf(
      "ratchet approve",
      "my-ratchet",
      "--digest=sha256:" + "a".repeat(64),
      "--reason=approved",
      "--by=Human",
      "--base=main",
      "--snapshot=staged",
    );
    expect(approve.command.mutates).toBe(true);
    expect(approve.parsed.positionals).toEqual(["my-ratchet"]);
    expect(approve.parsed.strings.digest).toBe("sha256:" + "a".repeat(64));

    const unified = resolveLeaf("check", "--only=ratchet", "--ratchet-snapshot=staged");
    expect(unified.parsed.strings.only).toBe("ratchet");
    expect(unified.parsed.strings["ratchet-snapshot"]).toBe("staged");

    const badSnapshot = resolveInvocation(["check", "--ratchet-snapshot=working"], "test");
    expect(badSnapshot.kind).toBe("diagnostics");

    const ratchetHelp = renderCommandHelp(declared("ratchet"));
    for (const sub of ["snapshot", "check", "tighten", "approve"]) {
      expect(ratchetHelp).toContain(sub);
    }

    withSandbox({ setup: "empty" }, (sandbox) => {
      const versionJson = record(parseJson(sandbox.invoke({ argv: ["version", "--format=json"] })));
      expect(versionJson.features).toContain("ratchet");

      const rootSchema = record(parseJson(sandbox.invoke({ argv: ["schema"] })));
      expect(rootSchema.features).toContain("ratchet");

      const ratchetSchema = record(parseJson(sandbox.invoke({ argv: ["schema", "ratchet"] })));
      expect(ratchetSchema.name).toBe("ratchet");
      const tightenSchema = record(
        parseJson(sandbox.invoke({ argv: ["schema", "ratchet", "tighten"] })),
      );
      expect(tightenSchema.confirmation).toBe("dry_run");
      expect(tightenSchema.mutates).toBe(true);

      const checkSchema = record(parseJson(sandbox.invoke({ argv: ["schema", "check"] })));
      const flags = checkSchema.flags as readonly { name: string; choices?: readonly string[] }[];
      const rsFlag = flags.find((f) => f.name === "ratchet-snapshot");
      expect(rsFlag?.choices).toEqual(["commit", "staged"]);
    });
  });
});
