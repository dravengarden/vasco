# Human-directed improvement: objectives, ratchets and guidance gates

## Context

Vasco's next major goal is human-directed, app- and harness-level recursive
self-improvement (RSI): each iteration on a repository should leave it at
least as good as before against goals that humans define, such as structure,
spec integrity, performance and development efficiency.

Recent work on self-improving agent harnesses supports the substance of this
goal but not all of its machinery:

- Keep-or-revert loops (the autoresearch "ratchet") work when the metric is
  fixed, cheap, deterministic and outside the agent's write access; their
  main failure is metric gaming.
- Propose/probe/compose harness evolution (Harness²) and behavior-aware
  verification (HarnessLens) improve agents on benchmark task sets, but need
  trajectories, task suites and many rollouts. That is orchestrator work.
- Ungated skill accumulation degrades agents past a critical pool size, and
  post-hoc rollback does not recover the loss (arXiv 2608.05810). Gating
  before a guidance asset is committed matters more than cleanup after.

Vasco already owns the repository-side pieces this needs: Living Specs,
deterministic gates, the knowledge-to-automation gradient and knowledge GC.
A downstream repository has also shown that count-based structure ratchets
(file and function size limits, module dependency-cycle baselines) hold
quality steady under heavy agent authorship. What is missing is a portable,
declarative contract for such ratchets and for agent-facing guidance budgets.

## Options & Trade-offs

1. **Positioning only:** rename the goal without new mechanisms. Cheap, but
   the monotonic-improvement promise stays unenforced.
2. **Full harness-evolution substrate:** add an outer-loop signal interface,
   behavior-aware verification and timing benchmarks. Needs evaluation task
   suites and rollouts that single repositories do not have, overlaps
   orchestrators, and timing metrics are noisy on shared hosts, so they would
   produce false failures that push people to relax gates.
3. **Deterministic ratchets and guidance gates first (Recommended):** add a
   generic ratchet contract limited to deterministic metrics, and budget and
   hygiene gates for agent-facing guidance. Defer everything that needs
   rollouts or timing until a real consumer requires it.

## Decision & Invariants

1. **Humans own the objectives.** The set of ratchets, their metrics and their
   direction are declared in Git-tracked Vasco DSL manifests. Agents may
   propose new ratchets through ordinary reviewed changes.
2. **Deterministic metrics over an exact snapshot.** A ratchet metric is a
   value derived only from a tree-addressed snapshot: the staged index tree
   for pre-commit verification and the commit tree in CI. Untracked files are
   never measured. The same tree yields the same value on any host;
   wall-clock time, throughput, memory and other host-dependent measures are
   out of scope.
3. **Vasco owns comparison, not measurement of foreign code.** Vasco computes
   built-in metrics over assets it already understands (Living Specs,
   documents, agent-facing guidance). For other metrics the owning project's
   gate runs its own command and writes a structured result that records the
   tree it measured. Vasco never executes project commands from the DSL: the
   DSL stays inert and evaluation stays pure. Vasco fails the check when a
   declared result is missing, malformed or bound to a different tree.
4. **Monotonic baselines with governed transitions.** Baselines and metric
   definitions live in Git. The candidate metric is compared against the
   previously accepted baseline and definition from the comparison base
   (the base revision in CI, including at merge time), not only against the
   candidate's own baseline file. Tightening a bound is ungoverned. Every
   other transition is governed: raising a bound, reversing its direction,
   narrowing the measured scope, changing the definition or removing the
   ratchet. A governed transition needs an explicit human-approved record in
   the same commit that names the ratchet, the old and new bounds and the
   digest of the new definition; the record format is fixed by the first
   child change.
5. **Opt-in guidance gates.** A repository declares agent-facing guidance
   asset groups (entry instruction files, skills, conventions) with their
   discovery roots: Markdown index reachability for documents, plugin
   manifests for skills. Size budgets for each group are ratchets. Text
   duplicated across assets is detected at normalized paragraph granularity
   above a minimum length and reported as a warning; intentionally shared
   assets are listed as reviewed exceptions. Repositories without
   declarations see no new diagnostics. Vasco does not claim to measure
   whether guidance improves agent behavior.
6. **Enforcement stays in the adopting repository's gate.** Ratchet and
   guidance checks run in `vasco check` and in the CI gate. Adopting
   repositories call them from their own pre-commit verification. The
   portable Git guards are unchanged and keep running without Bun or Vasco.
