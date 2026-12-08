// Closed-schema runtime validation primitives, single-source enum helpers,
// plain-JSON enforcement, and recursive deep-freezing for `lattice/dsl`.
// Structural TypeScript types cannot enforce closed objects across spreads or
// variables; every contract validator combines compile-time unions with these
// runtime checks.

import { createDiagnostic, didYouMean, type Diagnostic } from "./diagnostics.ts";

/** Primitive JSON-compatible scalar value. */
export type JsonPrimitive = string | number | boolean | null;

/** Strictly JSON-compatible immutable value tree. */
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * Single-source enumerated type helper driven by an `as const` tuple.
 * Guarantees the compile-time union, runtime allow-list, and diagnostic
 * `expected` text never drift.
 */
export interface EnumDef<T extends string> {
  readonly values: readonly T[];
  readonly expected: string;
  is(value: JsonValue | undefined): value is T;
}

/**
 * Define a single-source enum from a readonly string literal tuple.
 *
 * @example
 * ```ts
 * export const PROJECT_KIND = defineEnum(["external", "subdir"] as const);
 * export type ProjectKind = (typeof PROJECT_KIND.values)[number];
 * ```
 */
export function defineEnum<const T extends readonly [string, ...string[]]>(
  values: T,
): EnumDef<T[number]> {
  const allowed = new Set<string>(values);
  const expected = `one of [${values.map((v) => JSON.stringify(v)).join(", ")}]`;
  return Object.freeze({
    values,
    expected,
    is(value: JsonValue | undefined): value is T[number] {
      return typeof value === "string" && allowed.has(value);
    },
  });
}

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const PROJECT_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const STABLE_HOST_PATTERN =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const HAS_ALPHA_PATTERN = /[a-z]/;
const URL_PATTERN = /^(https|wss):\/\/[a-z0-9.-]+(:[0-9]+)?(\/[a-z0-9._~:/?#@!$&'()*+,;=%-]*)?$/;
const ACCOUNT_REF_PATTERN = /^[a-z0-9-]+\/[a-z0-9-]+$/;
const SECRET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/** Reports whether `value` is a non-empty string. */
export function isNonEmptyString(value: JsonValue | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Reports whether `value` matches lowercase kebab-case identifier `/^[a-z][a-z0-9-]*$/`. */
export function isId(value: JsonValue | undefined): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/** Reports whether `value` matches canonical project/work-item ID `/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/`. */
export function isProjectName(value: JsonValue | undefined): value is string {
  return typeof value === "string" && PROJECT_NAME_PATTERN.test(value);
}

/** Reports whether `value` is a caller-facing hostname (never an IPv4/IPv6 literal). */
export function isStableHostName(value: JsonValue | undefined): value is string {
  return (
    typeof value === "string" && STABLE_HOST_PATTERN.test(value) && HAS_ALPHA_PATTERN.test(value)
  );
}

/** Reports whether `value` is a multi-label DNS hostname (never an IP literal). */
export function isDnsName(value: JsonValue | undefined): value is string {
  return isStableHostName(value) && value.includes(".");
}

/** Reports whether `value` is an `https://` or `wss://` endpoint URL. */
export function isEndpointUrl(value: JsonValue | undefined): value is string {
  return typeof value === "string" && URL_PATTERN.test(value);
}

/** Reports whether `value` matches `<provider>/<account>` reference syntax. */
export function isAccountRef(value: JsonValue | undefined): value is string {
  return typeof value === "string" && ACCOUNT_REF_PATTERN.test(value);
}

/** Reports whether `value` is a secret name (never a raw token value). */
export function isSecretName(value: JsonValue | undefined): value is string {
  return typeof value === "string" && SECRET_NAME_PATTERN.test(value);
}

/** Reports whether `value` is a clean repo-relative POSIX path without `..`, backslashes, or NUL bytes. */
export function isRelativePosixPath(value: JsonValue | undefined): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
  const parts = value.split("/");
  return parts.every((part) => part.length > 0 && part !== "." && part !== "..");
}

/** Reports whether `value` is a plain object (`Object.prototype` or `null` prototype). */
export function isPlainObject(
  value: object | JsonPrimitive | undefined,
): value is Record<string, JsonValue | undefined> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto: object | null = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively validate that `value` contains only pure JSON-compatible data:
 * - rejects functions, symbols, `BigInt`, `NaN`/`Infinity`, non-plain objects
 *   (Date/Map/Set/RegExp/class instances), custom `toJSON`, sparse arrays,
 *   enumerable/non-enumerable symbol keys, own `__proto__` keys, and cycles.
 */
export function assertPlainJson(
  value: object | JsonPrimitive | undefined,
  file: string,
  field?: string,
  seen: WeakSet<object> = new WeakSet(),
): readonly Diagnostic[] {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return [];
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return [
        createDiagnostic({
          code: "NON_FINITE_NUMBER",
          file,
          ...(field !== undefined ? { field } : {}),
          message: "Contract values must be finite JSON numbers.",
          got: String(value),
          expected: "finite number",
          fix: "Replace NaN or Infinity with a finite numeric literal.",
        }),
      ];
    }
    return [];
  }
  if (typeof value !== "object") {
    return [
      createDiagnostic({
        code: "NON_JSON_VALUE",
        file,
        ...(field !== undefined ? { field } : {}),
        message: "Contract values must be plain JSON-compatible data.",
        got: typeof value,
        expected: "string | number | boolean | null | array | plain object",
        fix: "Replace this value with a plain declarative literal.",
      }),
    ];
  }
  if (seen.has(value)) {
    return [
      createDiagnostic({
        code: "CYCLIC_VALUE",
        file,
        ...(field !== undefined ? { field } : {}),
        message: "Circular object references are not allowed in declarative contracts.",
        fix: "Remove the cycle and declare plain acyclic data.",
      }),
    ];
  }
  seen.add(value);

  const diagnostics: Diagnostic[] = [];
  if (Array.isArray(value)) {
    const arr: readonly (object | JsonPrimitive | undefined)[] = value;
    for (let i = 0; i < arr.length; i++) {
      const elemField = field !== undefined ? `${field}[${i}]` : `[${i}]`;
      if (!(i in arr)) {
        diagnostics.push(
          createDiagnostic({
            code: "SPARSE_ARRAY",
            file,
            field: elemField,
            message: "Sparse arrays are not allowed in declarative contracts.",
            fix: "Remove empty array holes so every index has a defined value.",
          }),
        );
        continue;
      }
      diagnostics.push(...assertPlainJson(arr[i], file, elemField, seen));
    }
    seen.delete(value);
    return diagnostics;
  }

  if (!isPlainObject(value)) {
    seen.delete(value);
    return [
      createDiagnostic({
        code: "NON_PLAIN_OBJECT",
        file,
        ...(field !== undefined ? { field } : {}),
        message: "Only plain object literals are allowed in declarative contracts.",
        fix: "Replace class/built-in instances with a plain `{ ... }` object literal.",
      }),
    ];
  }

  if (Object.getOwnPropertySymbols(value).length > 0) {
    diagnostics.push(
      createDiagnostic({
        code: "SYMBOL_KEY_FORBIDDEN",
        file,
        ...(field !== undefined ? { field } : {}),
        message: "Symbol property keys are not allowed in declarative contracts.",
        fix: "Remove symbol keys and use declared string property names.",
      }),
    );
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    const keyField = field !== undefined ? `${field}.${key}` : key;
    if (key === "__proto__") {
      diagnostics.push(
        createDiagnostic({
          code: "FORBIDDEN_PROTO_KEY",
          file,
          field: field ?? "__proto__",
          message: "Own `__proto__` property keys are forbidden.",
          fix: "Remove the `__proto__` property from this object.",
        }),
      );
      continue;
    }
    if (key === "toJSON") {
      diagnostics.push(
        createDiagnostic({
          code: "FORBIDDEN_TOJSON",
          file,
          field: keyField,
          message: "Custom `toJSON` hooks are forbidden in declarative contracts.",
          fix: "Remove `toJSON` and declare explicit plain data fields.",
        }),
      );
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc === undefined) continue;
    if (desc.get !== undefined || desc.set !== undefined) {
      diagnostics.push(
        createDiagnostic({
          code: "ACCESSOR_FORBIDDEN",
          file,
          field: keyField,
          message: "Getter/setter accessors are forbidden in declarative contracts.",
          fix: "Replace the accessor with a plain readonly data property.",
        }),
      );
      continue;
    }
    const propVal = value[key];
    if (propVal !== undefined) {
      diagnostics.push(...assertPlainJson(propVal, file, keyField, seen));
    }
  }

  seen.delete(value);
  return diagnostics;
}

