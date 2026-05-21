package submissions

import "errors"

var (
	ErrEmptyContent      = errors.New("submission content is required")
	ErrContentTooLong    = errors.New("submission exceeds 8000 character limit")
	ErrDailyLimitReached = errors.New("daily submission limit reached (5/day on free tier)")
	ErrNotFound          = errors.New("submission not found")
	ErrForbidden         = errors.New("access denied")
	ErrProblemNotFound   = errors.New("problem not found")
	ErrTierRequired      = errors.New("this problem requires a Pro subscription")

	// Submission count caps — tier-aware. Free: 5/day, 50/month. Pro: 30/day,
	// 300/month. These are the primary user-facing limits; token-based caps
	// remain as a silent backstop in the claude package.
	ErrMonthlySubmissionLimitReached = errors.New("monthly submission limit reached — upgrade to Pro for 300 submissions/month")

	// Legacy Claude budget errors — kept for backward compatibility with the
	// token-based backstop in claude.TokenCap. The count-based limits above
	// are the primary path; these only fire if the silent token backstop
	// trips first (very unusual at normal usage patterns).
	ErrDailyClaudeBudgetExceeded   = errors.New("daily Claude budget exhausted — try again tomorrow or upgrade to Pro")
	ErrMonthlyClaudeBudgetExceeded = errors.New("monthly Claude budget exhausted — upgrade to Pro for 7× the headroom")
)
