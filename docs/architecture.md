---
description: Vasco's scope boundaries, module layers, Nix delivery model, and consumer DSL mirror.
---

# Vasco Architecture

Vasco is designed as a small, dependable substrate for multi-repository
engineering and multi-agent development hosts: **Nix-first**, **minimal
dependencies**, **vendor-neutral**, and **statically validated**.

## Scope boundary

Vasco is the substrate for repository-owned workspace mechanics and static
contract primitives. Runtimes and consuming instances build on this layer.
The [product scope](../specs/architecture/product-scope.md) defines the
boundary; the [Living Specs map](../specs/README.md) is the canonical entry
point for the product's normative contracts and architectural decisions.

## Layered enforcement model

The design separates common repository safety from agent ergonomics:

1. **Git layer** — `vasco guard install` supplies portable Git hooks for
   every tool and human, independent of the active agent harness.
2. **CLI & Static TS DSL** — workspace, spec and documentation commands share
   self-contained validation and machine-readable diagnostics.
3. **Optional harness plugins** — portable skills, PreToolUse guardrails and
   SessionStart facts surface earlier feedback to supported coding agents.

See [Workspace, worktrees and guards](../specs/domains/workspace-and-guards.md)
and [Portable plugins and ecosystem](../specs/domains/plugins-and-ecosystem.md)
for the enforcement and integration contracts.

## Module layout

```text
src/
├── dsl/          Self-contained static TypeScript DSL library (zero node_modules)
│   ├── index.ts          Public barrel
│   ├── contracts.ts      WorkspaceConfig and Project schemas & validators
│   ├── spec-contracts.ts SpecConfig and SpecChange schemas & validators
│   ├── inert-parser.ts   Static zero-eval TS contract lexer/parser
│   ├── schema.ts         Closed-object validation, deepFreeze, defineEnum
│   ├── diagnostics.ts    Redacting self-repairing diagnostics & didYouMean
│   ├── fs-guard.ts       Anti-bounce symlink containment & registry parity
│   ├── emit.ts           Allowlisted atomic emitter with read-only --check
│   ├── jsdoc-lint.ts     4-part JSDoc linter for contract schemas
│   └── runtime.d.ts      Minimal strict ambient types
├── core/         Workspace & Git mechanics
│   ├── git.ts            Safe subprocess Git runner
│   ├── root.ts           Workspace root discovery & contract loader
│   ├── guard.ts          Pure POSIX /bin/sh Git hook installer & verifier
│   ├── projects.ts       Project registry CRUD, fast-forward updates, index sync
│   └── worktree.ts       Cross-repo worktree inventory & conservative GC
├── spec/         Living specs, change lifecycle, digest, index and validation
├── doc/          Independent document graph, checks and safe document writes
├── cli/          Command registry, schema, flag parsing & output adapters
└── main.ts       CLI router & built-in `vasco hook pre-tool-use`

plugins/
├── vasco-core/   Portable agent skills (project, repo-bootstrap, repo-toolchain-migrate, verify-change)
├── vasco-hooks/  Fail-closed PreToolUse & read-only SessionStart context
└── vasco-spec/   Portable spec and spec-migrate skills
```

## Spec-driven development and documents

The spec engine handles repository-owned requirements and Git-backed change
packages. DocGraph gives agents and editors an additional navigation and
document maintenance layer without replacing the normative parser.
See the [SDD adoption guide](design/spec-driven-development.md) and the
[parser isolation decision](../specs/decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md)
for the rationale.

The specification engine's contracts cover
[core and lifecycle](../specs/domains/spec-engine/core-and-lifecycle.md) and
[validation and barriers](../specs/domains/spec-engine/validation-and-barriers.md).
[Document graph and safe writes](../specs/domains/doc-graph-and-writes.md)
defines the document contract. The
[CLI API v3 contract](../specs/domains/cli-api-v3.md) covers their shared
command and wire surface.

## Nix-first packaging & delivery

The pinned flake provides the wrapped default CLI for Nix hosts,
a standalone baseline Linux executable for non-Nix hosts, and a
contributor dev shell with the verification toolchain. The wrapped
distribution also provides the example and convention knowledge base.
See [Packaging and isolation](../specs/architecture/packaging-and-isolation.md)
for the normative startup, standalone, dependency and discovery rules,
and [exemplar conventions](../conventions/exemplars.md) for usage.

## Consumer mirror boundary

Consumers compose their own domain schemas and workflows with pinned
Vasco contracts rather than a Vasco fork. The same
[Packaging and isolation contract](../specs/architecture/packaging-and-isolation.md)
defines the mirror boundary. See [workspace patterns](design/instance-patterns.md)
for examples of instance ownership.
