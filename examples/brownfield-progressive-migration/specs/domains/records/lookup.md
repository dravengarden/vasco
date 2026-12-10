# Record lookup

### req-r1c2d3 (LEGACY-1): Normalized keys

Record keys are trimmed before lookup. Whitespace around a key does not
create a separate record.

- Verified-by: `test:src/records/lookup.test.ts::trims lookup keys`

See [ADR: normalized keys](../../decisions/adr-r1c2d3-normalized-keys.md)
for the intentional departure from the historical design.
