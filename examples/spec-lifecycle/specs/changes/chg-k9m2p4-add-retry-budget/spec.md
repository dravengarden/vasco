# Add retry budget

## Goal

Bound retries so a failed request cannot trigger unbounded work.

## Delta

### ADDED req-k9m2p4: Enforce the remaining retry budget

A failed response may be retried only when at least one retry remains.

- Verified-by: `test:tests/transport.test.ts::honors the retry budget`

### MODIFIED req-a1b2c3 (RFC-001) @ sha256:5f64421adac3: No retry after success

A successful response must never be retried, even with budget remaining.

- Verified-by: `test:tests/transport.test.ts::does not retry success`

## Verification

Run the transport tests and validate both the draft and Living Spec anchors
with `vasco spec check --strict`.
