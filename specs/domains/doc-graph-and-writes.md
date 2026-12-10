# Document graph and safe writes

The document layer follows the
[parser isolation decision](../decisions/adr-tgtp0w-docgraph-spec-parser-isolation.md).

### req-tsq94e: Live read-only graph boundary

Build the document graph in memory, with directory fallback limited to read-only exploration.

- **Git worktree:** keep the existing snapshot of regular tracked and non-ignored untracked files.
  The Spec Set remains the union of Living Spec paths under HEAD and working-tree configs plus
  active change paths; unborn repositories work without spec init.
- **No Git repository:** reuse `loadDocDirectory` at the selected directory, recursively enumerating
  regular files and excluding `.git` entries. Use the working config/defaults and active change paths
  for the Spec Set; do not invent HEAD evidence or apply Git tracking/ignore rules.
- **Failure boundary:** absence of a repository permits fallback; an invalid directory or failed
  inspection of an identified Git repository must still produce an operational diagnostic.
  Never mask a Git read failure by silently changing enumeration modes.
- **Both modes:** skip symlinked files/directories (including ancestors below the root), non-files and
  deleted paths. `specs/README.md` is navigation, never normative content.
  Do not write an index, cache or repository or execute metadata.
  Explore without workspace registration or spec init and retain useful results with incomplete spec metadata.

- Verified-by: `test:tests/doc-cli.test.ts::Git enumeration includes non-ignored untracked and tracked Markdown, skips symlinks/deletions, and makes no writes`
- Verified-by: `test:tests/doc-cli.test.ts::pure docs in an unborn repository work without spec init, and spec index/eval-bundle remain isolated`
- Verified-by: `test:tests/doc-graph.test.ts::dynamic Spec Set is the union of HEAD, working config and change paths, excluding the map`
- Verified-by: `test:tests/doc-cli.test.ts::directory enumeration skips symlinks, nested .git entries, special files and deletions without writes`
- Verified-by: `test:tests/doc-cli.test.ts::Git-less exploration uses working spec metadata only and keeps incomplete packages inspectable`
- Verified-by: `test:tests/doc-cli.test.ts::invalid and inaccessible selected roots fail before Git or directory enumeration`
- Verified-by: `test:tests/doc-cli.test.ts::both exploration modes report unreadable Markdown instead of returning a partial graph`
- Verified-by: `test:tests/doc-cli.test.ts::failed root discovery and snapshot reads of identified Git worktrees never fall back`
- Verified-by: `test:tests/doc-graph.test.ts::without HEAD evidence the Spec Set uses the working config and respects its templates`
- Verified-by: `test:tests/examples.test.ts::wrapped distribution discovers and navigates its Git-less conventions tree`

### req-a4bjq2: Independent document scanner

Scan Markdown independently, preserving one-based source ranges and original destination offsets.

- **Structure:** initial YAML frontmatter (scalar and string-list fields), heading hierarchies,
  GitHub-style slugs with duplicate suffixes and explicit HTML anchors.
- **Navigation:** inline/reference links (including escaped/encoded links) and managed index markers.
- Recognize literal blocks; do not treat code or literal HTML examples as real headings, links or managed markers.

- Verified-by: `test:tests/doc-scanner.test.ts::line-1 YAML frontmatter has exact spans, scalar values and string lists`
- Verified-by: `test:tests/doc-scanner.test.ts::section hierarchy and GitHub slugs retain Unicode/underscores, strip formatting and deduplicate`
- Verified-by: `test:tests/doc-scanner.test.ts::inline and forward reference links handle titles, nested/escaped parentheses, angles, percent decoding and source lines`
- Verified-by: `test:tests/doc-scanner.test.ts::balanced inline backtick spans of any length suppress links/anchors even across lines`
- Verified-by: `test:tests/doc-scanner.test.ts::explicit HTML anchors and managed marker spans, but not literal imitations`

### req-z6meh8: Outline, exact targets and normative spans

Outline reports headings and normative blocks, using the frozen spec parser for requirement/delta spans, aliases and anchors.

- **Show targets:** whole documents, heading/HTML anchors, inclusive one-based line ranges, requirement IDs/aliases,
  ADR prefixes and active change IDs. Return the original Markdown slice unless `--span-only` is requested.
