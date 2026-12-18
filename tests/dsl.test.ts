import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPlainJson,
  createDiagnostic,
  BUILTIN_SPEC_KINDS,
  RATCHET_BUILTIN_METRICS,
  RATCHET_DIRECTIONS,
  RATCHET_MANIFEST_PATH,
  RATCHET_TRANSITION_ACTIONS,
  canonicalRatchetJson,
  defineRatchets,
  defineSpecChange,
  defineSpecConfig,
  ratchetDefinitionDigest,
  ratchetTransitionDigest,
  validateExternalRatchetResult,
  validateRatchetBaseline,
  validateRatchetConfig,
  validateSpecConfig,
  validateSpecChange,
  deepFreeze,
  defineEnum,
  didYouMean,
  emitArtifacts,
  formatDiagnosticsJson,
  formatDiagnosticsText,
  lintContractJsdoc,
  parseInertTsContract,
  resolveInRepoNoBounce,
  validateClosedObject,
  validateLocalOverlay,
  validateProject,
  validateWorkspaceConfig,
  verifyRegistryParity,
  type JsonValue,
} from "../src/dsl/index.ts";

describe("vasco/dsl diagnostics & redaction", () => {
  test("redacts sensitive fields, URL userinfo, bearer tokens, and control chars in text & JSON", () => {
    const d1 = createDiagnostic({
      code: "INVALID_CRED",
      file: "config.ts",
      field: "auth.api_token",
      message: "Bad token https://admin:supersecret@example.com/api Bearer tok_1234567890",
      got: "ghp_superSecretTokenValue1234567890",
      didYouMean: "secret_should_not_appear",
      fix: "Remove embedded credentials.",
    });
    expect(d1.got).toBe("<redacted>");
    expect(d1.didYouMean).toBe(undefined);
    expect(d1.message).not.toContain("supersecret");
    expect(d1.message).not.toContain("tok_1234567890");
    const rendered = formatDiagnosticsText([d1]) + formatDiagnosticsJson([d1]);
    expect(rendered).not.toContain("supersecret");
    expect(rendered).not.toContain("ghp_superSecretTokenValue1234567890");
    expect(rendered).not.toContain("tok_1234567890");

    const d2 = createDiagnostic({
      code: "CTRL",
      file: "a.ts",
      message: "bad\x1b[31mred\nline",
      fix: "clean",
    });
    expect(d2.message).toContain("\\x1b");
    expect(d2.message).toContain("\\n");
  });

  test("didYouMean suggests unambiguous close matches and skips ties", () => {
    expect(didYouMean("default_branch", ["kind", "repo", "defaultBranch"])).toBe("defaultBranch");
    expect(didYouMean("ssh_alias", ["sshAlias", "user"])).toBe("sshAlias");
    expect(didYouMean("zzzzzzzzzz", ["kind", "repo"])).toBe(undefined);
  });
});

