// Package quota tracks per-user usage of paid product features (interviews
// and submissions) with tier-aware monthly caps. This is the primary cost
// control — claude.TokenCap remains as a silent defence-in-depth backstop
// but users never see token counts; they see "8 of 20 interviews used".
//
// Cap design rationale (Sonnet 4.x w/ caching, measured costs):
//
//   Per interview cost:   ~$0.10 typical, ~$0.30 worst-case
//   Per submission cost:  ~$0.005 typical, ~$0.025 worst-case
//
//   Pro tier worst case:
//     20 interviews   × $0.30 = $6.00
//     200 submissions × $0.025 = $5.00
//     (these are pessimistic — typical is 60-70% lower)
//     + sandbox cap $1, infra $1 = ~$13 worst, ~$3 typical
//   Net revenue per Pro: $18.15 after Stripe
//   Pro contribution range: $5–$15
//
//   Free tier costs are bounded at ~$0.30/user/month max — sustainable.
//
// Key UX win: "20 interviews/month" is a concrete, marketable number that
// a candidate can plan their practice around. Token budgets are not.
package quota

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/redis/go-redis/v9"
)

var (
	ErrInterviewMonthlyCapReached  = errors.New("monthly interview limit reached for your plan")
	ErrSubmissionDailyCapReached   = errors.New("daily submission limit reached for your plan")
	ErrSubmissionMonthlyCapReached = errors.New("monthly submission limit reached for your plan")
)

// TierCounts defines a tier's interview and submission allowances. The
// numbers are chosen so worst-case spend stays well under net revenue at
// every tier, AND so the limits are marketable round numbers.
type TierCounts struct {
	InterviewsPerMonth  int
	SubmissionsPerDay   int
	SubmissionsPerMonth int
}

var tierCounts = map[string]TierCounts{
	"free": {
		InterviewsPerMonth:  0,  // interviews are a paid feature
		SubmissionsPerDay:   5,
		SubmissionsPerMonth: 50,
	},
	"pro": {
		InterviewsPerMonth:  20,
		SubmissionsPerDay:   30,
		SubmissionsPerMonth: 300,
	},
	"team": {
		InterviewsPerMonth:  50,
		SubmissionsPerDay:   100,
		SubmissionsPerMonth: 1000,
	},
	"enterprise": {
		InterviewsPerMonth:  10000, // effectively unlimited
		SubmissionsPerDay:   10000,
		SubmissionsPerMonth: 100000,
	},
}

func CountsFor(tier string) TierCounts {
	if c, ok := tierCounts[tier]; ok {
		return c
	}
	return tierCounts["free"]
}

type Limiter struct {
	rdb *redis.Client
}

func NewLimiter(rdb *redis.Client) *Limiter {
	return &Limiter{rdb: rdb}
}

// ── Interview quota ────────────────────────────────────────────────────────

// CheckInterview rejects if the user has hit their monthly interview cap.
// Counter is keyed by YYYY-MM so the budget rolls over automatically on
// the 1st of each month at 00:00 UTC. Fail-open on Redis errors.
func (l *Limiter) CheckInterview(ctx context.Context, userID, tier string) error {
	cap := CountsFor(tier).InterviewsPerMonth
	if cap <= 0 {
		// Free tier (or unrecognised) — interviews are a paid feature.
		return ErrInterviewMonthlyCapReached
	}
	count, err := l.rdb.Get(ctx, interviewMonthKey(userID)).Int()
	if err != nil && !errors.Is(err, redis.Nil) {
		slog.Warn("interview quota check failed (fail-open)", "user_id", userID, "err", err)
		return nil
	}
	if count >= cap {
		return ErrInterviewMonthlyCapReached
	}
	return nil
}

// RecordInterview increments the monthly interview counter. Called from the
// interview.Start path after the session row is created — this ensures
// one billable unit per session, regardless of how many turns the candidate
// takes (cleaner economics than token-counting per turn).
func (l *Limiter) RecordInterview(ctx context.Context, userID string) {
	key := interviewMonthKey(userID)
	pipe := l.rdb.Pipeline()
	pipe.Incr(ctx, key)
	pipe.ExpireNX(ctx, key, 35*24*time.Hour) // 35d > any month, NX so it doesn't reset on subsequent incrs
	if _, err := pipe.Exec(ctx); err != nil {
		slog.Warn("interview usage record failed", "user_id", userID, "err", err)
	}
}

