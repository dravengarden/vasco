# Cross-repository delivery

The [umbrella change](specs/changes/chg-w1s2t3-verify-greeting-boundary/spec.ts)
references the [core change](core/specs/changes/chg-c1d2e3-verify-normalization/spec.ts)
and [app change](app/specs/changes/chg-m3n4p5-check-core-interface/spec.ts).
Both children reference `workspace:chg-w1s2t3`, using the name declared in
[vasco.config.ts](vasco.config.ts). The app also references a core
[ADR](core/specs/decisions/adr-a1b2c3-core-interface.md).

## Seed independent checkouts

On a writable copy, refresh all three illustrative changes' `created`
timestamps to current UTC before committing. Use your configured Git identity.

```sh
git init -b main
for child in core app; do
  git -C "$child" init -b main
  git -C "$child" add .
  git -C "$child" commit -m "Seed example"
done
git add .
git commit -m "Register example projects"
vasco validate --root . --format=json
vasco context --root . --format=json
vasco spec check --root . --strict
vasco spec check --root core --strict
vasco spec check --root app --strict
```

Registry URLs are placeholders; replace them before using `vasco setup`.
The DSL imports are inert metadata; no module install is required.

## Observe cross-repository references

From the workspace root:

```sh
vasco spec status --format=json
```

The command reports both child `refStates` as `active` (`changeState: Draft`).
From an isolated linked worktree, pass `--workspace "$workspace"` so qualified
references resolve against the registered workspace instead of remaining
`unchecked`:

```sh
workspace="$(pwd)"
isolated="$(mktemp -d)"
git -C app worktree add -b verify-app "$isolated"
(cd "$isolated"
 vasco spec status --workspace "$workspace" --format=json
 vasco spec check --strict --workspace "$workspace"
 bun test tests)
git -C app worktree remove "$isolated"
```

When an optional proposal is abandoned rather than delivered, exit it with
`vasco spec drop <chg-id> --reason="..."` and commit with the emitted
`Vasco-Dropped:` trailer so cross-repo references observe `dropped`
(`DROPPED_SPEC_REF`) instead of mistaking deletion for delivery. Historical
`Vasco-Closed:` commits in Git history remain inspectable via read-only
`vasco spec history <chg-id>`.