describe("vasco/dsl closed-schema, plain-JSON, deepFreeze & JSDoc", () => {
  test("rejects undeclared spread keys, __proto__, toJSON, and sparse arrays", () => {
    const extra = { kind: "subdir", extra_field: true } as unknown as Record<string, JsonValue>;
    const errs = validateClosedObject(extra, ["kind"], "project-defs/a/project.ts");
    expect(errs.length).toBe(1);
    expect(errs[0]?.code).toBe("UNKNOWN_KEY");

    const withProto = Object.defineProperty({}, "__proto__", {
      value: "evil",
      enumerable: true,
      configurable: true,
    });
    const protoErrs = assertPlainJson(withProto, "x.ts");
    expect(protoErrs.some((e) => e.code === "FORBIDDEN_PROTO_KEY")).toBe(true);

    const withToJson = { toJSON: "nope" };
    expect(assertPlainJson(withToJson, "x.ts").some((e) => e.code === "FORBIDDEN_TOJSON")).toBe(
      true,
    );

    const sparse: (string | undefined)[] = ["a"];
    sparse.length = 3;
    expect(assertPlainJson(sparse, "x.ts").some((e) => e.code === "SPARSE_ARRAY")).toBe(true);
  });

  test("deepFreeze blocks nested in-place mutation", () => {
    const nested = deepFreeze({ a: { b: [1, 2] } });
    expect(() => {
      (nested.a as { b: number[] }).b.push(3);
    }).toThrow();
  });

  test("defineEnum shares single-source allowlist and expected string", () => {
    const STATUS = defineEnum(["active", "planned", "none"] as const);
    expect(STATUS.is("active")).toBe(true);
    expect(STATUS.is("bogus")).toBe(false);
    expect(STATUS.expected).toContain('"active"');
  });

  test("jsdoc-lint passes on src/dsl/contracts.ts and catches missing docs/examples", () => {
    const src = readFileSync(
      join(import.meta.url.replace("file://", ""), "../../src/dsl/contracts.ts"),
      "utf8",
    );
    expect(lintContractJsdoc(src, "src/dsl/contracts.ts")).toEqual([]);

    const bad = `export interface Foo {\n  readonly bar: string;\n}\nexport function defineFoo(x: Foo): Foo { return x; }\n`;
    const errs = lintContractJsdoc(bad, "bad.ts");
    expect(errs.some((e) => e.code === "MISSING_INTERFACE_JSDOC")).toBe(true);
    expect(errs.some((e) => e.code === "MISSING_FIELD_JSDOC")).toBe(true);
    expect(errs.some((e) => e.code === "MISSING_FACTORY_JSDOC")).toBe(true);
  });
});

