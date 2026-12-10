---
description: Author portable agent skills with canonical workflows and validated discovery metadata.
category: automation
status: current
---

# Agent skill conventions

Skills encode reusable judgment and workflows not already guaranteed by a
CLI, schema, test, or hook. Keep command syntax in `--help`; keep skills
focused on sequencing, decisions, safety gates, and recovery.

## Ownership

Place a skill in the narrowest repository that owns the workflow:

- A portable plugin owns reusable skills (for Vasco core: project registry,
  repo bootstrap, toolchain migration, and cross-project verification).
- A project owns workflows teaching its own commands and contracts.
- Host-specific operations belong in the owning deployment configuration,
  not shared engineering conventions.

Distribute one canonical skill directory. Use the active runtime's supported
discovery manifest or symlink if necessary, not a fork of the workflow.
Do not duplicate a plugin skill into a second local discovery path.

## Layout

```text
<skill>/
├── SKILL.md
├── agents/openai.yaml   # Optional runtime-specific discovery metadata
├── scripts/             # Deterministic executable helpers
├── references/          # Details loaded only when needed
└── assets/              # Templates or output assets
```

Create only directories the skill uses. Do not include changelogs, caches,
generated output, or unused helper directories.

## Frontmatter

Use `name` and `description`:

```yaml
---
name: verify-change
description: Verify implemented changes with the owning project's deterministic quality gate and risk-proportional review.
---
```

The description is the trigger. Specify the scope and concrete user intent.
In this repository, `disable-model-invocation: true` is an optional third
key for explicitly invoked side-effecting workflows. It is discovery
metadata, not authorization or a substitute for an approval gate. Use a
runtime's supported metadata for any additional discovery policy; keep the
canonical workflow independent of it.

## Body and validation

- Use imperative language, a short workflow, and explicit stop conditions.
- Reference bundled resources only when needed. Use CLI JSON rather than
  parsing tables.
- Confirm scope before destructive operations or external mutation.
- For reference repositories, follow [exemplar borrowing](exemplars.md).
- Keep runtime adapters thin and avoid execution-state mirrors.

Check skill manifests, frontmatter, resource paths and relevant executable
checks in the owning repository's verification gate. When authorized, try
substantial workflow changes on a realistic isolated fixture.
