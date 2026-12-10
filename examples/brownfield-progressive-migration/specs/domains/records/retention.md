# Record retention

### req-r1c2d4: Retain the last record

Pruning must preserve the last record in a nonempty collection.

Known deviation: the current prune implementation permits an empty result.
The requirement reflects the agreed legacy retention policy, not a claim
that the current code satisfies it. A separate fix and regression test are
needed; no verification anchor is available yet.
