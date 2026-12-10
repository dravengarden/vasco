# Living Specs

This is the canonical tree for Vasco's normative product contracts and
durable decisions. Living Specs belong in `architecture/` and `domains/`,
ADRs in `decisions/`, and proposed deltas in `changes/`.

The area map in `vasco-spec.ts` links implementation paths to their contracts.
The Living Specs here supersede corresponding normative prose in `docs/`;
unmigrated domains retain their existing contracts.

<!-- vasco:auto-index:start -->

## specs/architecture

- [Packaging and isolation](architecture/packaging-and-isolation.md)
- [Product scope](architecture/product-scope.md)

## specs/decisions

- [ADR: Zero-eval static TypeScript DSL](decisions/adr-2hxj54-zero-eval-static-ts-dsl.md)
- [ADR: Vendor-neutral, POSIX-first policy](decisions/adr-76xr6q-vendor-neutral-posix-first.md)
- [ADR: Isolate DocGraph from normative specification parsing](decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md)

## specs/domains

- [CLI API v3](domains/cli-api-v3.md)
- [Static TypeScript DSL contracts](domains/dsl-contracts.md)
- [Specification engine](domains/spec-engine.md)
- [Workspace, worktrees and guards](domains/workspace-and-guards.md)

<!-- vasco:auto-index:end -->

Closed changes live in Git history, identified by `Vasco-Closed:` trailers.
