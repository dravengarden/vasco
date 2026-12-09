// An external JSON consumer: no imports of production response types,
// in-process indexers, evaluators or diagnostic renderers.
import { describe, expect, test } from "bun:test";
import { frozenCliExpected } from "./contract-freeze-match.ts";
import {
  cliContract,
  readFixture,
  record,
  withSandbox,
  type FrozenScenario,
} from "./contract-freeze-support.ts";

type ObjectValue = Record<string, unknown>;
const CHANGE_ID = /^chg-[0-9a-hjkmnp-tv-z]{6}$/;
const REQUIREMENT_ID = /^req-[0-9a-hjkmnp-tv-z]{6}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const BLOB = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const HASH = /^[0-9a-f]{12}$/;

function stringField(value: ObjectValue, key: string, pattern?: RegExp): string {
  const field = value[key];
  if (typeof field !== "string") throw new Error(`Expected string field ${key}.`);
  if (pattern !== undefined) expect(field).toMatch(pattern);
  return field;
}

function arrayField(value: ObjectValue, key: string): unknown[] {
  const field = value[key];
  if (!Array.isArray(field)) throw new Error(`Expected array field ${key}.`);
  return field as unknown[];
}

function strings(value: ObjectValue, key: string): string[] {
  return arrayField(value, key).map((field) => {
    if (typeof field !== "string") throw new Error(`Expected string item in ${key}.`);
    return field;
  });
}

function integer(value: ObjectValue, key: string, minimum: number): void {
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field) || field < minimum)
    throw new Error(`Expected integer field ${key} >= ${minimum}.`);
}

function booleanField(value: ObjectValue, key: string): void {
  expect(typeof value[key]).toBe("boolean");
}

function oneOf(value: ObjectValue, key: string, allowed: readonly string[]): void {
  expect(allowed).toContain(stringField(value, key));
}

