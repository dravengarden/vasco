---
description: Classify doc-vs-code contradictions using live evidence before writing normative specs during migration.
category: documentation
status: current
---

# Doc-vs-code triage

Inspect the source, actual callers, tests, and decision history before
classifying a discrepancy. Record exact paths and test identities; run
relevant tests where possible. A passing test establishes only what it
asserts, and deployed behavior alone is not proof of design intent.

| Classification | Migration action |
|---|---|
| DOC_DRIFT | If live behavior is confirmed as intended, write the Living Spec from live code and anchor to real evidence; leave a canonical pointer in the obsolete document. |
| TRADE_OFF | If divergence is intentional, record the current contract in a Living Spec and record rationale, alternatives and consequences in an ADR. |
| SUSPECTED_BUG | Record the discrepancy as a known deviation from an independently established requirement, or as an open question if intent is unclear. Track a separate fix; do not make accidental behavior normative. |
| UNTESTED | Preserve an independently established requirement without a verification anchor; report the gap through `vasco spec audit`. |

## Evidence rules

- Keep operational runbooks and historical provenance; migrate normative
  contracts and enduring decisions only. Preserve requirement IDs and
  legacy aliases when replacing the canonical location.
- Use `vasco spec check-anchors <anchor...>` in advance of writing
  `Verified-by:`. Lexical resolution is not a runtime pass or proof of
  semantic coverage; inspect assertions and run the native gate.
- Never attach unrelated tests, skipped tests, hypothetical check commands,
  or a manual anchor solely to clear audit. Leave honestly unanchored
  requirements visible until evidence exists.
- Escalate ambiguous intent to the contract owner before asserting a new
  norm. Separate evidence collection from approval and implementation.
- Enable area enforcement progressively after reviewing the migrated
  contract and its gaps; see [parallel migration](parallel-spec-migration.md).
