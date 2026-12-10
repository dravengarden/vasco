---
description: Static TypeScript DSL guide, parsing model, and normative contract rules for Vasco.
---

# TypeScript DSL Guide & Specification (`vasco/dsl`)

Vasco replaces brittle YAML, TOML, and JSON configuration files with a
**statically parsed TypeScript DSL**. This document explains *why* Vasco uses
TypeScript for configuration, *how* static parsing works without executing user
code, and the normative rules behind `src/dsl/`.

---

## Why TypeScript instead of YAML, TOML, or JSON?

When a workspace manages dozens of repositories and millions of lines of code,
untyped config files fail in predictable ways:

- **Silent typos** (`default_branch` vs `defaultBranch`) go unnoticed until a
  script breaks later.
- **Cross-file drift**: referencing a deleted or renamed project name inside a
  workspace or application manifest only fails at runtime.
- **Poor discoverability**: both humans and AI agents have to guess valid keys,
  enum values, and path rules by hunting through external docs.

Authoring contracts as ordinary TypeScript solves all three:

1. **Instant IDE & compiler feedback**: every editor and `tsgo --noEmit`
   provides autocomplete, hover JSDoc, go-to-definition, and compile-time checks
   against the generated `ProjectId` union.
2. **Native fluency for AI coding agents**: modern LLMs write strict TypeScript
   far more reliably than custom config DSLs, and structured JSDoc lives right
   next to the type definitions they already read.
3. **Zero extra schema languages**: you do not need JSON Schema generators,
   CUE toolchains, or custom language servers just to validate workspace data.

## How it stays safe: static AST parsing (zero code execution)

A common concern with `.ts` configuration files is security and determinism:
*"If the config is TypeScript, does running `vasco validate` execute arbitrary
code inside the repository?"*

**No.** Vasco's `src/dsl/inert-parser.ts` parses contract files statically as
**pure declarative data**—it never runs `import()`, `eval()`, or user functions
at CLI runtime.

```ts
// project-defs/payments/project.ts
import { defineProject } from "../../schema/vasco-dsl/contracts.ts";

export const project = defineProject({
  kind: "external",
  repo: "git@github.com:acme/payments.git",
  defaultBranch: "main",
});
```

What is allowed in a contract file:

- `import type { ... }` statements for static typing.
- Exactly one value import matching the allowlisted helper (`defineWorkspace`,
  `defineProject`, `defineSpecConfig`, `defineSpecChange`, or your custom factory).
- One exported declaration (`export const ... = define*(...)` or
  `export default define*(...)`) containing pure literal objects, arrays,
  strings, numbers, booleans, and `null`.

What is rejected immediately:

- Arbitrary function calls, expressions, loops, or side effects.
- Spread operators (`...other`), computed keys, `__proto__`, `toJSON`, or
  duplicate object keys.
- Interpolated template literals (`` `${process.env.SECRET}` ``).
- Type-checker suppression comments (`@ts-nocheck`, `@ts-ignore`,
  `@ts-expect-error`) inside authored contracts.

Result: you get the full authoring ergonomics of TypeScript with the safety,
speed, and determinism of a pure data format.

## Self-repairing diagnostics

Every validator collects **all** issues in a single pass and returns structured,
redacted diagnostics designed so both humans and AI agents fix mistakes in one
edit:

```text
[UNKNOWN_KEY] project-defs/payments/project.ts#defaultBrnch
  message:  Undeclared property on closed contract object.
  got:      "defaultBrnch"
  expected: keys in ["kind", "repo", "defaultBranch"]
  suggest:  defaultBranch
  fix:      Did you mean "defaultBranch"? Rename this property or remove it.
```

All diagnostic outputs pass through `src/dsl/diagnostics.ts`, which
automatically redacts credentials, tokens, URL userinfo (`user:pass@host`),
PEM blocks, and terminal escape sequences before printing text or JSON.

---

## Normative Specification

The rules below govern `src/dsl/` and every contract schema built on it.

### 1. Flat, named, closed types

1. **Named `interface`s and discriminated unions only**: model every variant as
   a separate named `interface` discriminated by a literal tag (`kind`, `type`,
   `status`, `mode`).
2. **Explicit mutual exclusion**: mark fields forbidden on a variant as
   `readonly field?: never;` so the TypeScript compiler reports the error at
   the exact field instead of a confusing union mismatch.
3. **No type-level gymnastics**: avoid deeply nested conditional or mapped
   types whose expanded diagnostics obscure the real bug.
4. **Zero `any` and zero `unknown`**: every schema and validator compiles
   under `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`,
   `verbatimModuleSyntax`, `erasableSyntaxOnly`, and `"types": []`.
5. **Single-source enums (`defineEnum`)**: drive compile-time union types,
   runtime allow-lists, and diagnostic `expected` messages from one
   `defineEnum([... ] as const)` call.
6. **Closed runtime validation & `deepFreeze`**: structural TypeScript typing
   alone cannot guarantee closed objects across boundaries; validators reject
   every undeclared key recursively and freeze returned records.

### 2. Mandatory JSDoc contract

Every exported contract `interface`, every `readonly` property (except `: never`
exclusions), and every `define*` factory must carry concise JSDoc covering:

1. **Meaning**: what durable fact the field represents.
2. **Format & path base**: expected pattern or base directory for relative
   paths.
3. **Prohibitions ("Never")**: forbidden values (secrets, `..`, symlinks,
   ephemeral runtime state).
4. **Registration & `@example`** (on `define*` helpers): where the file lives
   and a minimal valid snippet.

`src/dsl/jsdoc-lint.ts` enforces this mechanically in tests and CI.

### 3. Filesystem containment & parity (`src/dsl/fs-guard.ts`)

- Relative paths must be clean POSIX paths without `..`, backslashes, or NUL
  bytes.
- `resolveInRepoNoBounce` walks symlinks hop-by-hop so bounce-back escapes
  (`/repo/a -> /etc -> /repo/b`) are always rejected.
- Registry directories are verified for exact 1:1 parity against generated
  index files (`project-defs/index.ts`).

### 4. Minimal dependencies & mirroring

`src/dsl/` has **zero `node_modules` dependencies** and uses only built-in
runtime APIs. Consuming workspaces can mirror `src/dsl/` directly into their
repository (e.g., `schema/vasco-dsl/`) and verify byte-for-byte parity in CI
without a package registry or external build step.
