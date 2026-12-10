# ADR: Zero-eval static TypeScript DSL

Status: accepted.

**Context.** Contracts need TypeScript editor and type-checking ergonomics
without trusting repository code when inspecting a workspace.

**Decision.** Use the inert parser in
[src/dsl/inert-parser.ts](../../src/dsl/inert-parser.ts) to extract literal
data and validate it with the same zero-dependency schemas as the typed
factories. Treat helper imports as syntax and identity, not instructions to
load modules. Keep the workspace and spec contracts separate.

**Consequences.** Dynamic declarations are not supported; authors get
diagnostics and can use explicit data instead. Consumers can mirror the
library rather than install it. This supports the static safety and mirror
requirements in [Product scope](../architecture/product-scope.md) and
[Packaging and isolation](../architecture/packaging-and-isolation.md).
