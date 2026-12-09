/// Add two unsigned integers without overflowing.
pub fn add_bounded(left: u32, right: u32) -> u32 {
    left.saturating_add(right)
}

#[cfg(test)]
mod tests {
    use super::add_bounded;

    #[test]
    fn saturates_at_max() {
        assert_eq!(add_bounded(2, 3), 5);
        assert_eq!(add_bounded(u32::MAX, 1), u32::MAX);
    }
}
