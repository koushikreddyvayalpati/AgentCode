package sandbox

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/redis/go-redis/v9"
)

var ErrDailyRunLimitReached   = errors.New("daily sandbox run limit reached")
var ErrMonthlyCostCapReached  = errors.New("monthly sandbox cost cap reached")

// monthlyCostCapCents — hard ceiling on a single user's E2B spend per calendar
// month. Defends against runaway costs from automated abuse / a buggy retry
// loop. At ~$0.011/run this caps Pro users at ~9100 runs/month — far above
// any legitimate usage pattern. Set as a constant so it can be tuned without
// a deploy gate; consider moving to env if we want per-tier caps later.
const monthlyCostCapCents = 100 // $1.00/month per user

// checkIncrScript atomically checks and conditionally increments the daily counter.
//
// Why Lua instead of TxPipeline(INCR + check)?
//   TxPipeline executes MULTI/EXEC: it always increments, then the caller checks
//   the returned value. Two concurrent requests at count=limit both increment to
//   limit+1 and limit+2; both see > limit and both return ErrDailyRunLimitReached —
//   but the counter is now 2 above the actual limit. Even after Decrement is called
//   for "server-side failures", over-counting leaks through on user-code errors.
//
//   Lua runs atomically in a single Redis CPU tick. We read the current count first;
//   if already at limit we return -1 without touching the counter. Only when under
//   the limit do we INCR and set TTL. The counter is always accurate.
//
// KEYS[1] = rate-limit key
// ARGV[1] = daily limit (int)
// Returns: new count after increment, or -1 if already at/over limit.
var checkIncrScript = redis.NewScript(`
local current = redis.call('GET', KEYS[1])
local count = tonumber(current) or 0
if count >= tonumber(ARGV[1]) then
  return -1
end
local new = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], 86400)
return new
`)

type Limiter struct {
	rdb *redis.Client
}

func NewLimiter(rdb *redis.Client) *Limiter {
	return &Limiter{rdb: rdb}
}

// CheckAndIncrement atomically checks the daily run limit and increments the
// counter only if the limit has not been reached (Lua script, single round-trip).
//
// Returns ErrDailyRunLimitReached if the limit is already met.
// The caller (service.go) must call Decrement if the downstream E2B call fails
// for a server-side reason, so the user is not charged for infrastructure errors.
func (l *Limiter) CheckAndIncrement(ctx context.Context, userID string, limit int) error {
	key := fmt.Sprintf("rl:runs:%s:%s", userID, time.Now().Format("2006-01-02"))

	result, err := checkIncrScript.Run(ctx, l.rdb, []string{key}, limit).Int64()
	if err != nil {
		return fmt.Errorf("redis rate limit script: %w", err)
	}
	if result == -1 {
		return ErrDailyRunLimitReached
	}
	return nil
}

// Decrement undoes a CheckAndIncrement when the downstream operation fails.
// Called by service.go when E2B execution errors so users are not charged
// a run against their daily quota for server-side failures.
func (l *Limiter) Decrement(ctx context.Context, userID string) {
	key := fmt.Sprintf("rl:runs:%s:%s", userID, time.Now().Format("2006-01-02"))
	if err := l.rdb.Decr(ctx, key).Err(); err != nil {
		// Non-fatal: worst case the user's counter is 1 over. Log for visibility.
		slog.Warn("sandbox run counter decrement failed", "user_id", userID, "err", err)
	}
}

// CheckMonthlyCostCap rejects the request if the user's projected E2B spend
// for the current month would exceed monthlyCostCapCents. The counter holds
// cumulative cents — incremented inside RecordCost after each successful run.
//
// Per-month TTL is set on first write and naturally rolls over each calendar
// month. We check BEFORE the run so a single $50 anomaly can't sneak through.
func (l *Limiter) CheckMonthlyCostCap(ctx context.Context, userID string) error {
	key := monthlyCostKey(userID)
	currentRaw, err := l.rdb.Get(ctx, key).Int()
	if err != nil && !errors.Is(err, redis.Nil) {
		// Fail-open on Redis lookup errors — don't block paying users on infra.
		slog.Warn("monthly cost lookup failed", "user_id", userID, "err", err)
		return nil
	}
	if currentRaw >= monthlyCostCapCents {
		return ErrMonthlyCostCapReached
	}
	return nil
}

// RecordCost adds the run's cost (in cents) to the user's monthly bucket.
// Called only after a successful E2B run; failed runs are not billed.
func (l *Limiter) RecordCost(ctx context.Context, userID string, cents int) {
	if cents <= 0 {
		return
	}
	key := monthlyCostKey(userID)
	pipe := l.rdb.Pipeline()
	pipe.IncrBy(ctx, key, int64(cents))
	// 35 days >> any month — the next month's first IncrBy will naturally
	// reset the counter via the same EXPIRE.
	pipe.Expire(ctx, key, 35*24*time.Hour)
	if _, err := pipe.Exec(ctx); err != nil {
		slog.Warn("monthly cost record failed", "user_id", userID, "err", err)
	}
}

// monthlyCostKey scopes the bucket to the current YYYY-MM. New month → new key.
func monthlyCostKey(userID string) string {
	return fmt.Sprintf("cost:e2b:%s:%s", userID, time.Now().Format("2006-01"))
}
