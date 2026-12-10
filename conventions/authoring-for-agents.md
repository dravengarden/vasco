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

## Sources

- [Anthropic — Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- [OpenAI — Harness engineering](https://openai.com/index/harness-engineering/)
- [Evaluating AGENTS.md (arXiv:2602.11988v3)](https://arxiv.org/abs/2602.11988v3)
- [Vercel — AGENTS.md evaluation](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals)
- [Easy Approach to Requirements Syntax (EARS)](https://research.manchester.ac.uk/en/publications/easy-approach-to-requirements-syntax-ears/)
