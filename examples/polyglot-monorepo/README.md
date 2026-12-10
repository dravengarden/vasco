# Polyglot monorepo

One Git repository, five language areas, one [Living Spec](specs/domains/nonnegative.md).
The [configuration](specs/vasco-spec.ts) maps all five to the same portable
integer contract. Native tests have no third-party dependencies.

Copy, initialize and commit this fixture before running:

```sh
vasco check --strict --require-specs
vasco spec check-anchors \
  'test:packages/rust/lib.rs::clamps_counts' \
  'test:packages/typescript/count.test.ts::clamps counts' \
  'test:packages/python/test_count.py::CountTests::test_clamps_counts' \
  'test:packages/go/count_test.go::TestClampsCounts' \
  'test:packages/swift/Tests/CountTests/CountTests.swift::clampsCounts'
```

Vasco checks declarations lexically on Linux, including Swift tests; it does
not execute tests, prove their assertions or require language toolchains.
Run native tests separately where those tools are available:

| Area | Native command (from repository root) |
|---|---|
| Rust | `rustc --test packages/rust/lib.rs -o count-tests && ./count-tests` |
| TypeScript | `bun test packages/typescript` |
| Python | `python3 packages/python/test_count.py` |
| Go | `(cd packages/go && GOTOOLCHAIN=local go test ./...)` |
| Swift | `swift test --package-path packages/swift` (Swift 6 / Xcode 16+) |

For Apple-only code, use the macOS/Xcode native test gate for the relevant
scheme and destination; Linux lexical checks cannot substitute for it.
Keep platform-specific execution in native CI, not duplicate spec trees or
runtime-specific governance. The same anchored contract applies everywhere.
