# Read-only document exploration outside Git

## Goal

Make `vasco doc find/show/outline/refs` usable on a plain document tree, notably the installed
`paths.conventions` from `vasco version --format=json` or a source snapshot without Git metadata.
Reuse `loadDocDirectory` and the existing query engine; consumers should not need a repository
just to discover and navigate documentation. Preserve Git-backed snapshots and API v3.

## Delta

### MODIFIED req-tsq94e @ sha256:d0a5a98a33a1: Live read-only graph boundary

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

### MODIFIED req-j8r6bx @ sha256:0c76b3422178: Preserve compatibility dispatch semantics

Extract global root flags before command parsing; the last occurrence wins.
Preserve root help and version aliases, including their existing handling of trailing arguments.

- Keep frozen legacy help/parser policies explicit in the registry (including ignored trailing arguments
  for project sync-index and the hook command's distinct help precedence and argument errors).
- **Read-only doc root:** for `doc find`, `doc show`, `doc outline` and `doc refs`, resolve `--root`
  (or cwd) to the owning Git root when present; otherwise use the selected directory itself.
  Interpret relative targets and report file paths relative to that root.
- **Compatibility:** both modes use the same filters, symbol resolution, exact Markdown slices,
  line spans, human/JSON output shapes and exit meanings (0 success, 1 missing/conflict/operational
  failure, 2 invalid invocation). Keep the four existing leaves and API version 3.
- **Scope:** no new top-level command, workspace registration or write path. Do not broaden root
  requirements for spec lifecycle, check, fix, doc new/mv or other commands.

- Verified-by: `test:tests/cli-registry.test.ts::legacy help, root extraction and parser precedence remain explicit`

## Verification

- **Git-less queries (`tests/doc-cli.test.ts`):** build a plain tree with nested Markdown, descriptions/statuses,
  heading/HTML anchors, reference links and Living Specs. Exercise all four queries both from cwd
  and via `--root` from outside. Check composed find filters/ranking, exact show text and span-only
  output, outline hierarchy/normative spans, incoming refs and directory-relative paths. Compare
  human/JSON result shapes and missing/ambiguous target and invalid-argument exits with Git fixtures.
- **Directory and failure boundary:** exclude symlinked files/directories, nested `.git` entries and
  non-files; verify no files, index or repository are written. Test missing/non-directory/inaccessible
  roots and failed inspection of an identified repository; neither failure may become a directory
  fallback. Test useful exploration of a tree with incomplete spec metadata.
- **Git regression:** retain tracked and non-ignored untracked visibility, ignored untracked exclusion,
  repository-root resolution from subdirectories and unborn worktree support in `tests/doc-cli.test.ts`.
  Retain HEAD/current Spec Set union, normative span and parser-isolation tests in `tests/doc-graph.test.ts`.
- **Distribution (`tests/examples.test.ts`):** navigate a copied Git-less conventions tree in the wrapped
  distribution layout. Discover the directory from `paths.conventions`, then run find, show, outline
  and refs against its INDEX.md and linked pages without access to the source repository.
- **Compatibility:** assert schema/registry and version API 3 remain unchanged, and Git-only check,
  fix, doc mutations and spec lifecycle do not acquire directory fallback. Keep pure eval-bundle
  and all frozen CLI/wire/parser/digest/anchor tests passing.
- **Gates:** `nix develop -c just verify`, the strict full range self-check, `nix flake check`,
  `nix build .#default --no-link` and `nix build .#standalone --no-link`.
