package claude

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// Errors surfaced to handlers. Daily → 429 (try later), Monthly → 402
// (upgrade to Pro for headroom).
var (
	ErrDailyTokenCapExceeded   = errors.New("daily Claude token cap exceeded — resets at 00:00 UTC")
	ErrMonthlyTokenCapExceeded = errors.New("monthly Claude token cap exceeded — upgrade to Pro for 7× the budget")
	// Backward compat: existing callers reference ErrTokenCapExceeded.
	// Treat it as an alias for the daily cap.
	ErrTokenCapExceeded = ErrDailyTokenCapExceeded
)

// TierBudget defines a tier's daily AND monthly token allowance.
//
// Sizing math (Sonnet 4.x, measured cost incl. caching benefit):
//   - Per submission eval:    ~3K tokens
//   - Per interview turn:     ~1K tokens (cache-warm)
//   - Per verdict:            ~3K tokens
//   - Per full interview:     ~25K tokens (15 turns + verdict)
//
// ── Worst-case economics (no caching, all users max their budget) ──
//
// Revenue per Pro: $19/mo − Stripe = $18.15 net
// Pro cost stack (own usage):
//     500K tokens worst-case (80% input / 20% output) = $2.70 Claude
//   + E2B sandbox monthly cap                          = $1.00
//   + Infra share at 1K+ users                         = $1.00
//   = $4.70 total Pro cost ceiling
//
// Free cost stack (own usage):
//     40K tokens worst-case = $0.22 Claude
//   + Infra share            = $0.30
//   = $0.52 total free cost ceiling
//
// At 5% Pro conversion (1 Pro : 19 Free):
//   Pro contribution:  $18.15 − $4.70 = $13.45
//   Free subsidy:      19 × $0.52     = $9.88
//   Net profit/Pro:    $3.57 (20% margin) — WORST case, still profitable
//
// At realistic case (caching active, avg 5 interviews/mo usage):
//   Net profit/Pro:    ~$12.35 (68% margin)
//
// 500K monthly = ~20 full interviews — more than any real user does.
// 40K free monthly = ~12 submissions — enough to try, tight enough to convert.
//
// Pitch vs raw Anthropic API:
//   Claude Pro: $20/mo for chat only.
//   AgentCode Pro: $19/mo for chat-equivalent Claude PLUS structured
//   interviews + scoring + leaderboard + streaks + problem library.
//   At the cap a Pro user gets ~$2.70 of Claude API equivalent — the rest
//   of the platform is what they're really buying.
type TierBudget struct {
	DailyTokens   int
	MonthlyTokens int
}

var tierBudgets = map[string]TierBudget{
	"free":       {DailyTokens: 8_000, MonthlyTokens: 40_000},        // ~$0.22 max Claude
	"pro":        {DailyTokens: 80_000, MonthlyTokens: 500_000},      // ~$2.70 max Claude — 20% worst-case margin
	"team":       {DailyTokens: 300_000, MonthlyTokens: 3_000_000},   // placeholder, 6× Pro
	"enterprise": {DailyTokens: 1_500_000, MonthlyTokens: 20_000_000}, // placeholder, 40× Pro
}

// TokenCap enforces per-user daily AND monthly budgets on Claude token
// consumption. Tracks both buckets so the same user can be informed how
// much they have left in each window.
type TokenCap struct {
	rdb *redis.Client
}

func NewTokenCap(rdb *redis.Client) *TokenCap {
	return &TokenCap{rdb: rdb}
}

func budgetFor(tier string) TierBudget {
	if b, ok := tierBudgets[tier]; ok {
		return b
	}
	return tierBudgets["free"]
}

func dailyKey(userID string) string {
	return fmt.Sprintf("tokens:d:%s:%s", userID, time.Now().UTC().Format("2006-01-02"))
}
func monthlyKey(userID string) string {
	return fmt.Sprintf("tokens:m:%s:%s", userID, time.Now().UTC().Format("2006-01"))
}

// CheckAndReserve is called BEFORE a Claude call. Returns ErrDailyTokenCapExceeded
// or ErrMonthlyTokenCapExceeded when over. Does NOT consume — actual usage is
// applied via Record() AFTER the call returns. Monthly is checked first because
// it's the harder limit (no per-day reset to bail you out).
//
// Fails OPEN on Redis errors — caps are cost-control, not a security boundary.
// A Redis outage shouldn't brick the product for paying users.
func (t *TokenCap) CheckAndReserve(ctx context.Context, userID, tier string) error {
	if userID == "" {
		return nil
	}
	budget := budgetFor(tier)
	pipe := t.rdb.Pipeline()
	dCmd := pipe.Get(ctx, dailyKey(userID))
	mCmd := pipe.Get(ctx, monthlyKey(userID))
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		return nil // fail-open
	}
	dailyUsed, _ := dCmd.Int()
	monthlyUsed, _ := mCmd.Int()
	if monthlyUsed >= budget.MonthlyTokens {
		return ErrMonthlyTokenCapExceeded
	}
	if dailyUsed >= budget.DailyTokens {
		return ErrDailyTokenCapExceeded
	}
	return nil
}

// Record consumes tokens against BOTH the daily and monthly buckets after a
// successful call. The daily bucket resets at 00:00 UTC; the monthly bucket
// rolls over on the 1st. INCR + EXPIRE-NX is the standard pattern — set TTL
// only on key creation so the running counter has a stable lifetime.
func (t *TokenCap) Record(ctx context.Context, userID string, tokens int) {
	if userID == "" || tokens <= 0 {
		return
	}
	pipe := t.rdb.Pipeline()
	pipe.IncrBy(ctx, dailyKey(userID), int64(tokens))
	pipe.ExpireNX(ctx, dailyKey(userID), 25*time.Hour)
	pipe.IncrBy(ctx, monthlyKey(userID), int64(tokens))
	pipe.ExpireNX(ctx, monthlyKey(userID), 35*24*time.Hour)
	_, _ = pipe.Exec(ctx)
}

// UsageSnapshot is what the /users/me/usage endpoint returns so the UI can
// render a budget meter ("130K of 200K used today"). Daily and monthly are
// reported independently — power users want to see both.
type UsageSnapshot struct {
	DailyTokensUsed     int `json:"daily_tokens_used"`
	DailyTokensBudget   int `json:"daily_tokens_budget"`
	MonthlyTokensUsed   int `json:"monthly_tokens_used"`
	MonthlyTokensBudget int `json:"monthly_tokens_budget"`
}

// Snapshot reports current usage AND budgets for the user × tier combo.
func (t *TokenCap) Snapshot(ctx context.Context, userID, tier string) UsageSnapshot {
	budget := budgetFor(tier)
	snap := UsageSnapshot{
		DailyTokensBudget:   budget.DailyTokens,
		MonthlyTokensBudget: budget.MonthlyTokens,
	}
	if userID == "" {
		return snap
	}
	pipe := t.rdb.Pipeline()
	dCmd := pipe.Get(ctx, dailyKey(userID))
	mCmd := pipe.Get(ctx, monthlyKey(userID))
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		return snap
	}
	snap.DailyTokensUsed, _ = dCmd.Int()
	snap.MonthlyTokensUsed, _ = mCmd.Int()
	return snap
}

// Remaining is a backwards-compat shim for existing callers that wanted a
// simple (used, budget) pair for the daily window only.
func (t *TokenCap) Remaining(ctx context.Context, userID, tier string) (used, budget int) {
	s := t.Snapshot(ctx, userID, tier)
	return s.DailyTokensUsed, s.DailyTokensBudget
}
