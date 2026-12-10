import unittest

from count import nonnegative


class CountTests(unittest.TestCase):
    def test_clamps_counts(self):
        self.assertEqual([nonnegative(x) for x in (-2, 0, 5)], [0, 0, 5])


if __name__ == "__main__":
    unittest.main()
