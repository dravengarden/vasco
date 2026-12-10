# ADR: Vendor-neutral, POSIX-first policy

Status: accepted.

**Context.** A workspace may be used by humans, multiple agent harnesses
and unattended repository tooling. A single harness cannot enforce common
Git hygiene for all these callers.

**Decision.** Put baseline Git protection in portable hooks installed by
[src/core/guard.ts](../../src/core/guard.ts) and expose repository checks
as ordinary CLI contracts. Keep harness adapters optional and share their
policy rather than fork it by tool envelope.

**Consequences.** Git guards must work without a running agent or Vasco
process. Harness hooks can catch unsafe operations earlier and surface
context without taking ownership of agent execution. See
[Product scope](../architecture/product-scope.md).
