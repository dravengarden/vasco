---
description: Design CLI commands, structured output, and read-only document queries.
category: cli
status: current
---

# CLI conventions

Vasco ships one CLI, `vasco`, built locally into `./bin` by `just build`.
Optional plugin commands belong to their owning tools, not a second workspace
command router.

`vasco version --format=json` is the integration compatibility contract.
It reports the CLI version, build revision, runtime and features.
Pin Vasco by revision and check the required feature names before use.
See [exemplar discovery](exemplars.md) for optional
knowledge-base paths.

## Shape

- Use full top-level nouns: `project`, `worktree`, `spec`, `doc`.
- Use a positional argument for the single primary resource when possible:
  `project path <name>`, `spec history <id>`.
- Use named flags for secondary scope or behavior: `--root`, `--project`,
  `--format`, `--yes`.
- Never accept ambiguous positional identifiers.
- Destructive commands require explicit confirmation and must state what they
  do not remove.

Keep command help authoritative. State the ownership boundary; for example,
unregistering a project leaves its checkout untouched.

## Structured output

Prefer `table` for interactive use, `json` for stable programmatic interchange.
Use the supported formats listed by each command's help. Structured stdout
contains only the payload; progress goes to stderr and diagnostics use the
requested structured format or stderr. Avoid custom encodings.

## Implementation

Keep mutation and validation logic out of CLI handlers. Prefer a thin entry
point, strict static schema validation, a small Git adapter, and focused tests.
There should be one owner for each schema and lifecycle.

## Task runners

Recipes are discoverable entry points, not a second implementation language.
Use them to invoke native language tools. Move branching or reusable logic
into a tested package or project-owned script. See
[project commands](project-commands.md).

## Read-only document exploration

With `doc-graph`, `vasco doc` works from a Git repository,
even without `specs/` or workspace registration. Use `--root <dir>` for
another worktree, and `--format=json` for programmatic access (default
`human`). The graph includes Git-tracked and non-ignored untracked
Markdown regular files; it skips symlinks and does not write an index.

- `vasco doc outline <file>` lists heading levels, GitHub-style slugs and
  inclusive one-based section spans, plus normative requirement spans.
- `vasco doc show <target> [--span-only]` resolves a repo-relative path,
  heading/HTML anchor (`path#slug`), line range (`path#L10-L20`),
  requirement ID/legacy alias, ADR prefix or active change ID. The
  Markdown slice preserves the original line endings. Empty files have
  zero lines. Missing or conflicting targets exit 1 with JSON
  `error_class` of `diagnostic` or `conflict` respectively. Use an exact
  path and line range to disambiguate. Existing requirements take
  precedence over MODIFIED/REMOVED references to them, not over duplicate
  declarations.
- `vasco doc find` lists documents; use `--text=<substring>` to search
  document and requirement text, with exact IDs/aliases first. Filter by
  `--scope=all|specs|docs`, `--kind=living|adr|change|doc`,
  `--area=a,b` (any listed area), or
  `--status=draft|current|deprecated|historical`. Frontmatter may supply
  status, description and areas; unmarked documents default to current
  (active change documents default to draft). The Spec Set is the union
  of Living Spec paths under HEAD and working-tree configs, plus
  `specs/changes/**`, excluding `specs/README.md`. Use
  `--in=headings|requirements|frontmatter|body` to restrict the search;
  literal code/HTML blocks are not searchable prose. `--unverified`
  selects normative blocks with no declared verification anchors; it does
  not run tests or assert that existing anchors are valid.
- `vasco doc refs <target>` lists incoming Markdown links, active deltas,
  change metadata targets/refs, verification anchors and covered areas.
  A code/test path can be a target too: file-hinted test/story anchors
  reference that path; unqualified identities belong to the spec anchor
  validator. Links to sections include anchored references within the
  section, while whole-file references include all links to that file.

Requirement spans and verification anchors always come from the same
normative parser as `vasco spec`, not the doc heading outline. Document
search is not spec validation: broken ordinary doc links, frontmatter,
or auto-index markers do not affect `spec index`, `spec eval-bundle`,
or the spec lifecycle.

## Inventory documents with jq

`--scope` selects a logical set. `specs` covers the Spec Set, including
configured transitional paths. `docs` covers other Markdown, including
root guides and specs/README.md. Use `all` and filter `.file` for a literal
directory prefix. JSON is an object with a `.matches` array of locations.

```sh
vasco doc find --scope=docs --format=json | jq -r '.matches[] | [.file, .title, .status] | @tsv'
vasco doc find --scope=all --format=json | jq -r '.matches[].file | select(startswith("docs/"))' | sort -u
vasco doc find --scope=specs --in=requirements --format=json | jq -r '.matches[] | [.id, .file, .startLine, .anchorCount] | @tsv'
```