function timestamp(value: ObjectValue, key: string): void {
  const field = stringField(value, key, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  expect(Number.isFinite(Date.parse(field))).toBe(true);
}

function optionalString(value: ObjectValue, key: string): void {
  if (Object.hasOwn(value, key)) stringField(value, key);
}

function sourceField(value: ObjectValue, key: string, full: boolean): void {
  if (full) stringField(value, key);
  else expect(Object.hasOwn(value, key)).toBe(false);
}

function versionWire(value: unknown): void {
  const response = record(value);
  stringField(response, "version");
  expect(response.api_version).toBe(3);
  stringField(response, "runtime");
  stringField(response, "build_revision");
  expect(strings(response, "features")).toContain("spec-v1");
  const paths = record(response.paths);
  stringField(paths, "examples");
  stringField(paths, "conventions");
}

function diagnostics(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Expected diagnostics array.");
  return (value as unknown[]).map((entry) => {
    const diagnostic = record(entry);
    const code = stringField(diagnostic, "code");
    stringField(diagnostic, "file");
    stringField(diagnostic, "message");
    stringField(diagnostic, "fix");
    oneOf(diagnostic, "severity", ["error", "warning"]);
    for (const key of ["field", "got", "expected", "didYouMean"]) optionalString(diagnostic, key);
    return code;
  });
}

function configWire(value: unknown): void {
  const config = record(value);
  expect(config.version).toBe(1);
  if (Object.hasOwn(config, "visibility")) oneOf(config, "visibility", ["public", "private"]);
  if (Object.hasOwn(config, "areas")) {
    for (const entry of Object.values(record(config.areas))) {
      const area = record(entry);
      strings(area, "paths");
      strings(area, "specs");
      if (Object.hasOwn(area, "requireSpec")) booleanField(area, "requireSpec");
    }
  }
  if (Object.hasOwn(config, "kinds")) {
    for (const entry of Object.values(record(config.kinds))) {
      const kind = record(entry);
      stringField(kind, "template");
      for (const key of ["requireApproval", "requireLivingSpecDelta"]) {
        if (Object.hasOwn(kind, key)) booleanField(kind, key);
      }
    }
  }
  if (Object.hasOwn(config, "bloatLimits")) {
    const limits = record(config.bloatLimits);
    for (const key of ["maxLines", "maxReqs"]) {
      if (Object.hasOwn(limits, key)) integer(limits, key, 1);
    }
  }
}

function anchorWire(value: unknown): void {
  const anchor = record(value);
  oneOf(anchor, "kind", ["test", "story", "check", "manual"]);
  stringField(anchor, "value");
  stringField(anchor, "path");
  integer(anchor, "line", 1);
}

function blockWire(value: unknown, full: boolean, delta: boolean): void {
  const block = record(value);
  stringField(block, "id", REQUIREMENT_ID);
  stringField(block, "title");
  optionalString(block, "legacyAlias");
  stringField(block, "path");
  integer(block, "line", 1);
  integer(block, "endLine", 1);
  for (const anchor of arrayField(block, "anchors")) anchorWire(anchor);
  sourceField(block, "markdown", full);
  sourceField(block, "body", full);
  if (delta) {
    oneOf(block, "operation", ["ADDED", "MODIFIED", "REMOVED"]);
    if (block.operation === "ADDED") expect(Object.hasOwn(block, "baseline")).toBe(false);
    else stringField(block, "baseline", HASH);
  } else stringField(block, "hash", HASH);
}

function livingWire(value: unknown, full: boolean): void {
  const living = record(value);
  stringField(living, "path");
  stringField(living, "title");
  strings(living, "areas");
  integer(living, "lineCount", 0);
  sourceField(living, "text", full);
  for (const requirement of arrayField(living, "requirements")) blockWire(requirement, full, false);
  for (const anchor of arrayField(living, "anchors")) anchorWire(anchor);
}

function metaWire(value: unknown): void {
  const meta = record(value);
  expect(meta.version).toBe(1);
  stringField(meta, "id", CHANGE_ID);
  stringField(meta, "title");
  stringField(meta, "kind");
  strings(meta, "areas");
  strings(meta, "targets");
  timestamp(meta, "created");
  if (Object.hasOwn(meta, "refs")) strings(meta, "refs");
  if (Object.hasOwn(meta, "approved")) {
    const approved = record(meta.approved);
    stringField(approved, "digest", DIGEST);
    stringField(approved, "blob", BLOB);
    timestamp(approved, "at");
    stringField(approved, "by");
  }
  if (Object.hasOwn(meta, "amendments")) {
    for (const entry of arrayField(meta, "amendments")) {
      const amendment = record(entry);
      stringField(amendment, "reason");
      timestamp(amendment, "at");
      stringField(amendment, "priorDigest", DIGEST);
    }
  }
}

function changeWire(value: unknown, full: boolean): void {
  const change = record(value);
  stringField(change, "dir");
  stringField(change, "markdownPath");
  stringField(change, "metadataPath");
  metaWire(change.meta);
  stringField(change, "digest", DIGEST);
  oneOf(change, "state", ["Draft", "Approved", "Amended"]);
  stringField(change, "helperImport");
  stringField(change, "exportName");
  sourceField(change, "text", full);
  sourceField(change, "metadataText", full);
  for (const delta of arrayField(change, "deltas")) blockWire(delta, full, true);
  for (const anchor of arrayField(change, "anchors")) anchorWire(anchor);
}

function indexWire(value: unknown, full: boolean): ObjectValue {
  const index = record(value);
  configWire(index.config);
  for (const change of arrayField(index, "changes")) changeWire(change, full);
  for (const living of arrayField(index, "livingSpecs")) livingWire(living, full);
  return index;
}

function statusWire(value: unknown): ObjectValue {
  const status = record(value);
  stringField(status, "id", CHANGE_ID);
  stringField(status, "title");
  stringField(status, "kind");
  strings(status, "areas");
  strings(status, "targets");
  stringField(status, "dir");
  stringField(status, "path");
  oneOf(status, "state", ["Draft", "Approved", "Amended"]);
  stringField(status, "digest", DIGEST);
  booleanField(status, "touched");
  // The consumer's input has no blobOids map.
  expect(Object.hasOwn(status, "blobOid")).toBe(false);
  return status;
}

function populatedIndex(index: ObjectValue): void {
  const changes = arrayField(index, "changes").map(record);
  expect(changes.map((change) => record(change.meta).id)).toEqual([
    "chg-123456",
    "chg-234567",
    "chg-345678",
  ]);
  expect(changes.map((change) => change.state)).toEqual(["Draft", "Approved", "Amended"]);
  const living = arrayField(index, "livingSpecs").map(record);
  expect(living.length).toBe(3);
  for (const spec of living) expect(arrayField(spec, "requirements").length).toBeGreaterThan(0);
  const areas = record(record(index.config).areas);
  expect(strings(record(areas.records), "specs")).toEqual(["specs/domains/records.md"]);
  expect(strings(record(areas.text), "specs")).toEqual(["specs/ui/display.md"]);
  expect(strings(record(areas.notes), "specs")).toEqual(["specs/architecture/"]);
}

function bundleWire(value: unknown, populated: boolean): { codes: string[]; fixes: number } {
  const response = record(value);
  const index = indexWire(response.index, true);
  const changes = arrayField(index, "changes").map(record);
  const statuses = arrayField(response, "status").map(statusWire);
  const digests = record(response.digests);
  expect(statuses.length).toBe(changes.length);
  expect(Object.keys(digests).length).toBe(changes.length);
  for (const [i, status] of statuses.entries()) {
    const change = record(changes[i]);
    const meta = record(change.meta);
    for (const key of ["id", "title", "kind", "areas", "targets"]) {
      expect(status[key]).toEqual(meta[key]);
    }
    for (const key of ["dir", "state", "digest"]) expect(status[key]).toBe(change[key]);
    expect(status.path).toBe(change.markdownPath);
    expect(stringField(digests, stringField(status, "id"), DIGEST)).toBe(
      stringField(status, "digest", DIGEST),
    );
  }
  if (populated) {
    populatedIndex(index);
    expect(statuses.map((status) => status.touched)).toEqual([true, false, true]);
  } else {
    expect(changes).toEqual([]);
    expect(arrayField(index, "livingSpecs")).toEqual([]);
  }
  const fixes = arrayField(response, "anchorFixes");
  for (const entry of fixes) {
    const fix = record(entry);
    stringField(fix, "path");
    integer(fix, "line", 1);
    stringField(fix, "from");
    stringField(fix, "to");
  }
  return { codes: diagnostics(response.diagnostics), fixes: fixes.length };
}

describe("API v3 external JSON consumer fidelity", () => {
  for (const scenario of readFixture<readonly FrozenScenario[]>("wire.json")) {
    test(scenario.name, () => {
      withSandbox(scenario, (sandbox) => {
        for (const step of scenario.steps) {
          const raw = sandbox.invoke(step);
          // The wire comparison is against the captured base, not today's
          // internal model. Only version-wire shares Wave 1a's additive feature.
          // Check even nonzero exits before decoding fields.
          expect(cliContract(raw, step, sandbox)).toEqual(
            scenario.name === "version-wire" ? frozenCliExpected(step) : step.expected,
          );
          expect(raw.stderr).toBe("");
          const value: unknown = JSON.parse(raw.stdout);
          switch (scenario.name) {
            case "version-wire":
              expect(raw.code).toBe(0);
              versionWire(value);
              break;
            case "index-wire":
            case "index-invalid-wire": {
              const response = record(value);
              populatedIndex(indexWire(response.index, step.argv.includes("--include-text")));
              const codes = diagnostics(response.diagnostics);
              if (scenario.name === "index-invalid-wire") {
                expect(raw.code).toBe(1);
                expect(codes).toEqual(["INVALID_ENUM", "MISSING_CHANGE_FILE"]);
              } else {
                expect(raw.code).toBe(0);
                expect(codes).toEqual([]);
              }
              break;
            }
            case "index-non-repo-wire":
              expect(raw.code).toBe(1);
              expect(diagnostics(value)).toEqual(["SPEC_ERROR"]);
              break;
            case "eval-bundle-wire": {
              if (step.label === "malformed-json") {
                expect(raw.code).toBe(1);
                expect(diagnostics(value)).toEqual(["SPEC_ERROR"]);
                break;
              }
              const populated = step.label !== "invalid-file-map" && step.label !== "empty-bundle";
              const { codes, fixes } = bundleWire(value, populated);
              if (step.label === "specs-only") {
                // No source evidence or HEAD snapshot: missing test anchors
                // must still produce a useful, populated index and status.
                const input = record(step.stdinJson);
                expect(Object.keys(input).toSorted()).toEqual(["files", "touchedPaths"]);
                const files = record(input.files);
                expect(Object.keys(files).length).toBeGreaterThan(0);
                for (const [path, content] of Object.entries(files)) {
                  expect(path.startsWith("specs/")).toBe(true);
                  expect(typeof content).toBe("string");
                }
                strings(input, "touchedPaths");
                expect(raw.code).toBe(1);
                expect(codes).toEqual(["MISSING_TEST_ANCHOR", "MISSING_TEST_ANCHOR"]);
                expect(fixes).toBe(0);
              } else if (step.label === "invalid-file-map") {
                expect(raw.code).toBe(1);
                expect(codes).toEqual(["INVALID_SPEC_BUNDLE", "INVALID_SPEC_BUNDLE"]);
                expect(fixes).toBe(0);
              } else if (step.label === "relocated-evidence") {
                expect(raw.code).toBe(0);
                expect(codes).toEqual(["RELOCATED_TEST_ANCHOR", "RELOCATED_TEST_ANCHOR"]);
                expect(fixes).toBe(2);
              } else {
                expect(raw.code).toBe(0);
                expect(codes).toEqual([]);
                expect(fixes).toBe(0);
              }
              break;
            }
            default:
              throw new Error("Unrecognized wire fixture: " + scenario.name);
          }
        }
      });
    });
  }
});
