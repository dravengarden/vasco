# ADR: Isolate DocGraph from normative specification parsing

Status: accepted.

**Context.** Documentation navigation needs heading slugs, Markdown
destinations, frontmatter and editable indexes. Specification evaluation
needs stable requirement spans, digests and checkpoint semantics.
Changing a navigation parser must not change an approval.

**Decision.** Keep the specification parser
[src/spec/markdown.ts](../../src/spec/markdown.ts) independent of the
document scanner [src/doc/scanner.ts](../../src/doc/scanner.ts).
DocGraph consumes normative spans from the spec engine; the spec engine's
pure index and evaluation do not consume the document graph.

**Consequences.** Ordinary link and heading defects cannot alter spec
evaluation. The trade-off is two scanners with distinct responsibilities.
The API v3 frozen Markdown, digest and wire tests protect normative
compatibility, and document CLI tests exercise isolation.
