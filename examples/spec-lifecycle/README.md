# Spec lifecycle

This is a snapshot of a repository with an unapproved draft. The
[living contract](specs/architecture/transport.md) has a legacy alias, the
[ADR](specs/decisions/adr-a1b2c3-static-contracts.md) records a design decision,
and the [draft change](specs/changes/chg-k9m2p4-add-retry-budget/spec.md)
proposes an additive requirement. Its [metadata](specs/changes/chg-k9m2p4-add-retry-budget/spec.ts)
has no approval receipt. The tiny implementation and tests make the example
executable; in a real change, obtain approval before implementing.

Copy the fixture to a writable Git repository. Refresh the draft's `created`
timestamp to the current UTC time before its initial commit. Run
`bun test tests`, `vasco spec check --strict` and `vasco spec status --json`.
If the CLI reports `doc-graph-v1`, use
`vasco doc outline specs/architecture/transport.md`,
`vasco doc show RFC-001 --format=json`, and
`vasco doc refs adr-a1b2c3` to navigate the contract and its references.
These reads do not need an approval receipt or change the working tree.

For the full lifecycle:

1. Read the draft and inspect the digest from `vasco spec status --json`.
2. After explicit user approval of that exact digest, run
   `vasco spec approve chg-k9m2p4 --digest=<approved-digest>`. Commit the
   approval checkpoint; never invent approval on the user's behalf.
3. Verify the implementation and test. Run
   `vasco spec close chg-k9m2p4 --apply` to integrate the additive delta.
4. Commit with the emitted `Vasco-Closed: chg-k9m2p4` trailer. Verify the commit
   with `vasco spec check-diff HEAD^..HEAD` and inspect the archived change
   using `vasco spec history chg-k9m2p4`. Do not squash away the checkpoint.

A draft is not a status mirror. Closed packages live in Git history, and
requirements and their verification anchors remain in Living Specs.
