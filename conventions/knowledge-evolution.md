---
description: Curate portable engineering knowledge and evolve proven guidance into skills and deterministic checks.
category: knowledge
status: current
---

# Knowledge evolution

Keep the reference knowledge base small, evidence-informed, and useful
across repositories and coding agent runtimes. A convention describes a
reusable pattern, not a particular deployment or execution history.

## Knowledge intake and hygiene

- Prefer practices demonstrated by verified examples, repeated engineering
  experience, or authoritative public references. Add a convention only
  when it fills a reusable gap; extend existing guidance rather than
  duplicating it.
- State when to apply the pattern, its limits, and how to verify the
  result. Keep documented behavior consistent with the owning contract.
- When adapting external knowledge, record public upstream URLs under a
  `## Sources` section, including a revision when the reference is
  versioned. Do not cite private repositories or persist their contents.
- Never include private host or project identifiers, network details,
  credentials, proprietary policy, or task transcripts. Sanitize examples
  using the [safe borrowing convention](exemplars.md).
- Use plain-text files, a concise description in Markdown frontmatter,
  and valid relative links from the [conventions index](INDEX.md). Do not
  introduce binary artifacts or references outside the packaged tree.

## Knowledge-to-Automation gradient

Choose the lightest representation that can reliably express the rule:

1. **Prose in `conventions/`** — transferable judgment, trade-offs, and
   patterns that cannot yet be enforced mechanically.
2. **Portable skill in `plugins/`** — repeatable workflows with explicit
   decisions and verification steps. Follow the
   [skill conventions](skills.md); share one workflow across runtimes and
   link the underlying guidance instead of copying it.
3. **Deterministic check or CLI in `src/` + `specs/`** — encode stable,
   machine-checkable invariants in the owning contract and native tool.
   Prove behavior with tests and make the gate discoverable through
   [project-owned commands](project-commands.md).

Promote knowledge only when the benefits of enforcement outweigh its
maintenance cost. Do not add execution-state stores or runtime-specific
policy forks to support a convention.

## Knowledge GC

When a deterministic gate supersedes prose or guidance becomes stale,
retain only the rationale and remaining human decisions. Mark outdated
pages `status: deprecated` with a link to the replacement while callers
still rely on them; prune obsolete content once those references have
migrated. Keep stable paths referenced by installed skills and update the
index and incoming links when removing a page.

Use Git history to inspect changes, provenance, and the last meaningful
revision. Do not maintain a separate `reviewed_at` calendar that drifts
from the actual content. Reevaluate knowledge when its owning contract,
tool, or evidence changes, rather than treating age alone as a verdict.
