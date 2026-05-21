package validate

import "testing"

func TestMaxLen(t *testing.T) {
	cases := []struct {
		name  string
		s     string
		max   int
		want  bool
	}{
		{"empty string", "", 10, true},
		{"exactly at limit", "hello", 5, true},
		{"one over limit", "hello!", 5, false},
		{"unicode counts runes", "héllo", 5, true},
		{"unicode over limit", "héllo!", 5, false},
		{"zero limit empty", "", 0, true},
		{"zero limit non-empty", "a", 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := MaxLen(tc.s, tc.max)
			if got != tc.want {
				t.Errorf("MaxLen(%q, %d) = %v, want %v", tc.s, tc.max, got, tc.want)
			}
		})
	}
}

func TestNotEmpty(t *testing.T) {
	cases := []struct {
		name string
		s    string
		want bool
	}{
		{"empty string", "", false},
		{"whitespace only", "   ", false},
		{"tab only", "\t", false},
		{"newline only", "\n", false},
		{"has content", "hello", true},
		{"content with spaces", "  hello  ", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := NotEmpty(tc.s)
			if got != tc.want {
				t.Errorf("NotEmpty(%q) = %v, want %v", tc.s, got, tc.want)
			}
		})
	}
}

func TestClamp(t *testing.T) {
	cases := []struct {
		name     string
		v, min, max int
		want     int
	}{
		{"within range", 50, 0, 100, 50},
		{"at min", 0, 0, 100, 0},
		{"at max", 100, 0, 100, 100},
		{"below min", -5, 0, 100, 0},
		{"above max", 150, 0, 100, 100},
		{"score clamping", 105, 0, 100, 100},
		{"negative score", -10, 0, 100, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Clamp(tc.v, tc.min, tc.max)
			if got != tc.want {
				t.Errorf("Clamp(%d, %d, %d) = %d, want %d", tc.v, tc.min, tc.max, got, tc.want)
			}
		})
	}
}
