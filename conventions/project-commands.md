# Project-owned commands

The Lattice registry identifies repositories; it does not declare their
install, build, lint, test, run, deploy, API, or health commands.

Resolve the checkout first:

```bash
checkout="$(lattice project path <name>)"
```

Then read that checkout's nearest `AGENTS.md`. Prefer a small project-owned
`justfile` with conventional recipes where the project benefits from them:

- `setup` or `install`
- `build`
- `lint`
- `test`
- `verify` or `check`
- `dev`

Maintained first-party Rust projects additionally follow the recipe contract in
[the Rust development standard](code/rust/rust.md), including dependency
policy, a fast test loop, and opt-in compiler-cache diagnostics.
Maintained first-party Julia projects follow the formatter, lint, inference,
and test gate in [the Julia code guidelines](code/julia/julia.md).

These names are conventions, not Lattice schema. Project-specific skills may
orchestrate additional workflows. Deployments remain under the owning project
or host configuration — never in the Lattice project registry.

The `verify-change` skill selects the actual gate from `AGENTS.md` and project
commands. A missing aggregate recipe is not treated as a successful skip.