- Resolve real paths before symbols; missing or ambiguous targets fail explicitly (diagnostic or conflict JSON envelope, exit 1).
- Existing requirements take precedence over MODIFIED/REMOVED references and an exactly integrated single addition,
  not over competing declarations.

- Verified-by: `test:tests/doc-graph.test.ts::outline and show use the frozen RequirementBlock ranges, not heading section ranges`
- Verified-by: `test:tests/doc-cli.test.ts::outline and show resolve every supported target with exact Markdown and frozen requirement spans`
- Verified-by: `test:tests/doc-graph.test.ts::missing or conflicting symbols are explicit, never last-writer-wins`

### req-w9a3g7: Scoped document search

Search parsed titles, headings, frontmatter, body and requirement text, not literal code/HTML blocks.

- Support composable scope, kind, status, area (any listed area) and region filters.
- Use case-insensitive text matching; rank exact IDs/aliases ahead of mentions.
- Default status is current, or draft for active change documents.
- Unverified means no declared verification anchor, not a failed test or invalid anchor.

- Verified-by: `test:tests/doc-graph.test.ts::find ranks exact IDs/aliases ahead of mentions; all filters compose`
- Verified-by: `test:tests/doc-graph.test.ts::find searches scoped AST text rather than raw Markdown, including requirement bodies`
- Verified-by: `test:tests/doc-cli.test.ts::find supports every filter, area lists, ranking and code exclusion`

### req-3pytnp: Structural references

Refs reports incoming real Markdown links, relevant active change deltas, metadata targets/refs,
verification anchors and covered areas.

- Whole-file targets include all incoming links; section targets include fragments within the selected span.
- Source and test files can be reference targets.
- Associate file-hinted test/story anchors with their paths, without guessing paths from unqualified identities or treating mentions as links.

- Verified-by: `test:tests/doc-graph.test.ts::refs group real Markdown, active deltas, metadata and verification edges`
- Verified-by: `test:tests/doc-cli.test.ts::refs groups only real Markdown and spec edges for symbols, documents, headings and source paths`

### req-hkmnd5: Full unified check, scoped reporting only

Check spec, doc, index and fmt by default; allow a declared subset.
The spec sub-check includes workspace validation/parity when vasco.config.ts exists.

- Evaluate complete graphs even with `--changed`, then retain diagnostics for changed/untracked/deleted paths,
  direct incoming links and evidence/target edges, and ancestor indexes on old or current navigation chains.
- With `--base` also include committed branch changes from the merge base. Retain repository-level diagnostics and all advisories.
- CI uses the full gate as specified in [Product scope](../architecture/product-scope.md).

- Verified-by: `test:tests/unified-check.test.ts::full check shares graph traversal, resolves local paths and anchors, and is read-only`
- Verified-by: `test:tests/unified-check.test.ts::includes direct incoming links and index ancestors, not unrelated errors`
- Verified-by: `test:tests/unified-check.test.ts::base includes committed branch changes and former index chains for deleted pages`
- Verified-by: `test:tests/unified-check.test.ts::full spec graph catches a changed requirement's collision with an unchanged spec`
- Verified-by: `test:tests/unified-check.test.ts::repo-level missing root, spec config and workspace validation survive a clean changed scope`

### req-ddbc2v: Document hygiene checks

Validate local links and images against the repository snapshot; do not fetch external links.

- Validate local paths (including repo-root-relative), headings, explicit anchors and one-based line ranges;
  report missing/escaping targets, broken fragments, unclosed fences and machine paths/local file URLs.
- Require nonempty description frontmatter for non-spec docs/ pages (warning, error under full strict).
- Current inert docRules.allowHostPaths globs match the owning repo-relative document path; suppress only
  DOC_HOST_PATH (text and URL findings), never other checks. Absent/empty rules exempt nothing.
- Keep document diagnostics out of spec evaluation.

- Verified-by: `test:tests/unified-check.test.ts::doc check reports broken local links, malformed fragments, leaked paths and unclosed fences`
- Verified-by: `test:tests/unified-check.test.ts::missing descriptions warn by default and become errors only under strict`
- Verified-by: `test:tests/unified-check.test.ts::docRules suppress only host findings on matching documents`

