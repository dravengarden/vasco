# Multi-repository workspace

This root owns the registry (`vasco.config.ts`) and coordination specs, not the
child code. The two seeded top-level directories (`core/` and `app/`) stand for
independent external Git repositories, not submodules.

Follow the [walkthrough](README.md) on a writable copy. Validate the registry
with `vasco validate --root .`, inspect coverage with `vasco context --format=json`,
and run `vasco spec check --strict` in each repo. Run core and app tests
separately with Bun.

- Keep Living Specs in the repository owning the implementation.
- Coordinate delivery through qualified refs, not copied status fields.
- Close children before the umbrella; preserve closing trailers in Git.
- Use explicit `--workspace <dir>` for peer resolution from isolated worktrees.
