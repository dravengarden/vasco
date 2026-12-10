# Cross-repository delivery

The [umbrella change](specs/changes/chg-w1s2t3-verify-greeting-boundary/spec.ts)
references the [core change](projects/core/specs/changes/chg-c1d2e3-verify-normalization/spec.ts)
and [app change](projects/app/specs/changes/chg-m3n4p5-check-core-interface/spec.ts).
Both children reference `workspace:chg-w1s2t3`, using the name declared in
[vasco.config.ts](vasco.config.ts). The app also references a core
[ADR](projects/core/specs/decisions/adr-a1b2c3-core-interface.md).

## Seed independent checkouts

On a writable copy, refresh all three illustrative changes' `created`
timestamps to current UTC before committing. Use your configured Git identity.

```sh
git init -b main
for child in projects/core projects/app; do
  git -C "$child" init -b main
  git -C "$child" add .
  git -C "$child" commit -m "Seed example"
done
git add .
git commit -m "Register example projects"
vasco validate --root . --format=json
vasco spec check --root . --strict
vasco spec check --root projects/core --strict
vasco spec check --root projects/app --strict
```

Registry URLs are placeholders; replace them before using `vasco setup`.
The DSL imports are inert metadata; no module install is required.

## Observe and close child-first

This fixture registers a verification-only `compatibility-check` kind with
`requireApproval: false`: no normative delta or approval receipt is needed.
For actual product changes retain digest-bound approval and delta requirements
appropriate to the kind.

From the workspace root:

```sh
vasco spec status --format=json
vasco spec close chg-w1s2t3
```

The first command shows both `refStates` as `active` with
`changeState: Draft`. The second fails with `OPEN_CROSS_REPO_REFS` without
altering the checkpoint. Close core directly and app from an isolated
linked worktree:

```sh
workspace="$(pwd)"
(cd projects/core
 bun test tests
 vasco spec close chg-c1d2e3
 git commit -m "Verify core" -m "Vasco-Closed: chg-c1d2e3")
isolated="$(mktemp -d)"
git -C projects/app worktree add -b verify-app "$isolated"
(cd "$isolated"
 vasco spec status --workspace "$workspace" --format=json
 vasco spec check --strict --workspace "$workspace"
 bun test tests
 vasco spec close chg-m3n4p5 --workspace "$workspace"
 git commit -m "Verify app" -m "Vasco-Closed: chg-m3n4p5")
git -C projects/app merge --ff-only verify-app
git -C projects/app worktree remove "$isolated"
vasco spec status --format=json
vasco spec close chg-w1s2t3
git commit -m "Verify greeting boundary" -m "Vasco-Closed: chg-w1s2t3"
vasco spec check --strict
```

The child backlink is not a circular close dependency. Without explicit
workspace selection an isolated worktree's qualified refs may be `unchecked`.
The umbrella observes the registered local checkouts, not unpublished
worktree branches or remote state. After integration, both child refs are
`closed` with their `closingCommit` SHA. Use `spec history <chg-id>` to inspect
the archived checkpoints. `--allow-open-refs` is an explicit exceptional
override for incomplete delivery, not the ordinary close path.
