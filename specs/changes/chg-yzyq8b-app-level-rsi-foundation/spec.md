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
2. **Deterministic metrics only.** A ratchet metric is a value derived from
   the committed tree alone: the same tree yields the same value on any host.
   Wall-clock time, throughput, memory and other host-dependent measures are
   out of scope.
3. **Vasco owns comparison, not measurement of foreign code.** Vasco computes
   built-in metrics over assets it already understands (Living Specs,
   documents, agent-facing guidance). A project-owned command may produce
   other metric values as structured JSON; Vasco owns the baseline, the
   comparison and the relaxation rule, never the build or the tool that
   measures project code.
4. **Monotonic baselines.** Baselines live in Git. A regression past the
   baseline fails the gate. An improvement may tighten the baseline in an
   ordinary commit. Relaxing a baseline requires an explicit human-approved
   record in the same commit that names the ratchet and the reason; the
   record format is fixed by the implementing child change.
5. **Gate guidance before it accumulates.** Agent-facing guidance (entry
   instruction files, skills, conventions) is a ratcheted asset: size budgets,
   valid links and index reachability, and detection of text duplicated across
   assets run before commit. Vasco does not claim to measure whether guidance
   improves agent behavior.
6. **Orchestrators run the loops.** Agent runtimes and orchestrators decide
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
   comparison in `vasco check`, tightening command and relaxation record.
2. `doc-graph` + `plugins`: built-in guidance metrics (size budgets,
   duplicate-text detection) wired into ratchets; update the knowledge
   evolution convention to reference them.
3. `examples`: a verified example that ratchets a project-owned count metric,
   modelled on file-size and dependency-cycle baselines.

## Migration / Compatibility

Purely additive: repositories without ratchet declarations see no change.
Single-contract cleanup of historical layers is handled by `chg-fsj9dy`.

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
Each ratchet names a deterministic metric derived only from the committed
tree, its improvement direction and a Git-tracked baseline. Vasco computes
built-in metrics for the assets it owns and reads other metric values from
project-owned commands as structured JSON, without running builds itself.
`vasco check` fails when a metric regresses past its baseline. Improvements
may tighten a baseline in an ordinary commit; relaxing one requires an
explicit human-approved record in the same commit naming the ratchet and the
reason. Host-dependent measures such as wall-clock time are not ratchet
metrics.

- Verified-by: `manual:bind to the ratchet comparison, tightening and relaxation tests of the first child change before close`

### ADDED req-px86dk (LR-8): Agent-guidance gates

Agent-facing guidance registered with Vasco (entry instruction files, skills
and conventions) is gated before commit by deterministic checks: size budgets
expressed as ratchets, valid links and index reachability, and detection of
text duplicated across guidance assets. Vasco reports these as ordinary
check diagnostics with repair guidance and makes no claim about guidance
effectiveness on agent behavior.

- Verified-by: `manual:bind to the guidance budget and duplicate-detection tests of the second child change before close`

## Verification

- Verified-by: `check:verify`