/**
 * Enforce that `value` is a plain object containing ONLY keys in `allowedKeys`.
 * Produces self-repairing `UNKNOWN_KEY` diagnostics with `expected` and
 * Levenshtein `didYouMean` suggestions (never leaking secret-like unknown keys).
 */
export function validateClosedObject(
  value: object | JsonPrimitive | undefined,
  allowedKeys: readonly string[],
  file: string,
  field?: string,
): readonly Diagnostic[] {
  if (!isPlainObject(value)) {
    return [
      createDiagnostic({
        code: "EXPECTED_OBJECT",
        file,
        ...(field !== undefined ? { field } : {}),
        message: "Expected a plain object.",
        got: value === null ? "null" : Array.isArray(value) ? "array" : typeof value,
        expected: `plain object with keys [${allowedKeys.join(", ")}]`,
        fix: "Provide a plain object literal with the declared fields.",
      }),
    ];
  }

  const diagnostics: Diagnostic[] = [];
  if (Object.getOwnPropertySymbols(value).length > 0) {
    diagnostics.push(
      createDiagnostic({
        code: "SYMBOL_KEY_FORBIDDEN",
        file,
        ...(field !== undefined ? { field } : {}),
        message: "Symbol property keys are not allowed.",
        fix: "Remove symbol keys and use only declared string keys.",
      }),
    );
  }

  const allowedSet = new Set(allowedKeys);
  const expectedList = `keys in [${allowedKeys.map((k) => JSON.stringify(k)).join(", ")}]`;

  for (const key of Object.getOwnPropertyNames(value)) {
    if (!allowedSet.has(key)) {
      const suggestion = didYouMean(key, allowedKeys);
      const looksSecretLike = key.length > 48 || /[=:/\\]/.test(key);
      const keyPath =
        field !== undefined
          ? `${field}.${looksSecretLike ? "<unknown-key>" : key}`
          : looksSecretLike
            ? "<unknown-key>"
            : key;
      diagnostics.push(
        createDiagnostic({
          code: "UNKNOWN_KEY",
          file,
          field: keyPath,
          message: "Undeclared property on closed contract object.",
          got: looksSecretLike ? "<opaque-key>" : JSON.stringify(key),
          expected: expectedList,
          ...(suggestion !== undefined && !looksSecretLike ? { didYouMean: suggestion } : {}),
          fix:
            suggestion !== undefined && !looksSecretLike
              ? `Did you mean ${JSON.stringify(suggestion)}? Rename this property or remove it.`
              : `Remove this undeclared property; allowed keys are: ${allowedKeys.join(", ")}.`,
        }),
      );
    }
  }

  return diagnostics;
}

/**
 * Recursively freeze an object/array tree in place so validated contract data
 * cannot be mutated after registration or validation.
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    const arr: readonly (object | JsonPrimitive | undefined)[] = value;
    for (let i = 0; i < arr.length; i++) {
      deepFreeze(arr[i]);
    }
    return value;
  }
  const record = value as Record<string, object | JsonPrimitive | undefined>;
  for (const key of Object.getOwnPropertyNames(record)) {
    deepFreeze(record[key]);
  }
  return value;
}
