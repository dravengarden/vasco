# Living Specs

This is the canonical tree for Vasco's normative product contracts and
durable decisions. Living Specs belong in `architecture/` and `domains/`,
ADRs in `decisions/`, and proposed deltas in `changes/`.

The area map in `vasco-spec.ts` links implementation paths to their contracts.
All seven areas have registered contracts. The Living Specs below supersede
corresponding normative prose in `docs/`; the guides explain usage and design.
Area-level `requireSpec` is enforced for the five core code areas; `core-scope` and `plugins` remain opt-out.

<!-- vasco:auto-index:start -->

## specs/architecture

- [Packaging and isolation](architecture/packaging-and-isolation.md)
- [Product scope](architecture/product-scope.md)

## specs/decisions

- [ADR: Zero-eval static TypeScript DSL](decisions/adr-2hxj54-zero-eval-static-ts-dsl.md)
- [ADR: Vendor-neutral, POSIX-first policy](decisions/adr-76xr6q-vendor-neutral-posix-first.md)
- [ADR: Isolate DocGraph from normative specification parsing](decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md)

## specs/domains

- [CLI API](domains/cli-api.md)
- [Document graph and safe writes](domains/doc-graph-and-writes.md)
- [Static TypeScript DSL contracts](domains/dsl-contracts.md)
- [Portable plugins and ecosystem](domains/plugins-and-ecosystem.md)
- [Deterministic monotonic ratchets](domains/ratchets.md)
- [Workspace, worktrees and guards](domains/workspace-and-guards.md)
- [Workspace layout, local overlay, and AI context](domains/workspace-layout-and-context.md)

## specs/domains/spec-engine

- [Specification engine: core and lifecycle](domains/spec-engine/core-and-lifecycle.md)
- [Specification engine: range-native diff and non-shipped drop](domains/spec-engine/range-diff-and-drop.md)
- [Specification engine: validation and barriers](domains/spec-engine/validation-and-barriers.md)

<!-- vasco:auto-index:end -->

Closed changes live in Git history, identified by `Vasco-Closed:` trailers.
