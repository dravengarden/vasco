# Nonnegative integer boundary

### req-n0n123: Clamp negative counts

Each language adapter maps negative integers to zero and preserves
nonnegative integers. The adapters do not share a runtime or package manager.

- Verified-by: `test:packages/rust/lib.rs::clamps_counts`
- Verified-by: `test:packages/typescript/count.test.ts::clamps counts`
- Verified-by: `test:packages/python/test_count.py::CountTests::test_clamps_counts`
- Verified-by: `test:packages/go/count_test.go::TestClampsCounts`
- Verified-by: `test:packages/swift/Tests/CountTests/CountTests.swift::clampsCounts`