describe("vasco/dsl inert TS parser (zero execution)", () => {
  const allowed = [{ modulePath: "./.vasco/dsl/contracts.ts", helperName: "defineWorkspace" }];

  test("parses valid declarative TS contract and freezes result", () => {
    const src = `
import type { WorkspaceConfig } from "./.vasco/dsl/contracts.ts";
import { defineWorkspace } from "./.vasco/dsl/contracts.ts";

export default defineWorkspace({
  version: 1,
  name: "sample-ws",
  runtimes: ["codex"],
  projects: {
    vasco: {
      source: "clone",
      repo: "git@github.com:dravengarden/vasco.git",
      defaultBranch: "main",
      description: "Vasco workspace CLI.",
    },
  },
});
`;
    const res = parseInertTsContract(src, {
      file: "vasco.config.ts",
      allowedHelpers: allowed,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(validateWorkspaceConfig(res.value, "vasco.config.ts")).toEqual([]);
      expect(Object.isFrozen(res.value)).toBe(true);
    }
  });

  test("rejects untrusted helper module path even with matching helper name", () => {
    const src = `
import { defineWorkspace } from "./evil-helper.ts";
export default defineWorkspace({ version: 1, name: "x", runtimes: ["codex"], projects: {} });
`;
    const res = parseInertTsContract(src, {
      file: "vasco.config.ts",
      allowedHelpers: allowed,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.diagnostics[0]?.code).toBe("UNTRUSTED_HELPER_IMPORT");
    }
  });

  test("missing spec helper import offers one complete canonical repair", () => {
    for (const [helperName, relative] of [
      ["defineSpecConfig", "../"],
      ["defineSpecChange", "../../../"],
    ] as const) {
      const allowedHelpers = [
        { helperName, modulePath: "vasco/dsl" },
        ...[".vasco/dsl", "src/dsl"].flatMap((dir) =>
          ["spec-contracts.ts", "index.ts"].map((file) => ({
            helperName,
            modulePath: relative + dir + "/" + file,
          })),
        ),
      ];
      const source = `export default ${helperName}({ version: 1 });`;
      const options = { file: "spec.ts", allowedHelpers };
      const result = parseInertTsContract(source, options);
      if (result.ok) throw new Error("Expected missing-helper diagnostic.");
      const diagnostic = result.diagnostics[0];
      const canonical = `import { ${helperName} } from "vasco/dsl";`;
      expect(diagnostic?.code).toBe("MISSING_HELPER_IMPORT");
      expect(diagnostic?.fix).toBe("Add: " + canonical);
      expect(diagnostic?.expected).toBe(canonical + " (or another allowed repo-local DSL import)");
      expect(diagnostic?.fix).not.toContain("...");
      expect(diagnostic?.expected).not.toContain("...");
      // The suggested repair is valid; the full allowlist still works.
      expect(
        parseInertTsContract(diagnostic!.fix.slice("Add: ".length) + "\n" + source, options).ok,
      ).toBe(true);
      for (const helper of allowedHelpers)
        expect(
          parseInertTsContract(
            canonical.replace("vasco/dsl", helper.modulePath) + "\n" + source,
            options,
          ).ok,
        ).toBe(true);
    }
    const single = parseInertTsContract(
      "export default defineWorkspace({ version: 1, name: 'x', runtimes: ['codex'], projects: {} });",
      {
        file: "vasco.config.ts",
        allowedHelpers: allowed,
      },
    );
    if (single.ok) throw new Error("Expected missing single-helper diagnostic.");
    expect(single.diagnostics[0]?.fix).toBe(
      'Add: import { defineWorkspace } from "./.vasco/dsl/contracts.ts";',
    );
  });

  test("rejects @ts-nocheck, @ts-ignore, @ts-expect-error, spreads, duplicate keys, and runtime expressions", () => {
    const cases = [
      `// @ts-nocheck\nimport { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "x", runtimes: [], projects: {} });`,
      `/* @ts-ignore */\nimport { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "x", runtimes: [], projects: {} });`,
      `// @ts-expect-error\nimport { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "x", runtimes: [], projects: {} });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, ...evil });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, version: 1 });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ name: process.env.X });`,
      // Strict escape sequence parity (unknown/octal/malformed hex/unicode escapes)
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "bad\\a", runtimes: [], projects: {} });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "bad\\01", runtimes: [], projects: {} });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "bad\\xZZ", runtimes: [], projects: {} });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: \`bad\\q\`, runtimes: [], projects: {} });`,
      `import { defineWorkspace } from "./.vasco/dsl/contracts.ts";\nexport default defineWorkspace({ version: 1, name: "bad\\u{123", runtimes: [], projects: {} });`,
    ];
    for (const c of cases) {
      const res = parseInertTsContract(c, {
        file: "vasco.config.ts",
        allowedHelpers: allowed,
      });
      expect(res.ok).toBe(false);
    }
  });

  test("validateWorkspaceConfig rejects collision with registered project IDs", () => {
    const errs = validateWorkspaceConfig(
      {
        version: 1,
        name: "vasco",
        runtimes: ["codex"],
        projects: {
          vasco: { source: "inline", description: "Collides with workspace name." },
        },
      },
      "vasco.config.ts",
    );
    expect(errs.some((e) => e.code === "WORKSPACE_NAME_COLLISION")).toBe(true);
  });

  test("validateWorkspaceConfig enforces reserved paths, case-fold collisions, nesting, and descriptions", () => {
    const errs = validateWorkspaceConfig(
      {
        version: 1,
        name: "acme",
        runtimes: ["codex"],
        projects: {
          docs: { source: "inline", description: "Reserved governance name." },
          "app-a": { source: "inline", path: "Apps/Web", description: "Mixed case path." },
          "app-b": { source: "inline", path: "apps/web", description: "Case-fold collision." },
          "app-c": { source: "inline", path: "apps/web/sub", description: "Nested path." },
          empty: { source: "inline", description: "   " },
        },
      },
      "vasco.config.ts",
    );
    const codes = new Set(errs.map((e) => e.code));
    expect(codes.has("RESERVED_PROJECT_PATH")).toBe(true);
    expect(codes.has("PROJECT_PATH_CASE_COLLISION")).toBe(true);
    expect(codes.has("PROJECT_PATH_NESTED")).toBe(true);
    expect(codes.has("INVALID_DESCRIPTION")).toBe(true);

    // Valid inline & clone projects with optional defaultBranch, tags, meta
    const ok = validateWorkspaceConfig(
      {
        version: 1,
        name: "acme",
        runtimes: ["codex", "claude"],
        projects: {
          app: {
            source: "clone",
            repo: "git@github.com:org/app.git",
            description: "Main application.",
            tags: ["domain:web"],
            meta: { tier: 1, public: true },
          },
          infra: {
            source: "inline",
            description: "Workspace-owned infra.",
          },
        },
      },
      "vasco.config.ts",
    );
    expect(ok).toEqual([]);
  });

  test("validateLocalOverlay enforces closed schema, selectors, inline path ban, and access enum", () => {
    const projects = {
      app: { source: "clone" as const, repo: "git@github.com:org/app.git", description: "App." },
      infra: { source: "inline" as const, description: "Infra." },
    };
    expect(
      validateLocalOverlay(
        {
          version: 1,
          managedBy: "nix",
          include: ["app", "tag:domain:web"],
          exclude: ["tag:role:secondary"],
          projects: {
            app: { selected: true, path: "/mnt/pool/app", access: "read-only" },
          },
        },
        ".vasco/local.json",
        projects,
      ),
    ).toEqual([]);

    const bad = validateLocalOverlay(
      {
        version: 1,
        include: ["unknown-proj"],
        projects: {
          infra: { path: "/mnt/pool/infra", access: "admin" },
          ghost: { selected: false },
        },
      },
      ".vasco/local.json",
      projects,
    );
    const codes = new Set(bad.map((d) => d.code));
    expect(codes.has("UNKNOWN_PROJECT")).toBe(true);
    expect(codes.has("INLINE_PATH_OVERRIDE_FORBIDDEN")).toBe(true);
    expect(codes.has("INVALID_ENUM")).toBe(true);

    // Validate project helper directly for inline vs clone
    expect(
      validateProject(
        { source: "inline", description: "Bad inline.", repo: "https://example.invalid/a.git" },
        "vasco.config.ts",
      ).some((d) => d.code === "UNKNOWN_KEY"),
    ).toBe(true);
  });
});

