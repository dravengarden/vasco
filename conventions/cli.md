# CLI conventions

Vasco ships one CLI, `vasco`, built locally into `./bin` by `just build`.
Optional plugin commands belong to their owning tools, not a second workspace
command router.

`vasco version --format=json` is the integration compatibility contract.
It reports the CLI version, integer API version, build revision, runtime and
features. Consumers check the API and capabilities before use, rather than
probing retired commands. See [exemplar discovery](exemplars.md) for optional
knowledge-base paths.

## Shape

- Use full top-level nouns: `project`, `worktree`, `spec`.
- Use a positional argument for the single primary resource when possible:
  `project path <name>`, `spec history <id>`.
- Use named flags for secondary scope or behavior: `--root`, `--project`,
  `--format`, `--yes`.
- Never accept ambiguous positional identifiers.
- Destructive commands require explicit confirmation and must state what they
  do not remove.

Keep command help authoritative. State the ownership boundary; for example,
unregistering a project leaves its checkout untouched.

## Structured output

Prefer `table` for interactive use, `json` for stable programmatic interchange.
Use the supported formats listed by each command's help. Structured stdout
contains only the payload; progress goes to stderr and diagnostics use the
requested structured format or stderr. Avoid custom encodings.

## Implementation

Keep mutation and validation logic out of CLI handlers. Prefer a thin entry
point, strict static schema validation, a small Git adapter, and focused tests.
There should be one owner for each schema and lifecycle.

## Task runners

Recipes are discoverable entry points, not a second implementation language.
Use them to invoke native language tools. Move branching or reusable logic
into a tested package or project-owned script. See
[project commands](project-commands.md).
