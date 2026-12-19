# Spec lifecycle

This is a snapshot of a repository with a Living Spec, an ADR, and an optional
draft proposal package. The
[living contract](specs/architecture/transport.md) has a legacy alias, the
[ADR](specs/decisions/adr-a1b2c3-static-contracts.md) records a design decision,
and the optional draft `chg-k9m2p4` illustrates proposing a retry budget and
tightening the existing success rule. The tiny implementation and tests make
the example executable.

Copy the fixture to a writable Git repository. Refresh the draft's `created`
timestamp to the current UTC time before its initial commit. Run
`bun test tests`, `vasco spec check --strict`, and `vasco spec status --json`.
If the CLI reports `doc-graph`, use
`vasco doc outline specs/architecture/transport.md`,
`vasco doc show RFC-001 --format=json`, and
`vasco doc refs adr-a1b2c3` to navigate the contract and its references.

For the branch-native workflow:

1. Edit the Living Specs directly on your branch alongside code and tests:
   create `specs/domains/retries.md` with the new requirement and update
   `req-a1b2c3` in `specs/architecture/transport.md` (preserving its alias).
2. Remove the completed optional draft package (or drop an abandoned proposal
   with `vasco spec drop chg-k9m2p4 --reason="..."` and the emitted
   `Vasco-Dropped: chg-k9m2p4` trailer).
3. Inspect the net requirement delta, anchor-invariant `contractDigest`, and
   bidirectional co-mutation review flags with
   `vasco spec diff --base=main` (or `--format=markdown` for PR/MR comments).
4. Validate the net range with `vasco spec check --base=main --strict` (fully
   compatible with Squash & Merge, Rebase, and Merge Commits).

## Example Living Spec target

The area already lists both files in `specs/vasco-spec.ts`. Create
`specs/domains/retries.md` with the Living Spec heading and real test anchor:

```md
# Retries

### req-k9m2p4: Enforce the remaining retry budget

A failed response may be retried only when at least one retry remains.

- Verified-by: `test:tests/transport.test.ts::honors the retry budget`
```
