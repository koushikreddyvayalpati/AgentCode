package config

import "testing"

func TestGetEnvInt32(t *testing.T) {
	const fallback = 25
	tests := []struct {
		name  string
		value string
		want  int32
	}{
		{"valid", "40", 40},
		{"zero", "0", 0},
		{"maximum", "2147483647", 2147483647},
		{"overflow", "2147483648", fallback},
		{"underflow", "-2147483649", fallback},
		{"invalid", "invalid", fallback},
		{"empty", "", fallback},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("DB_MAX_CONNS", tt.value)
			if got := getEnvInt32("DB_MAX_CONNS", fallback); got != tt.want {
				t.Errorf("getEnvInt32(%q) = %d, want %d", tt.value, got, tt.want)
			}
		})
	}
}
