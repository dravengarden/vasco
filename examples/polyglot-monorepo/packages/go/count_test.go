package count

import "testing"

func TestClampsCounts(t *testing.T) {
	for _, pair := range [][2]int{{-2, 0}, {0, 0}, {5, 5}} {
		if got := Nonnegative(pair[0]); got != pair[1] {
			t.Errorf("Nonnegative(%d) = %d; want %d", pair[0], got, pair[1])
		}
	}
}
