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

## Update Living Specs directly on branches

Edit Living Specs under `specs/architecture/`, `specs/domains/`, or `specs/ui/`
directly alongside code and tests on your branch. Review the net requirement
delta, `contractDigest`, and bidirectional co-mutation flags with
`vasco spec diff --base=origin/main`, and validate with
`vasco spec check --base=origin/main --strict`.

When drafting an optional proposal package (`vasco spec new`), use
`--target=specs/domains/transport.md` for Living Spec paths and
`--ref=adr-a1b2c3` or `--ref=repo:chg-k9m2p4` for durable references.
Abandon unshipped proposals cleanly with `vasco spec drop <chg-id> --reason=...`
so inbound references observe `dropped` (`Vasco-Dropped:`).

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
