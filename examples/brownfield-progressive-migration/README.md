# Brownfield progressive migration

Keep operational and historical docs intact while migrating durable contracts
into [specs](specs/README.md). This fixture starts with a tested pilot and a
queued reporting area, rather than imposing governance on all legacy code.

- [Legacy docs](docs/INDEX.md) retain a runbook and historical design with
  a canonical pointer; callers can still find their original references.
- [Area configuration](specs/vasco-spec.ts) enables enforcement for records
  only. Directory registration permits subdomain splits without config churn.
- Lookup preserves the synthetic legacy alias `LEGACY-1` as `req-r1c2d3`.
  The ADR records the intentional compatibility choice.
- Retention has a known deviation and no invented test anchor. Track a
  separate fix rather than turning the bug into a new normative contract.

Copy, initialize and commit the fixture before running:

```sh
bun test src/records
vasco check
vasco spec check --strict
vasco spec check-anchors 'test:src/records/lookup.test.ts::trims lookup keys'
vasco spec query LEGACY-1
vasco spec audit
```

The checks pass; audit reports `AUDIT_UNVERIFIED_REQUIREMENT` for retention.
This is a real verification backlog, not a strict-check failure.
Enable reporting enforcement only after its contracts and evidence exist.