// ── Submission quota ──────────────────────────────────────────────────────

// CheckSubmission validates BOTH daily and monthly submission caps. Daily
// fires first because it has a tighter, more user-visible reset window.
// Monthly is the longer guard against sustained abuse.
func (l *Limiter) CheckSubmission(ctx context.Context, userID, tier string) error {
	counts := CountsFor(tier)
	pipe := l.rdb.Pipeline()
	dCmd := pipe.Get(ctx, submissionDayKey(userID))
	mCmd := pipe.Get(ctx, submissionMonthKey(userID))
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		return nil // fail-open
	}
	dailyUsed, _ := dCmd.Int()
	monthlyUsed, _ := mCmd.Int()
	if monthlyUsed >= counts.SubmissionsPerMonth {
		return ErrSubmissionMonthlyCapReached
	}
	if dailyUsed >= counts.SubmissionsPerDay {
		return ErrSubmissionDailyCapReached
	}
	return nil
}

// RecordSubmission ticks both daily and monthly counters. Called AFTER the
// submission row is created in DB so a duplicate or failed insert doesn't
// burn the user's quota for no reason.
func (l *Limiter) RecordSubmission(ctx context.Context, userID string) {
	pipe := l.rdb.Pipeline()
	pipe.Incr(ctx, submissionDayKey(userID))
	pipe.ExpireNX(ctx, submissionDayKey(userID), 32*time.Hour)
	pipe.Incr(ctx, submissionMonthKey(userID))
	pipe.ExpireNX(ctx, submissionMonthKey(userID), 35*24*time.Hour)
	if _, err := pipe.Exec(ctx); err != nil {
		slog.Warn("submission usage record failed", "user_id", userID, "err", err)
	}
}

// ── Snapshot for /users/me/usage ──────────────────────────────────────────

// UsageSnapshot is the public shape returned to the UI. Stable so the
// frontend meter can render without schema changes.
type UsageSnapshot struct {
	InterviewsUsed         int `json:"interviews_used"`
	InterviewsLimit        int `json:"interviews_limit"`
	SubmissionsTodayUsed   int `json:"submissions_today_used"`
	SubmissionsTodayLimit  int `json:"submissions_today_limit"`
	SubmissionsMonthUsed   int `json:"submissions_month_used"`
	SubmissionsMonthLimit  int `json:"submissions_month_limit"`
	Tier                   string `json:"tier"`
}

func (l *Limiter) Snapshot(ctx context.Context, userID, tier string) UsageSnapshot {
	counts := CountsFor(tier)
	snap := UsageSnapshot{
		InterviewsLimit:       counts.InterviewsPerMonth,
		SubmissionsTodayLimit: counts.SubmissionsPerDay,
		SubmissionsMonthLimit: counts.SubmissionsPerMonth,
		Tier:                  tier,
	}
	pipe := l.rdb.Pipeline()
	iCmd := pipe.Get(ctx, interviewMonthKey(userID))
	sdCmd := pipe.Get(ctx, submissionDayKey(userID))
	smCmd := pipe.Get(ctx, submissionMonthKey(userID))
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		return snap
	}
	snap.InterviewsUsed, _ = iCmd.Int()
	snap.SubmissionsTodayUsed, _ = sdCmd.Int()
	snap.SubmissionsMonthUsed, _ = smCmd.Int()
	return snap
}

// ── Redis keys ────────────────────────────────────────────────────────────

func interviewMonthKey(userID string) string {
	return fmt.Sprintf("usage:int:m:%s:%s", userID, time.Now().UTC().Format("2006-01"))
}
func submissionDayKey(userID string) string {
	return fmt.Sprintf("usage:sub:d:%s:%s", userID, time.Now().UTC().Format("2006-01-02"))
}
func submissionMonthKey(userID string) string {
	return fmt.Sprintf("usage:sub:m:%s:%s", userID, time.Now().UTC().Format("2006-01"))
}