### req-q8g13r: Navigation reachability and status

Require docs/INDEX.md with type: docs_index unless it is in the Spec Set, where ordinary metadata checks do not apply.

- Use valid non-image Markdown edges to cover docs/ and reject stale index links.
- Do not classify draft or historical ordinary docs as Reading order or Normative.
- Paired managed markers in specs/README.md opt into durable Living Spec/ADR reachability, including transitional paths, not active change contents.
- Index and AGENTS.md line counts over 150 are advisories.

- Verified-by: `test:tests/unified-check.test.ts::reachability is transitive, requires actual links, and rejects stale/misclassified index entries`
- Verified-by: `test:tests/unified-check.test.ts::spec map opts into durable Spec Set reachability only with paired auto-index markers`
- Verified-by: `test:tests/unified-check.test.ts::budget and Spec Set whitespace advisories never acquire a severity or fail strict`
- Verified-by: `check:docs-index-check`

### req-spswrc: Formatting without changing spec meaning

Check four-step whitespace normalization (req-hx99pe) in ordinary docs/ pages and the spec map.

- For Spec Set text differences report advisories, even under strict.
- Exclude binary evidence and zero-byte regular .gitkeep files (SPEC_WHITESPACE / DOC_WHITESPACE);
  other empty text and nonempty placeholders retain existing normalization rules.
- Validate canonical change spec.ts by inert semantic round-trip, not raw layout or external formatter.

- Verified-by: `test:tests/unified-check.test.ts::fmt excludes the HEAD/current dynamic Spec Set, validates inert metadata, and checks the map`
- Verified-by: `test:tests/unified-check.test.ts::init placeholders are clean but nonempty placeholders and empty documents still get whitespace findings`

### req-fjx7xw: Managed index regeneration

Fix may rebuild the single unambiguous top-level managed marker block in an opted-in index, preserving bytes outside it.

- Catalog durable pages deterministically, grouping by category or directory.
- Use title/heading/basename plus optional description metadata.
- Do not generate active change listings, requirements, digests, approvals or execution counts;
  do not overwrite markerless or ambiguous indexes.

- Verified-by: `test:tests/doc-write.test.ts::dry run and index-only refresh preserve bytes outside markers, group metadata and never catalog active changes`
- Verified-by: `test:tests/doc-write.test.ts::markerless, literal and ambiguous markers do not authorize replacing unrelated prose`

### req-arn4pe: Digest-safe, best-effort fix

Fix defaults to index and safe whitespace edits, with optional scoped paths, subset and dry-run.

- Refuse symlinks, invalid config protection or stale snapshots.
- Skip protected specs by default; `--include-protected` permits Living Spec whitespace edits only if the ordered
  requirement IDs/hashes and all receipt-bearing package digests (even amended) remain unchanged.
- Never change packages, spec metadata or regenerate protected indexes.
- Report editorial trailer guidance for safe protected edits; independent safe files can proceed when other edits are refused.

- Verified-by: `test:tests/doc-write.test.ts::default fmt touches only ordinary docs/map; explicit opt-in preserves requirements, receipts, raw checkpoints and anchors`
- Verified-by: `test:tests/doc-write.test.ts::skip one protected file whose whitespace would change parser recognition, then apply independent safe files`
- Verified-by: `test:tests/doc-write.test.ts::unverifiable package approval skips only editorial candidates; scoped fix leaves other files alone`
- Verified-by: `test:tests/spec-core.test.ts::guard fails closed on invalid config, stale snapshots and symlink ancestors`

### req-qqcetk: Transactional ordinary document scaffold

`doc new` creates one previously absent ordinary repo-relative Markdown file, never a specs/ path or protected contract.

- Require single-line description and valid optional metadata; emit safely quoted data, one H1 and current status by default.
- Refresh the nearest marker-enabled docs index when present; refuse unsafe/protected indexes and do not create missing ones.
- The page and index update are one snapshot-checked transaction; dry-run writes neither.

- Verified-by: `test:tests/doc-write.test.ts::dry run and atomic nearest-index scaffold; use quoted YAML data, a single H1 and default current status`
- Verified-by: `test:tests/doc-write.test.ts::refuses registered paths under either config, all specs paths, existing files and traversal`
- Verified-by: `test:tests/doc-write.test.ts::protected nearest index (including HEAD-only) or symlink refuses the entire transaction`

