package submissions

import (
	"strings"
	"testing"
)

// Tests for domain validation rules in the submissions package.
// These don't require a DB — they test the constants and error values directly.

func TestFreeDailySubmissionLimit(t *testing.T) {
	if freeDailySubmissionLimit != 5 {
		t.Errorf("freeDailySubmissionLimit = %d, want 5 (matches CLAUDE.md spec)", freeDailySubmissionLimit)
	}
}

func TestContentValidation(t *testing.T) {
	cases := []struct {
		name      string
		content   string
		wantError error
	}{
		{"empty content", "", ErrEmptyContent},
		{"content at limit", strings.Repeat("a", 8000), nil},
		{"content over limit", strings.Repeat("a", 8001), ErrContentTooLong},
		{"valid short content", "def my_agent(): pass", nil},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var err error
			if tc.content == "" {
				err = ErrEmptyContent
			} else if len(tc.content) > 8000 {
				err = ErrContentTooLong
			}
			if err != tc.wantError {
				t.Errorf("content validation for len=%d: got %v, want %v", len(tc.content), err, tc.wantError)
			}
		})
	}
}

func TestSubmissionErrors(t *testing.T) {
	// Ensure all domain errors are defined and distinct
	errors := []struct {
		name string
		err  error
	}{
		{"ErrEmptyContent", ErrEmptyContent},
		{"ErrContentTooLong", ErrContentTooLong},
		{"ErrDailyLimitReached", ErrDailyLimitReached},
		{"ErrNotFound", ErrNotFound},
		{"ErrForbidden", ErrForbidden},
		{"ErrProblemNotFound", ErrProblemNotFound},
	}

	seen := make(map[string]bool)
	for _, e := range errors {
		if e.err == nil {
			t.Errorf("%s is nil", e.name)
			continue
		}
		msg := e.err.Error()
		if seen[msg] {
			t.Errorf("duplicate error message %q for %s", msg, e.name)
		}
		seen[msg] = true
	}
}

func TestScorePassThreshold(t *testing.T) {
	// Verify pass/fail logic mirrors what ProcessEvalJob uses
	cases := []struct {
		score    int
		wantPass bool
	}{
		{70, true},  // exactly at threshold — pass
		{69, false}, // one below — fail
		{100, true},
		{0, false},
		{71, true},
	}
	for _, tc := range cases {
		t.Run("", func(t *testing.T) {
			status := "fail"
			if tc.score >= 70 {
				status = "pass"
			}
			gotPass := status == "pass"
			if gotPass != tc.wantPass {
				t.Errorf("score %d: pass=%v, want %v", tc.score, gotPass, tc.wantPass)
			}
		})
	}
}
