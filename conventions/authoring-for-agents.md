---
description: Apply high-signal writing and structured requirements when authoring repository guidance or Living Specs.
category: documentation
status: current
---

# Authoring for agents

## Non-derivable signal

Record invariants, cross-module and version boundaries, non-obvious
trade-offs, gotchas and exact commands. Omit directory recaps, function
inventories, obvious code steps and fields already typed in the TS DSL and JSDoc.

## Structure requirements by constraint, not length

When a single `req-*` has three or more distinct sub-constraints, branches,
statuses or error codes, start with one or two crisp contract sentences,
then use compact bullets or a Markdown table. Avoid both narrative bloat
and unbroken prose walls.

## Single authority for budgets and templates

Follow the repository's `bloatLimits` and [documentation-index.md](documentation-index.md);
budgets are upper bounds, never artificial minimums. Use `vasco spec new`
kind templates as-is. Keep ADR sections in `Status / Context / Decision / Consequences`
order and preserve `superseded-by` lineage.

## Progressive disclosure

Link to canonical targets instead of duplicating rules. In the one-sentence
`description`, pair scope with the read trigger. Make headings self-explanatory
when read standalone via `vasco doc outline`.

## Place deltas before close

Use `--target=specs/domains/transport.md` for a Living Spec path and
`--ref=adr-a1b2c3` for an ADR (or a change ID such as `repo:chg-k9m2p4`).
Cite requirement IDs and link background documents in spec.md.

- Declare every target before approval. Create each missing Living Spec by
  hand before close. Update the owning area's `specs` in `specs/vasco-spec.ts`
  if its existing prefixes do not cover the file. An active target can
  justify early registration. Close creates neither files nor registrations.
- `vasco spec close chg-k9m2p4 --apply` appends an outstanding ADDED block
  only with exactly one declared target. Order gives no priority. With zero
  or multiple targets, unresolved placement fails with
  `AMBIGUOUS_DELTA_TARGET`. For multiple targets put the block in exactly
  one, remove `ADDED ` from the heading and preserve ID, alias, title, body
  and anchors. The new ID must be absent from HEAD. See the packaged
  `spec-lifecycle` example.
- For MODIFIED/REMOVED, run `vasco spec delta-init chg-k9m2p4 req-a1b2c3`
  on a fresh draft. It adds the unique HEAD requirement's path and stamps
  the baseline. Edit the generated MODIFIED block, or change the operation
  to REMOVED and drop its body. Apply replaces or removes the matching
  block by ID in that file. Duplicate IDs, stale hashes and conflicting
  local edits require reconciliation.
- Keep integrated blocks uncommitted until close. Exact integrations are
  skipped. Without `--apply`, integrate every delta manually. A successful
  close stages package deletion. Stage the Living Specs too and commit
  with the emitted trailer.

## Choose anchors that verify the requirement

Place a bullet such as `- Verified-by: test:tests/retry.ts::stops at zero`
inside the requirement. Preflight with
`vasco spec check-anchors 'test:tests/retry.ts::stops at zero' 'check:verify'`.

| Language | Anchor example | Declaration to name |
|---|---|---|
| JavaScript / TypeScript | `test:tests/retry.ts::stops at zero` | Literal label of a direct test or it call |
| Rust | `test:src/lib.rs::stops_at_zero` | Enabled test function |
| Go | `test:retry_test.go::TestStopsAtZero` | Top-level Test function in a _test.go file |
| Python | `test:test_retry.py::RetryTests::test_zero` | Test method or standalone test_ function |
| Swift | `test:Tests/RetryTests.swift::stopsAtZero` | @Test function or XCTest test method |

For parameterized cases use a discoverable declaration, such as the Python
function before pytest adds case suffixes. Runtime labels, Go subtests and
JS test.each rows have no independent declaration. Use a named wrapper test
or `check:verify` for a root justfile recipe or package.json script that
runs the cases. Use the recipe name alone, without arguments.

Resolution checks a declaration or recipe name. It cannot establish that
a test runs or that its assertions cover the rule. Read the assertions,
run the suite and confirm the relevant failure would be caught.

## Sources

- [Anthropic — Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- [OpenAI — Harness engineering](https://openai.com/index/harness-engineering/)
- [Evaluating AGENTS.md (arXiv:2602.11988v3)](https://arxiv.org/abs/2602.11988v3)
- [Vercel — AGENTS.md evaluation](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals)
- [Easy Approach to Requirements Syntax (EARS)](https://research.manchester.ac.uk/en/publications/easy-approach-to-requirements-syntax-ears/)
