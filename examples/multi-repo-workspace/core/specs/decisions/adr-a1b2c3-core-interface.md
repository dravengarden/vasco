# ADR: Stable normalization interface

Status: accepted.

Expose name normalization as a pure function with no I/O. Consumers can
supply any string and do not need to share process or checkout state.
