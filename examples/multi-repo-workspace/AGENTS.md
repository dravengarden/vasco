# Multi-repository workspace

This root owns the registry, not the child code. The two seeded directories
under `projects/` stand for independent external Git repositories, not submodules.

On a writable copy of the example, refresh the app draft's `created`
timestamp to current UTC time before the first commit; this is a fixture,
not an active change in the Vasco repository. Initialize the three
repositories (no network is required):

```sh
git init -b main
for child in projects/core projects/app; do
  git -C "$child" init -b main
  git -C "$child" add .
  git -C "$child" commit -m "Seed example"
done
git add .
git commit -m "Register example projects"
```

Use an ordinary configured Git identity. The registry URLs are placeholders;
replace them with real remotes before using `vasco setup` to clone anything.
Vasco reads the workspace helper imports as inert data. For optional editor
typechecking, mirror the pinned Vasco DSL into `schema/vasco-dsl/`.

- Validate the registry: `vasco validate --root . --format=json`.
- Validate each independent repo: `vasco spec check --root projects/core --strict`
  and `vasco spec check --root projects/app --strict`.
- Run `bun test projects/core` and `bun test projects/app`.
- The app's draft references the core [ADR](projects/core/specs/decisions/adr-a1b2c3-core-interface.md)
  using `refs` in its [metadata](projects/app/specs/changes/chg-m3n4p5-check-core-interface/spec.ts).