describe("vasco/dsl fs-guard, registry parity & allowlisted emitter", () => {
  test("rejects bounce-back symlink chains and external symlinks", () => {
    const root = mkdtempSync(join(tmpdir(), "vasco-fsguard-"));
    const outside = mkdtempSync(join(tmpdir(), "vasco-outside-"));
    try {
      mkdirSync(join(root, "docs"));
      writeFileSync(join(root, "docs", "real.md"), "ok\n", "utf8");
      symlinkSync(join(root, "docs", "real.md"), join(outside, "bounce.md"));
      symlinkSync(join(outside, "bounce.md"), join(root, "docs", "sneaky.md"));

      const okRes = resolveInRepoNoBounce(root, join(root, "docs", "real.md"));
      expect(okRes.ok).toBe(true);

      const badRes = resolveInRepoNoBounce(root, join(root, "docs", "sneaky.md"));
      expect(badRes.ok).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("emitArtifacts enforces allowlist, pure read-only --check, and atomic write", () => {
    const root = mkdtempSync(join(tmpdir(), "vasco-emit-"));
    try {
      // Disallowed destination
      const denied = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: ".git/HEAD", content: "bad\n" }],
        check: false,
        repairCommand: "vasco project sync-index",
      });
      expect(denied.ok).toBe(false);

      // Pure read-only check detects missing artifact without writing
      const checkMissing = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: "project-defs/index.ts", content: "export const X = 1;\n" }],
        check: true,
        repairCommand: "vasco project sync-index",
      });
      expect(checkMissing.ok).toBe(false);
      expect(checkMissing.drifted).toEqual(["project-defs/index.ts"]);

      // Atomic write
      const writeRes = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: "project-defs/index.ts", content: "export const X = 1;\n" }],
        check: false,
        repairCommand: "vasco project sync-index",
      });
      expect(writeRes.ok).toBe(true);
      expect(writeRes.written).toEqual(["project-defs/index.ts"]);

      // Check passes after write
      const checkOk = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: "project-defs/index.ts", content: "export const X = 1;\n" }],
        check: true,
        repairCommand: "vasco project sync-index",
      });
      expect(checkOk.ok).toBe(true);
      expect(checkOk.unchanged).toEqual(["project-defs/index.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("verifyRegistryParity catches missing, orphan, and non-identical entries", () => {
    const a = { id: "a" };
    const b = { id: "b" };
    const errs = verifyRegistryParity(
      ["a", "b"],
      { a: { id: "a" }, c: { id: "c" } },
      "index.ts",
      (k) => `items/${k}.ts`,
      new Map([
        ["a", a],
        ["b", b],
      ]),
    );
    expect(errs.some((e) => e.code === "MISSING_REGISTRATION")).toBe(true);
    expect(errs.some((e) => e.code === "ORPHAN_REGISTRATION")).toBe(true);
    expect(errs.some((e) => e.code === "IDENTITY_MISMATCH")).toBe(true);
  });
});