7. **Orchestrators run the loops.** Agent runtimes and orchestrators decide
   what to try and run it; Vasco provides the deterministic pass/fail
   contract they iterate against.

### Deferred, with re-entry criteria

The following stay out of scope until a concrete consumer needs them and the
manual friction-triage loop has completed at least three monthly rounds:

- a machine-readable outer-loop interface for propose/probe/verify cycles;
- behavior-aware or trajectory-based verification of guidance changes;
- timing and other host-dependent performance ratchets.

### Planned child changes

1. `dsl` + `spec-engine`/`cli`: ratchet declaration, Git baseline file,
   snapshot selection, bound external results, comparison against the base
   revision in `vasco check`, tightening command and governed-transition
   record.
2. `doc-graph` + `plugins`: guidance asset groups, size budgets and
   duplicate detection with reviewed exceptions; tests cover intentional
   shared assets (such as identical packaged skill references), accidental
   duplication and repositories without declarations; update the knowledge
   evolution convention to reference them.
3. `examples`: a verified example that ratchets a project-owned count metric,
   modelled on file-size and dependency-cycle baselines.

## Migration / Compatibility

Purely additive: repositories without ratchet or guidance declarations see no
change. Single-contract cleanup of historical layers is handled by
`chg-fsj9dy`, which lands first.

This umbrella stays on its own branch while its children land on `main`,
because each child shares areas with it and `OVERLAPPING_CHANGES` fails the
strict product gate. Start the children after `chg-fsj9dy` closes and this
branch is rebased onto `main`. After the last child, bind the real
verification anchors, obtain fresh approval of the resulting digest, commit
that checkpoint and close.

## Delta

### MODIFIED req-bz7wmb (LR-4) @ sha256:82d09c1f21f1: Focused core scope

Vasco is the repository-side substrate for human-directed improvement of
applications and their agent harnesses. It owns declarative workspace and
project registries, repository setup, Git guards, cross-repository worktree
inventory and conservative cleanup, Living Specs and Git-backed change
packages, the static DSL, document navigation and safe maintenance, and
deterministic improvement ratchets and agent-guidance gates. Portable skills,
optional hooks, generic conventions and verified examples support these
capabilities.

Leave build systems, third-layer package management, host and cloud
provisioning, deployment, agent transcript or memory synchronization, agent
evaluation runs, and improvement-loop scheduling to the owning repositories,
runtimes and orchestrators.

- Verified-by: `test:tests/cli-registry.test.ts::complete ordered command tree with explicit mutation and confirmation metadata`
- Verified-by: `test:tests/examples.test.ts::multi-repo-workspace: registry and actual child repositories resolve cross-repo refs`

### ADDED req-7k4m2p (LR-7): Human-owned monotonic ratchets

Repositories declare improvement ratchets in Git-tracked Vasco DSL manifests.
Each ratchet names a deterministic metric, its improvement direction and a
Git-tracked baseline. Metrics are measured over a tree-addressed snapshot
(the staged tree before commit, the commit tree in CI), never over untracked
files or host-dependent measures such as wall-clock time. Vasco computes
built-in metrics for the assets it owns and reads other values from
structured results that the owning project's gate produces and binds to the
measured tree; it never executes project commands from the DSL, and a
missing, malformed or mismatched result fails the check. `vasco check`
compares the candidate against the previously accepted baseline and
definition at the comparison base and fails on regression. Tightening a bound
is ungoverned; raising a bound, reversing direction, narrowing scope,
changing the definition or removing a ratchet requires an explicit
human-approved record in the same commit naming the ratchet, the old and new
bounds and the new definition digest.

- Verified-by: `manual:bind to the ratchet comparison, tightening and relaxation tests of the first child change before close`

### ADDED req-px86dk (LR-8): Agent-guidance gates

Repositories may declare agent-facing guidance asset groups (entry
instruction files, skills and conventions) with their discovery roots.
Declared groups are checked deterministically: size budgets are ratchets,
documents must be reachable from their index and skills from their plugin
manifests, and text duplicated across assets at normalized paragraph
granularity is a warning unless listed as a reviewed exception. Diagnostics
carry repair guidance. Repositories without declarations get no new
diagnostics. Adopting repositories run these checks in their own pre-commit
verification and CI gate; the portable Git guards are unchanged. Vasco makes
no claim about guidance effectiveness on agent behavior.

- Verified-by: `manual:bind to the guidance budget and duplicate-detection tests of the second child change before close`

## Verification

- Verified-by: `check:verify`
