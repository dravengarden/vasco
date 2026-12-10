import Testing
import Count

@Test
func clampsCounts() {
    #expect([-2, 0, 5].map(nonnegative) == [0, 0, 5])
}
