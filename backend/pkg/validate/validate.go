package validate

import (
	"strings"
	"unicode/utf8"
)

func MaxLen(s string, max int) bool {
	return utf8.RuneCountInString(s) <= max
}

func NotEmpty(s string) bool {
	return strings.TrimSpace(s) != ""
}

func Clamp(v, min, max int) int {
	if v < min {
		return min
	}
	if v > max {
		return max
	}
	return v
}
