---
description: Maintain reachable documentation indexes and use the full read-only repository check.
category: documentation
status: current
---

# Documentation index convention

Every Vasco-owned documentation tree has one canonical navigation entry:
`docs/INDEX.md`. The index is a review surface for both people and agents; it
is not a second copy of the documentation.

## Scope

This convention applies to:

- the Vasco product `docs/` tree;
- a workspace's owned `docs/` tree;
- a registered project's `projects/<name>/docs/` tree when that checkout is
  present;
- optional instance docs trees (for example host or machine docs) when a
  workspace opts into the same INDEX contract.

Generated build output, dependency/vendor documentation, caches, and arbitrary
documentation directories nested inside a dependency are not Vasco-owned
documentation roots. Project documentation remains owned by the project; the
Vasco checker only enforces the shared shape and link coverage.

## Canonical shape

The file name is exactly `INDEX.md` and the file starts with:

```markdown
---
type: docs_index
description: Short description of the documentation tree.
---

# Documentation index
```

After the heading, every index should provide:

1. a short scope statement identifying the audience and the current boundary;
2. a reading order or orientation path for a new reader;
3. grouped links for architecture, contracts, operations, research, decisions,
   or the categories that actually exist in that project;
4. a navigation path to every Markdown page below the `docs/` root, excluding
   the index itself.

Use relative links and descriptive labels. A link may point outside the docs
root when that is the documented ownership boundary, but every local target
must exist. Do not use an index to hide an unreviewed page: adding, moving, or
removing a Markdown page requires updating the nearest canonical index in the
same change.

Large trees may use category sections and nested `INDEX.md` pages. Coverage
is reachability, not a flat list of every file in the root index: each page
must be reachable from `docs/INDEX.md` by a chain of valid Markdown links.
A category index is a normal Markdown page linked from its parent index.
Links through other pages also count; cycles do not replace a path from the
root. Plain filename mentions, links inside code examples, images, and
directory listings are not navigation edges.

`specs/README.md` is a navigation map, not a Living Spec or protected
contract. A paired `<!-- vasco:auto-index:start -->` and
`<!-- vasco:auto-index:end -->` in this map opts it into reachability coverage
of Spec Set Markdown pages. The Spec Set is the union of Living Spec paths
under HEAD and working-tree configurations, plus active change package
contents, excluding the map itself. Transitional Spec Set files under
`docs/` still need navigation coverage, but are not subject to ordinary
documentation frontmatter or blocking whitespace rules.

## Review contract

Before reviewing implementation work, an agent or person should be able to
start at `INDEX.md`, understand the current reading order, and reach every
page without guessing filenames. The index should distinguish normative
requirements, design proposals, operational runbooks, research evidence, and
historical records where those categories exist. It must not promote a draft,
shadow result, or historical note into an operational contract merely by
placing it in a Reading order or Normative section. The index check rejects
non-spec pages marked `status: draft` or `status: historical` in those sections.

## Unified check

Run `vasco check` in the repository to check the full spec and documentation
graphs without modifying files or running repository code.

- `--only=spec,doc,index,fmt` selects a comma-separated subset of checks;
  without it all four run. The spec check also validates workspace contracts
  if `vasco.config.ts` exists. `--require-specs` makes an absent spec root
  an error; removing all files from a Git-tracked spec root is already an
  error (relative to HEAD or `--base`).
- The doc check verifies local paths, Markdown heading/explicit anchors and
  one-based line ranges in text files. It rejects leaked machine-specific
  paths and unclosed code fences. Non-spec pages under `docs/` need a
  description in frontmatter (a warning by default).
- The index check verifies reachability, index metadata, stale links, and
  status classification. The fmt check verifies no BOM, LF-only line endings,
  no trailing spaces/tabs, and one final LF in non-spec documentation under
  `docs/` and the spec map. Change metadata (`spec.ts`) is validated as an
  inert contract, not compared to bytes produced by a particular formatter.
- `--strict` makes warnings errors. Index pages and `AGENTS.md` over 150
  lines, whitespace differences in Spec Set files, and skipped unreadable
  anchor evidence appear in the separate JSON `advisories` array; they
  never block, even in strict mode.
- `--changed` is for local triage only. It evaluates the full graphs, then
  filters file-scoped diagnostics to working-tree changes vs HEAD
  (including untracked files), direct links to changed/deleted paths, and
  indexes on the navigation chains of changed/deleted pages. `--base <ref>`
  also includes branch changes since the merge base. Repository-level
  findings and non-blocking advisories are retained.

**CI gates must run full `vasco check`, never `--changed`.**
`just docs-index-check` is the product's index-specific gate and works in a
Git checkout or a Git-less source snapshot.

Use `vasco spec check-anchors <anchor...> --format=json` before writing
`Verified-by` entries. Quote test names containing spaces or `::` in the
shell; only the first `::` after a known source-file extension introduces
a file hint. Python supports `test:tests/test_behavior.py::TestBehavior::test_read`;
parametrized runner IDs with `[case]` brackets are unsupported (use the
declared function/method name). Swift supports `@Test` and `func test*`
declarations. Explicit skip/disabled decorators are not evidence. The
pre-check resolves declarations, not test results, and never executes tests
or applies anchor relocation suggestions.

## Runtime boundary

Use the same tracked index and check command across coding agents. No
runtime-specific policy copy or persistence of live task, transcript, memory,
review, or worktree state is necessary.
