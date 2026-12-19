# Product scope

### req-88xsnn (LR-1): Runtime and orchestrator ownership

Live conversations, plans, reviews, memories and session execution belong to
agent runtimes and external orchestrators. Vasco owns repository contracts
and Git-backed change history, not mirrors of ephemeral execution state.
The retired work-item command stays outside the product command surface.

- Verified-by: `test:tests/cli-registry.test.ts::complete ordered command tree with explicit mutation and confirmation metadata`
- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`

### req-hrmtdx (LR-2): Minimal dependencies and static safety

Keep the product free of third-party node_modules dependencies.
The self-contained TypeScript DSL parses contract data without loading
helper modules or executing user code.

- Verified-by: `test:tests/dsl.test.ts::parses valid declarative TS contract and freezes result`
- Verified-by: `test:tests/dsl.test.ts::rejects untrusted helper module path even with matching helper name`
- Verified-by: `test:tests/examples.test.ts::single-repo-ts: strict anchored specs and offline TypeScript gate`

### req-6zx22c (LR-3): Vendor-neutral enforcement first

Enforce shared policies at the Git boundary with POSIX `/bin/sh` hooks,
and through self-checking CLI commands with machine-readable contracts.
Optional harness hooks add defense in depth; they do not replace Git guards
or create runtime-specific forks of product policy.

- Verified-by: `test:tests/workspace-and-cli.test.ts::blocks primary commit, stash, and non-FF push while allowing linked worktree commits and preserving foreign hooks`
- Verified-by: `test:tests/hooks.test.ts::normalizes Grok/Claude/Codex tool envelopes in combined hook`

### req-bz7wmb (LR-4): Focused core scope

Vasco owns declarative workspace and project registries, repository setup,
Git guards, cross-repository worktree inventory and conservative cleanup,
Living Specs and Git-backed change packages, the static DSL, and document
navigation and safe maintenance. Portable skills, optional hooks, generic
conventions and verified examples support these capabilities.

Leave build systems, third-layer package management, host and cloud
provisioning, deployment, and agent transcript or memory synchronization to
the owning repositories and runtimes.

- Verified-by: `test:tests/cli-registry.test.ts::complete ordered command tree with explicit mutation and confirmation metadata`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`

### req-snf3yt (LR-5): Indexed documentation and verification gates

Every Markdown page under `docs/` must be reachable from `docs/INDEX.md`
through valid Markdown links, including transitive links. Mentions and
directory listings alone do not count. The documentation index gate shares
the reachability check used by `vasco check`, even in Git-less snapshots.

Use full `vasco check` for repository CI; `--changed` is a local reporting
filter, not a CI gate. Spec evaluation is independent of ordinary document
navigation and link defects. Warnings can block under `--strict`; advisories
are always non-blocking.

The product gate is `nix develop -c just verify` on each commit. CI and the
installed knowledge-base gate check self-contained, public examples and
conventions; their packaging contract is in
[Packaging and isolation](packaging-and-isolation.md).

- Verified-by: `test:tests/unified-check.test.ts::the index gate shares reachability in Git and Git-less source snapshots`
- Verified-by: `test:tests/unified-check.test.ts::reachability is transitive, requires actual links, and rejects stale/misclassified index entries`
- Verified-by: `test:tests/doc-cli.test.ts::ordinary doc link/heading/marker defects never change populated spec results`
- Verified-by: `test:tests/unified-check.test.ts::budget and Spec Set whitespace advisories never acquire a severity or fail strict`
- Verified-by: `check:verify`
- Verified-by: `check:docs-index-check`

### req-9v3x5n (LR-6): Single current contract

Vasco maintains one current contract across its CLI, JSON outputs, static
DSL, configuration files, environment variables, hook markers and plugin
surface. It does not keep parallel protocol generations, legacy configuration
formats, historical product aliases or frozen legacy behavior. Capability
discovery uses unversioned feature names; persisted grammar literals and
digest domains stay byte-stable so archived changes remain verifiable.
Retired selectors such as historical root environment variables and marker
files are detected without being read and fail with a diagnostic that names
the current form, so no command is silently retargeted. Breaking cleanups
land directly with their tests, packaging checks and documentation;
downstream consumers adopt them when they advance their Vasco pin.

- Verified-by: `test:tests/workspace-and-cli.test.ts::retired marker files fail closed without being read and stop the upward search`
- Verified-by: `test:tests/workspace-and-cli.test.ts::retired root environment variables fail only when the current form is unset`
- Verified-by: `test:tests/workspace-and-cli.test.ts::hooks with retired managed markers are preserved as custom hooks`
- Verified-by: `test:tests/examples.test.ts::version discovers source examples independently of cwd and rejects the retired command`
- Verified-by: `test:tests/cli-registry.test.ts::default JSON is deterministic, complete, read-only and independent of workspace discovery`
- Verified-by: `test:tests/spec-grammar.test.ts::persisted Markdown parsing and canonical hashes match the recorded grammar`
- Verified-by: `test:tests/spec-core.test.ts::readClosedArchive and specHistory read historical C^1 snapshots and reject squashed or undeleted archives`
