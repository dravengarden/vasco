# ADR: Normalized keys

## Status

Accepted.

## Context

The historical design expected exact key spelling, but the deployed lookup
trims keys. Existing callers rely on the normalized behavior.

## Decision

Keep normalization to preserve compatibility. The normative lookup contract
is [req-r1c2d3](../domains/records/lookup.md#req-r1c2d3-legacy-1-normalized-keys).

## Consequences

Whitespace variants cannot identify separate records. A future change to
exact keys needs an explicit migration and review.
