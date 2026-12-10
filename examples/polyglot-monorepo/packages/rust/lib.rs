pub fn nonnegative(value: i32) -> i32 {
    value.max(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_counts() {
        assert_eq!(nonnegative(-2), 0);
        assert_eq!(nonnegative(0), 0);
        assert_eq!(nonnegative(5), 5);
    }
}
