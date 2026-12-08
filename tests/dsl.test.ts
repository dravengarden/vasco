import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPlainJson,
  createDiagnostic,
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
  validateProject,
  validateWorkItemAdapter,
  validateWorkspaceConfig,
  verifyRegistryParity,
  type JsonValue,
} from "../src/dsl/index.ts";

describe("lattice/dsl diagnostics & redaction", () => {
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

describe("lattice/dsl closed-schema, plain-JSON, deepFreeze & JSDoc", () => {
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

describe("lattice/dsl inert TS parser (zero execution)", () => {
  const allowed = [
    { modulePath: "../../schema/lattice-dsl/contracts.ts", helperName: "defineProject" },
  ];

  test("parses valid declarative TS contract and freezes result", () => {
    const src = `
import type { Project } from "../../schema/lattice-dsl/contracts.ts";
import { defineProject } from "../../schema/lattice-dsl/contracts.ts";

export const project = defineProject({
    kind: "external",
    repo: "git@github.com:dravengarden/lattice.git",
    defaultBranch: "main",
});
`;
    const res = parseInertTsContract(src, {
      file: "project-defs/lattice/project.ts",
      allowedHelpers: allowed,
      expectedExportName: "project",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(validateProject(res.value, "project-defs/lattice/project.ts")).toEqual([]);
      expect(Object.isFrozen(res.value)).toBe(true);
    }
  });

  test("rejects untrusted helper module path even with matching helper name", () => {
    const src = `
import { defineProject } from "./evil-helper.ts";
export const project = defineProject({ kind: "subdir" });
`;
    const res = parseInertTsContract(src, {
      file: "project-defs/x/project.ts",
      allowedHelpers: allowed,
      expectedExportName: "project",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.diagnostics[0]?.code).toBe("UNTRUSTED_HELPER_IMPORT");
    }
  });

  test("rejects @ts-nocheck, @ts-ignore, @ts-expect-error, spreads, duplicate keys, and runtime expressions", () => {
    const cases = [
      `// @ts-nocheck\nimport { defineProject } from "../../schema/lattice-dsl/contracts.ts";\nexport const project = defineProject({ kind: "subdir" });`,
      `/* @ts-ignore */\nimport { defineProject } from "../../schema/lattice-dsl/contracts.ts";\nexport const project = defineProject({ kind: "subdir" });`,
      `// @ts-expect-error\nimport { defineProject } from "../../schema/lattice-dsl/contracts.ts";\nexport const project = defineProject({ kind: "subdir" });`,
      `import { defineProject } from "../../schema/lattice-dsl/contracts.ts";\nexport const project = defineProject({ kind: "subdir", ...evil });`,
      `import { defineProject } from "../../schema/lattice-dsl/contracts.ts";\nexport const project = defineProject({ kind: "subdir", kind: "subdir" });`,
      `import { defineProject } from "../../schema/lattice-dsl/contracts.ts";\nexport const project = defineProject({ kind: process.env.X });`,
    ];
    for (const c of cases) {
      const res = parseInertTsContract(c, {
        file: "project-defs/bad/project.ts",
        allowedHelpers: allowed,
        expectedExportName: "project",
      });
      expect(res.ok).toBe(false);
    }
  });

  test("validates canonical work-items/dsl.ts adapter and rejects tampered adapters", () => {
    const good = `import type { ProjectId } from "../project-defs/index.ts";
import { defineWorkItem, type WorkItem } from "../schema/lattice-dsl/contracts.ts";

/** Typed adapter */
export function defineWorkspaceWorkItem(item: WorkItem<ProjectId>): WorkItem<ProjectId> {
    return defineWorkItem(item);
}
`;
    expect(
      validateWorkItemAdapter(good, "work-items/dsl.ts", "../schema/lattice-dsl/contracts.ts"),
    ).toEqual([]);

    const tampered = `${good}\nconsole.log("pwn");\n`;
    expect(
      validateWorkItemAdapter(tampered, "work-items/dsl.ts", "../schema/lattice-dsl/contracts.ts")
        .length,
    ).toBeGreaterThan(0);
  });

  test("validateWorkspaceConfig rejects collision with registered project IDs", () => {
    const errs = validateWorkspaceConfig(
      { version: 1, name: "lattice", runtimes: ["codex"] },
      "lattice.config.ts",
      ["matrix", "lattice"],
    );
    expect(errs.some((e) => e.code === "WORKSPACE_NAME_COLLISION")).toBe(true);
  });
});

describe("lattice/dsl fs-guard, registry parity & allowlisted emitter", () => {
  test("rejects bounce-back symlink chains and external symlinks", () => {
    const root = mkdtempSync(join(tmpdir(), "lattice-fsguard-"));
    const outside = mkdtempSync(join(tmpdir(), "lattice-outside-"));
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
    const root = mkdtempSync(join(tmpdir(), "lattice-emit-"));
    try {
      // Disallowed destination
      const denied = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: ".git/HEAD", content: "bad\n" }],
        check: false,
        repairCommand: "lattice project sync-index",
      });
      expect(denied.ok).toBe(false);

      // Pure read-only check detects missing artifact without writing
      const checkMissing = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: "project-defs/index.ts", content: "export const X = 1;\n" }],
        check: true,
        repairCommand: "lattice project sync-index",
      });
      expect(checkMissing.ok).toBe(false);
      expect(checkMissing.drifted).toEqual(["project-defs/index.ts"]);

      // Atomic write
      const writeRes = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: "project-defs/index.ts", content: "export const X = 1;\n" }],
        check: false,
        repairCommand: "lattice project sync-index",
      });
      expect(writeRes.ok).toBe(true);
      expect(writeRes.written).toEqual(["project-defs/index.ts"]);

      // Check passes after write
      const checkOk = emitArtifacts({
        root,
        allowlist: ["project-defs/index.ts"],
        artifacts: [{ path: "project-defs/index.ts", content: "export const X = 1;\n" }],
        check: true,
        repairCommand: "lattice project sync-index",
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
