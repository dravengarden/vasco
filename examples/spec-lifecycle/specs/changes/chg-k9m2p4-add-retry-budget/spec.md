# Add retry budget

## Goal

Bound retries so a failed request cannot trigger unbounded work.

## Delta

### ADDED req-k9m2p4: Enforce the remaining retry budget

A failed response may be retried only when at least one retry remains.

- Verified-by: `test:tests/transport.test.ts::honors the retry budget`

## Verification

Run the transport tests and validate both the draft and Living Spec anchors
with `vasco spec check --strict`.
