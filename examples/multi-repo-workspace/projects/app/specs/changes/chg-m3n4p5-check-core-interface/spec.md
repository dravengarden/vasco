# Check core interface compatibility

## Background / Goal

Verify that the app still consumes the pure normalization interface described
in the registered core repository's ADR. No application behavior is changing.

## Done Criteria

Run the core and app test suites and check this repository's cross-repo spec
reference from the workspace checkout.
