# Core

### req-d4e5f6: Bounded addition

Addition of two unsigned 32-bit integers saturates at the maximum value
instead of overflowing.

- Verified-by: `test:src/lib.rs::saturates_at_max`
