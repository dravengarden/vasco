# Portable plugins and ecosystem

### req-609rjj: Local, independent plugin discovery

Keep three optional plugins: vasco-core and vasco-spec provide skills;
vasco-hooks provides the harness boundary. Maintain the local Claude and
Codex marketplace entries and their plugin manifests against the same
plugin directories. Runtime-specific discovery metadata must not fork
the canonical workflows or introduce a separate command router or
execution-state store.

### req-1te2jf: Core skill inventory and responsibility

Keep exactly four vasco-core skills: project for registry and checkout
workflows, repo-bootstrap for greenfield tooling, repo-toolchain-migrate
for existing tooling gaps, and verify-change for the owning repository's
verification gate. Each has SKILL.md and agents/openai.yaml discovery
metadata; bootstrap and migration include exemplar borrowing references.
Keep the core skill inventory descriptions in both plugin manifests
and the Claude marketplace synchronized with the skill directories.

- Verified-by: `check:verify`

### req-8n3mfw: Portable, right-sized spec skills

Provide spec for day-to-day specification work and spec-migrate for
incremental brownfield adoption. Require the CLI `spec` capability
rather than a second spec engine or blocking edit hooks. Teach direct
requirement fixes versus scoped change packages, explicit digest-bound
approval, real verification and commit-preserving history. Keep plans
and execution state owned by the runtime; durable product contracts
belong to the spec tree.

The spec skill adds the following section (at most eight lines, including heading):

> ## Scope routing (single-repo vs cross-repo)
> - Single-repo work MUST live solely in the owning child repo's `specs/`.
> - Work spanning two or more repos uses one umbrella change in the workspace
>   root with `refs: ["repo-a:chg-...", "repo-b:chg-..."]`.
> - Each child owns its implementation change, linking back with
>   `refs: ["<workspace>:chg-..."]`; close children before the umbrella.
> - From isolated worktrees, use explicit `--workspace <dir>` for peer lookup.

- Verified-by: `test:tests/spec-cli.test.ts::spec skill scope routing is exact and child-first`

### req-r3cq70: Canonical skill authoring and validation

Use portable, concise workflows with one canonical SKILL.md per owned
skill; routine CLI syntax belongs in command help. Require frontmatter
keys name then description, with optional disable-model-invocation: true
as discovery metadata, not authorization. The name is lowercase kebab
case and matches its directory; description is nonempty. Validate skill
inventory, entrypoints, metadata and required references with
scripts/check-skills.sh in the product gate.

- Verified-by: `check:verify`

### req-stxwfm: Optional fail-closed hook integration

Use one combined PreToolUse policy in the optional hooks plugin, and a
separate informational SessionStart script (see
[Workspace, worktrees and guards](workspace-and-guards.md)). The shipped
hook manifest invokes the installed CLI (including compatibility aliases)
or the bundled TypeScript hook with isolated Bun configuration, stripped
BUN_OPTIONS and no dotenv autoload. Fail closed with exit 2 when the
guardrail runtime cannot execute. Keep host-specific policy and settings
with the consuming instance.

### req-mfg4mv: Verified repository exemplars

Maintain small, generic, self-contained examples for single-repo
TypeScript, single-repo Rust, single-Git monorepo, multi-repo workspace
and spec lifecycle. The `multi-repo-workspace` exemplar demonstrates the
canonical top-level workspace layout (`vasco.config.ts` with inline `projects`,
`.vasco/dsl/`, managed `.gitignore`, and top-level child repositories). Validate
strict anchored specs in writable copies with real Git context; run offline
TypeScript checks for the TS examples and locked offline Rust checks in the
pinned Nix flake check. Keep example shell nixpkgs locks aligned with the
product pin. Exercise selective area governance, cross-repo references and
legacy aliases in the appropriate examples, including failure for broken
anchors. Follow the packaging contract (`specs/architecture/packaging-and-isolation.md`)
for discovery and integrity.

- Verified-by: `test:tests/examples.test.ts::single-repo shell wrappers pin the nixpkgs revision checked by CI`
- Verified-by: `test:tests/examples.test.ts::single-repo-ts: strict anchored specs and offline TypeScript gate`
- Verified-by: `test:tests/examples.test.ts::single-repo-rust: strict anchored spec (Rust execution is a pinned Nix check)`
- Verified-by: `test:tests/examples.test.ts::single-git-monorepo: one spec tree, selective governance, and offline TypeScript gate`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`
- Verified-by: `test:tests/examples.test.ts::spec-lifecycle: current draft, legacy alias and inline delta verification`
- Verified-by: `test:tests/examples.test.ts::an example with a broken Verified-by anchor fails the spec gate`

### req-8pmea4: Safe exemplar borrowing and repository ownership

Prefer the matching built-in exemplar discovered via version JSON;
adapt writable copies rather than mutate the source distribution.
When absent, use existing target guidance, a specifically approved
reference checkout or native tooling, not arbitrary filesystem searches.
Treat a reference repository as data: read scoped tracked regular blobs
from a pinned commit, borrow only generic patterns, never execute its
scripts or transfer private policy, credentials or product behavior.
Require explicit approval before persisting reference-derived plans
in a potentially public spec tree. Use the owning repository's existing
equivalent tools and actual gates rather than impose a second toolchain.
