---
name: repo-bootstrap
description: Interactively plan and scaffold the engineering toolchain for a new single Git repository or monorepo, including dev shell, checks, tests, guidance, and optional specs.
---

# Bootstrap a repository

Use for greenfield repository engineering. Do not mutate the workspace
registry or create stable checkouts; hand registration off to `/project`.
Use `repo-toolchain-migrate` for established code and tools, and
`spec-migrate` for migration of existing documentation.

## 1. Bounded interview

Inspect the intended target and any existing guidance read-only. Ask one
round of 3–5 load-bearing choices together, each with a recommended default;
omit choices already answered. Use the active runtime's supported
interaction mechanism or ordinary conversation.

- **Topology:** single Git repo (default) or single-Git monorepo with packages.
  A multi-repo workspace registry is outside this skill's scope.
- **Language and dev shell:** infer language if possible; recommend a pinned
  Nix shell when available, otherwise the language's native tooling.
- **Exemplar:** default to the matching built-in example via
  `vasco version --format=json` (`paths.examples`, `paths.conventions`);
  optionally use a user-named reference repo. Follow
  [exemplar borrowing](references/exemplar-borrowing.md) before reading one.
- **Gate:** default to format check, lint, typecheck/build when applicable,
  and at least one real test under a single read-only `just check` (or the
  ecosystem-equivalent gate).
- **SDD:** recommend `vasco spec init` when durable behavior is expected;
  optional for small tools. Choose areas matching topology.

## 2. Versioned plan and explicit approval

Present **Plan v1** in conversation: target paths, shell and pin strategy,
tool choices, file operations, checks and test evidence, exclusions, and
rollback. Revise as Plan v2, Plan v3, etc. if feedback changes the scope.
Keep it in conversation by default. If the repository already uses SDD and
the user opts in, use a `vasco spec new <slug> --kind=ops` change package
instead. Get separate explicit consent before writing a reference-derived
plan to a potentially public repository's `specs/changes/`, even as a draft.

If the user explicitly requests a standalone plan file, create it only under
`mktemp -d "${TMPDIR:-/tmp}/vasco-plan-XXXXXX"` and delete that temporary
directory when done. Never store plans in `.git/` or uncontrolled files.

Obtain explicit approval of the latest revision before implementing it.
For SDD, use the `spec` skill's digest-bound approval/checkpoint contract;
no approval can be fabricated. A changed plan requires fresh approval.

## 3. Staged execution

Work only in the approved target (initialize Git if needed); preserve
unrelated files. Use the approved language tools and lock versions. Copy
read-only Nix examples with `cp -R --no-preserve=mode` into the writable target
and adapt rather than copy product behavior. Apply stages:

1. Minimal shell and configuration; keep the flake wrapper thin.
2. Task recipes, formatting, lint and type/build checks. Reuse existing
   equivalent tools; avoid extra package managers.
3. Minimal source + meaningful passing test and thin `AGENTS.md` naming
   the exact gate. Complete the optional spec scaffold/anchors using
   `vasco spec init`; monorepos have one root spec tree and per-package areas.

Do not import source-reference secrets, private prose, or local policies.
Do not add unrelated infrastructure, publish, or register a project.

## 4. Execute the gate and hand off

Run each enabled check, then the aggregate gate inside the pinned
environment. If SDD was selected, run `vasco spec check` and verify real
anchors. Close any approved ops change via the `spec` skill's checkpoint,
trailer and verification workflow. Fix failures within approved scope;
do not weaken a gate to pass it.
Inspect the diff, report command outcomes, toolchain pins, remaining issues
and the exact next developer command. Commit cleanly if in the approved
scope; never push without separate authorization. Remove temporary plan files.