### req-4amc68: Non-spec document move scope

`doc mv` accepts distinct clean Markdown paths: a case-exact existing regular Git source file
and an absent destination with safe ancestry and no index collision.

- Refuse either endpoint in specs/ or the HEAD/current Spec Set, and nonmerged source entries.
- Refuse active change targets or refs naming the source; include actual active packages even when ignored.
- Refuse symlinks pointing to the source (including tracked missing links and chains); do not follow or rewrite unrelated symlinks.

- Verified-by: `test:tests/doc-mv.test.ts::refuse endpoints in HEAD/worktree Spec Set or any specs/ path, missing, wrong case, existing, directories, traversal and same path`
- Verified-by: `test:tests/doc-mv.test.ts::active change targets and path-valued refs (invalid under the frozen contract) fail closed, even for ignored packages`
- Verified-by: `test:tests/doc-mv.test.ts::report every pointing symlink, including tracked deleted blobs, worktree chains and dangling targets`

### req-sjkdag: Surgical navigation updates on move

Rebase parsed inbound links and the moved document's relative/self links by changing only destination path tokens.

- Keep labels, titles, queries, fragments, literal examples, BOM and line endings.
- Refresh affected marker-enabled ancestor indexes.
- Only kinds.*.template path tokens may change in inert spec config; prove the resulting config is otherwise equivalent.
- Report unrewritten literal mentions instead of rewriting arbitrary source, comments or non-template metadata fields.

- Verified-by: `test:tests/doc-mv.test.ts::tracked move with exact dry-run digest, self-relative links, both ancestor indexes, and clean full check`
- Verified-by: `test:tests/doc-mv.test.ts::surgical original offsets in heading/list/quote/multiline/reference links, with BOM/CRLF and literal lookalikes`
- Verified-by: `test:tests/doc-mv.test.ts::only kinds.*.template tokens change; report literal app source, comments and non-template contract fields`

### req-gpc4bm: Move preserves normative and approved content

Refuse all inbound links in Living Spec requirement blocks or any receipt-bearing change package,
including Amended packages and ignored Markdown evidence; report uses and definitions.

- Refuse affected protected indexes.
- Allow Draft Markdown and non-normative Living Spec prose navigation edits only under the move-specific guard,
  preserving requirement hashes, approval digests and other metadata.
- Emit an editorial trailer hint for Living Spec edits.

- Verified-by: `test:tests/doc-mv.test.ts::all Approved/Amended and frozen RequirementBlock link locations are reported, including reference uses and definitions`
- Verified-by: `test:tests/doc-mv.test.ts::Draft navigation and Living Spec prose are allowed, with editorial hint, unchanged requirement hashes and approval digests`
- Verified-by: `test:tests/doc-mv.test.ts::affected protected marker-enabled INDEX refuses the entire move even without an inbound link`

### req-mwmekh: Snapshot-bound document move transaction

Expose an exact deterministic dry-run plan_digest over content, index identities and policy snapshots,
independent of time or host paths. Reject stale supplied digests.

- Revalidate inventory, paths, config, packages, document bytes and index entries before applying and after moving.
- Use git mv for tracked sources and a filesystem rename for untracked sources; do not stage unrelated edits.
- On failure attempt to reverse the move, applied edits and created empty parent directories, including partial Git failures.
- Report rollback conflicts rather than restore the whole index or overwrite concurrent user edits.

- Verified-by: `test:tests/doc-mv.test.ts::untracked source and untracked inbound links; skip unstaged deletions and leave Git index untouched`
- Verified-by: `test:tests/doc-mv.test.ts::stale digest is rejected when bytes change, even when planned edit paths are identical`
- Verified-by: `test:tests/doc-mv.test.ts::refuse a concurrent edit after planning instead of overwriting it`
- Verified-by: `test:tests/doc-mv.test.ts::rollback a tracked move and every applied edit when git mv reports failure after changing disk and index`
- Verified-by: `test:tests/doc-mv.test.ts::rollback partial git mv (disk renamed before index commit) and an untracked rename on post-move failure`
