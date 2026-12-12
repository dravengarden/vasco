---
description: Static TypeScript DSL guide, parsing model, and normative contract rules for Vasco.
---

# TypeScript DSL Guide & Specification (`vasco/dsl`)

Vasco uses a **statically parsed TypeScript DSL** for workspace and repository
contracts; retired TOML workspaces are rejected rather than read. This document explains *why* Vasco uses
TypeScript for configuration, *how* static parsing works without executing user
code, and where to find the contract rules for `src/dsl/`.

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

## How it stays safe: inert parsing (zero code execution)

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

The example looks like an ordinary TypeScript helper call, but the CLI uses
its own literal-data lexer and parser. It extracts the declaration and checks
it against the schema instead of running the helper or loading its imports.
An editor or type checker can still use the real helper and its JSDoc.

Result: you get the authoring ergonomics of TypeScript with the safety,
speed, and determinism of a pure data format. See the normative grammar
linked below before writing a contract.

## Self-repairing diagnostics

Validators collect independent schema issues and return structured, redacted
diagnostics designed to help humans and agents repair mistakes in one edit:

```text
[UNKNOWN_KEY] project-defs/payments/project.ts#defaultBrnch
  message:  Undeclared property on closed contract object.
  got:      "defaultBrnch"
  expected: keys in ["kind", "repo", "defaultBranch"]
  suggest:  defaultBranch
  fix:      Did you mean "defaultBranch"? Rename this property or remove it.
```

The same sanitized diagnostic record can be rendered as text or JSON. A typo
can be repaired from the expected keys and suggested replacement rather than
by reading the validator implementation.

---

## Normative Specification

The canonical [Static TypeScript DSL contracts](../specs/domains/dsl-contracts.md)
define the supported syntax, schemas, validation and diagnostic rules,
JSDoc, filesystem safety and emitter behavior.

For the dependency and consumer-mirror contract see
[Packaging and isolation](../specs/architecture/packaging-and-isolation.md).
The prose and example above are an authoring guide, not a separate contract.