describe("static SDD contracts (separate from WorkspaceConfig)", () => {
  const file = "specs/vasco-spec.ts";
  const changeFile = "specs/changes/chg-ab12cd-example/spec.ts";
  const meta = {
    version: 1,
    id: "chg-ab12cd",
    title: "Example",
    kind: "feature",
    areas: ["ui"],
    targets: ["specs/ui/settings.md"],
    created: "2026-12-09T03:00:00Z",
  } as const;
  const config = {
    version: 1,
    visibility: "private",
    areas: {
      ui: { paths: ["src/ui/**"], specs: ["specs/ui/", "docs/requirements.md"], requireSpec: true },
    },
    kinds: { experiment: { template: "docs/experiment.md", requireApproval: false } },
    bloatLimits: { maxLines: 300, maxReqs: 25 },
  } as const;

  test("built-ins, custom kinds, frozen factories, and documented contracts", () => {
    expect(BUILTIN_SPEC_KINDS.values).toEqual(["feature", "bug", "architecture", "ops", "other"]);
    expect(BUILTIN_SPEC_KINDS.is("ui")).toBe(false);
    expect(validateSpecConfig(config, file)).toEqual([]);
    const defined = defineSpecConfig(config);
    expect(Object.isFrozen(defined.areas?.ui?.specs)).toBe(true);
    const draft = defineSpecChange(meta);
    expect(Object.isFrozen(draft.targets)).toBe(true);
    expect(validateSpecChange(meta, changeFile, meta.id)).toEqual([]);
    expect(
      validateSpecChange({ ...meta, kind: "experiment" }, changeFile, meta.id, defined),
    ).toEqual([]);
    expect(
      validateSpecChange({ ...meta, kind: "ui" }, changeFile).some(
        (d) => d.code === "INVALID_ENUM",
      ),
    ).toBe(true);
    expect(
      lintContractJsdoc(
        readFileSync(
          join(import.meta.url.replace("file://", ""), "../../src/dsl/spec-contracts.ts"),
          "utf8",
        ),
        file,
      ),
    ).toEqual([]);
  });

  test("nested objects are closed and path, ID, timestamp, receipt and array invariants hold", () => {
    const bad = validateSpecConfig(
      {
        version: 2,
        visibility: "internal",
        areas: {
          bad: { paths: ["../secret"], specs: ["specs/changes/"], requireSpec: "yes", extra: true },
        },
        kinds: { bad: { template: "/tmp/template.md", requireApproval: 1, state: "active" } },
        bloatLimits: { maxLines: 0, maxReqs: 1.5, extra: 1 },
        rootExtra: true,
      },
      file,
    );
    for (const field of [
      "version",
      "visibility",
      "areas.bad.paths[0]",
      "areas.bad.specs[0]",
      "areas.bad.requireSpec",
      "areas.bad.extra",
      "kinds.bad.template",
      "kinds.bad.requireApproval",
      "kinds.bad.state",
      "bloatLimits.maxLines",
      "bloatLimits.maxReqs",
      "bloatLimits.extra",
      "rootExtra",
    ]) {
      expect(bad.some((d) => d.field === field)).toBe(true);
    }
    const errors = validateSpecChange(
      {
        ...meta,
        id: "chg-io12lu",
        title: " ",
        created: "2026-02-30T03:00:00Z",
        areas: ["ui", "ui"],
        targets: ["../outside.md", "specs/a.md", "specs/a.md"],
        refs: ["columbus:chg-invalid!", "invalid"],
        status: "Approved",
        approved: { digest: "sha256:1234", blob: "x", at: "yesterday", by: "", extra: 1 },
        amendments: [{ reason: "", at: "", priorDigest: "foo", status: "Approved" }],
      },
      changeFile,
      meta.id,
    );
    for (const field of [
      "id",
      "title",
      "created",
      "areas[1]",
      "targets[0]",
      "targets[2]",
      "refs[0]",
      "refs[1]",
      "status",
      "approved.digest",
      "approved.blob",
      "approved.at",
      "approved.by",
      "approved.extra",
      "amendments[0].reason",
      "amendments[0].at",
      "amendments[0].priorDigest",
      "amendments[0].status",
    ]) {
      expect(errors.some((d) => d.field === field)).toBe(true);
    }
    expect(
      validateSpecChange(meta, changeFile, "chg-123456").some((d) => d.code === "SPEC_ID_MISMATCH"),
    ).toBe(true);
    expect(
      validateSpecChange(
        {
          ...meta,
          approved: {
            digest: "sha256:" + "a".repeat(64),
            blob: "b".repeat(64),
            at: meta.created,
            by: "Reviewer",
          },
        },
        changeFile,
      ),
    ).toEqual([]);
    expect(
      validateWorkspaceConfig(
        { version: 1, name: "columbus", runtimes: ["codex"], spec: { version: 1 } },
        "vasco.config.ts",
      ).some((d) => d.code === "UNKNOWN_KEY"),
    ).toBe(true);
  });

  test("new shapes use exactly the same inert helper allowlist and pure literal rules", () => {
    for (const [helperName, modulePath, value] of [
      ["defineSpecConfig", "../.vasco/dsl/spec-contracts.ts", config],
      ["defineSpecChange", "../../../.vasco/dsl/spec-contracts.ts", meta],
    ] as const) {
      const prefix = `import { ${helperName} } from "${modulePath}";\nexport default ${helperName}(`;
      const allowedHelpers = [{ helperName, modulePath }];
      const source = prefix + JSON.stringify(value) + ");";
      const parsed = parseInertTsContract(source, { file, allowedHelpers });
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(Object.isFrozen(parsed.value)).toBe(true);
      for (const invalid of [
        source.replace(modulePath, "./untrusted.ts"),
        source + "\nconsole.log(1);",
        "// @ts-nocheck\n" + source,
        prefix + "{ ...value });",
        prefix + "{ version: 1, version: 1 });",
        prefix + "{ version: Date.now() });",
      ])
        expect(parseInertTsContract(invalid, { file, allowedHelpers }).ok).toBe(false);
    }
  });
});

test("docRules is optional, inert, closed and uses unique clean area globs", () => {
  expect(defineSpecConfig({ version: 1 })).toEqual({ version: 1 });
  const valid = {
    version: 1 as const,
    docRules: { allowHostPaths: ["docs/ops/**", "notes/[ab]?.md", "root.md"] },
  };
  expect(defineSpecConfig(valid)).toEqual(valid);
  for (const docRules of [
    null,
    [],
    true,
    { extra: [] },
    { allowHostPaths: "docs/**" },
    { allowHostPaths: [""] },
    { allowHostPaths: ["/docs/**"] },
    { allowHostPaths: ["../docs/**"] },
    { allowHostPaths: ["docs/../x"] },
    { allowHostPaths: ["docs/**", "docs/**"] },
    { allowHostPaths: [1] },
  ])
    expect(validateSpecConfig({ version: 1, docRules }, "config.ts").length).toBeGreaterThan(0);
  for (const docRules of [{}, { allowHostPaths: [] }])
    expect(validateSpecConfig({ version: 1, docRules }, "config.ts")).toEqual([]);
});

test("ratchet contracts enforce closed inert shapes, parity and canonical digests", () => {
  expect(RATCHET_DIRECTIONS.values).toEqual(["lower", "higher"]);
  expect(RATCHET_BUILTIN_METRICS.values).toEqual([
    "spec.unverified_requirements",
    "spec.bloat_findings",
    "spec.max_lines",
    "doc.broken_links",
    "file.lines",
  ]);
  expect(RATCHET_TRANSITION_ACTIONS.values).toEqual(["relax", "redefine", "remove"]);

  const rawConfig = {
    version: 1,
    baseline: "ratchets.baseline.json",
    ratchets: {
      "unverified-reqs": {
        direction: "lower",
        description: "Keep unverified requirements shrinking",
        source: { kind: "builtin", metric: "spec.unverified_requirements" },
      },
      "src-lines": {
        direction: "lower",
        source: { kind: "builtin", metric: "file.lines", paths: ["src/**/*.ts", "scripts/*.sh"] },
      },
      "coverage-pct": {
        direction: "higher",
        source: { kind: "external", resultFile: ".ratchets/results.json", metric: "coverage" },
      },
    },
  } as const;
  const config = defineRatchets(rawConfig);
  expect(Object.isFrozen(config.ratchets)).toBe(true);
  expect(Object.isFrozen(config.ratchets["src-lines"]?.source)).toBe(true);
  expect(validateRatchetConfig(rawConfig, RATCHET_MANIFEST_PATH)).toEqual([]);

  // JSDoc taste invariant on ratchet-contracts.ts
  expect(
    lintContractJsdoc(
      readFileSync(
        join(import.meta.url.replace("file://", ""), "../../src/dsl/ratchet-contracts.ts"),
        "utf8",
      ),
      "src/dsl/ratchet-contracts.ts",
    ),
  ).toEqual([]);

  // Inert parser accepts pure literal manifest and rejects expressions/untrusted imports.
  const validTs = `import { defineRatchets } from "vasco/dsl";\nexport default defineRatchets(${JSON.stringify(config)});\n`;
  const parsed = parseInertTsContract(validTs, {
    file: RATCHET_MANIFEST_PATH,
    allowedHelpers: [{ modulePath: "vasco/dsl", helperName: "defineRatchets" }],
  });
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(Object.isFrozen(parsed.value)).toBe(true);
  expect(
    parseInertTsContract(
      `import { defineRatchets } from "./evil.ts";\nexport default defineRatchets(${JSON.stringify(config)});\n`,
      {
        file: RATCHET_MANIFEST_PATH,
        allowedHelpers: [{ modulePath: "vasco/dsl", helperName: "defineRatchets" }],
      },
    ).ok,
  ).toBe(false);

  // Canonical definitionDigest ignores description and sorts paths.
  const digestA = ratchetDefinitionDigest("src-lines", {
    direction: "lower",
    source: { kind: "builtin", metric: "file.lines", paths: ["b/**", "a/**"] },
  });
  const digestB = ratchetDefinitionDigest("src-lines", {
    direction: "lower",
    source: { kind: "builtin", metric: "file.lines", paths: ["a/**", "b/**"] },
  });
  expect(digestA).toBe(digestB);
  expect(canonicalRatchetJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');

  // Transition digest and baseline validation (parity, -0, NaN, closed objects).
  const transitionDigest = ratchetTransitionDigest({
    ratchet: "unverified-reqs",
    action: "relax",
    oldBound: 5,
    newBound: 7,
    oldDefinitionDigest: digestA,
    newDefinitionDigest: digestA,
  });
  const validBaseline = {
    version: 1,
    baselines: {
      "unverified-reqs": 7,
      "src-lines": 500,
      "coverage-pct": 80,
    },
    transitions: [
      {
        ratchet: "unverified-reqs",
        action: "relax",
        oldBound: 5,
        newBound: 7,
        oldDefinitionDigest: digestA,
        newDefinitionDigest: digestA,
        transitionDigest,
        reason: "Temporary migration allowance",
        at: "2026-12-14T12:00:00Z",
        by: "Reviewer <reviewer@example.invalid>",
      },
    ],
  } as const;
  expect(validateRatchetBaseline(validBaseline, "ratchets.baseline.json", config)).toEqual([]);

  // Missing/orphan parity, -0, invalid remove nullability, and tampered transitionDigest.
  const badBaseline = validateRatchetBaseline(
    {
      version: 1,
      baselines: {
        "unverified-reqs": -0,
        "orphan-ratchet": 10,
      },
      transitions: [
        {
          ratchet: "unverified-reqs",
          action: "remove",
          oldBound: 5,
          newBound: 7,
          oldDefinitionDigest: digestA,
          newDefinitionDigest: digestA,
          transitionDigest: "sha256:" + "0".repeat(64),
          reason: "bad\nline",
          at: "not-a-timestamp",
          by: " ",
          extra: true,
        },
      ],
      extraRoot: 1,
    },
    "ratchets.baseline.json",
    config,
  );
  expect(badBaseline.some((d) => d.code === "RATCHET_BASELINE_MISSING")).toBe(true);
  expect(badBaseline.some((d) => d.code === "RATCHET_BASELINE_ORPHAN")).toBe(true);
  expect(badBaseline.some((d) => d.field === "baselines.unverified-reqs")).toBe(true);
  expect(badBaseline.some((d) => d.field === "transitions[0].newBound")).toBe(true);
  expect(badBaseline.some((d) => d.field === "transitions[0].newDefinitionDigest")).toBe(true);
  expect(badBaseline.some((d) => d.field === "transitions[0].reason")).toBe(true);
  expect(badBaseline.some((d) => d.field === "transitions[0].at")).toBe(true);
  expect(badBaseline.some((d) => d.field === "transitions[0].by")).toBe(true);
  expect(badBaseline.some((d) => d.field === "transitions[0].extra")).toBe(true);
  expect(badBaseline.some((d) => d.field === "extraRoot")).toBe(true);

  const tampered = validateRatchetBaseline(
    {
      ...validBaseline,
      transitions: [
        { ...validBaseline.transitions[0], transitionDigest: "sha256:" + "f".repeat(64) },
      ],
    },
    "ratchets.baseline.json",
    config,
  );
  expect(tampered.some((d) => d.code === "RATCHET_TRANSITION_DIGEST_MISMATCH")).toBe(true);

  // Invalid config cases: bad baseline path, empty ratchets, extra keys, duplicate globs.
  const badConfig = validateRatchetConfig(
    {
      version: 2,
      baseline: "specs/changes/ratchets.txt",
      ratchets: {
        BadId: { direction: "lower", source: { kind: "builtin", metric: "doc.broken_links" } },
        "bad-def": {
          direction: "sideways",
          description: "line1\nline2",
          extra: 1,
          source: {
            kind: "builtin",
            metric: "file.lines",
            paths: ["src/**", "src/**", "../escape"],
          },
        },
        "bad-simple": {
          direction: "lower",
          source: { kind: "builtin", metric: "doc.broken_links", paths: ["docs/**"] },
        },
        "bad-ext": {
          direction: "higher",
          source: { kind: "external", resultFile: ".git/out.json", metric: " " },
        },
      },
      extraTop: true,
    },
    RATCHET_MANIFEST_PATH,
  );
  for (const field of [
    "version",
    "baseline",
    "ratchets.bad-def.direction",
    "ratchets.bad-def.description",
    "ratchets.bad-def.extra",
    "ratchets.bad-def.source.paths[1]",
    "ratchets.bad-def.source.paths[2]",
    "ratchets.bad-simple.source.paths",
    "ratchets.bad-ext.source.resultFile",
    "ratchets.bad-ext.source.metric",
    "extraTop",
  ]) {
    expect(badConfig.some((d) => d.field === field)).toBe(true);
  }

  // External result file validation.
  expect(
    validateExternalRatchetResult(
      { version: 1, tree: "a".repeat(40), metrics: { coverage: 92.5 } },
      "out.json",
    ),
  ).toEqual([]);
  expect(
    validateExternalRatchetResult(
      { version: 1, tree: "not-hex", metrics: { "": Number.NaN }, extra: true },
      "out.json",
    ).length,
  ).toBeGreaterThan(0);
});
