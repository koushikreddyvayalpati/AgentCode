package middleware

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/agentcode/backend/pkg/respond"
	"github.com/redis/go-redis/v9"
)

// requestCounter provides a per-process monotonic sequence number used as the
// unique ZSET member. This replaces math/rand to eliminate the non-determinism
// that makes load test results non-reproducible, and avoids the (tiny) alloc
// from fmt.Sprintf with a rand int.
var requestCounter atomic.Int64


// SlidingWindowRateLimit implements a Redis-backed sliding window rate limiter.
//
// HORIZONTAL SCALING NOTE: the local in-process bucket approach (L1 before Redis)
// was intentionally removed. With N replicas, each pod would see at most
// safeThreshold×N requests before any Redis check, allowing a limit bypass
// proportional to the replica count. Redis is the only correct distributed counter.
// In production (Fly.io + Upstash co-located), the Redis RTT is ~2-5ms — fast
// enough that the overhead is negligible compared to DB query time.
//
// keyFn extracts the rate limit key from the request.
// limit is the max number of requests per window.
//
// failClosed controls behaviour when Redis is unavailable:
//   - false (fail-open):   let the request through — safe default for low-risk endpoints.
//   - true  (fail-closed): return 429 — required for expensive/abusable endpoints such
//     as /submissions, /sandbox/run, and /interviews/* where a Redis outage would
//     otherwise remove all cost protection exactly when it matters most.
func SlidingWindowRateLimit(rdb *redis.Client, keyFn func(*http.Request) string, limit int, window time.Duration, failClosed ...bool) func(http.Handler) http.Handler {
	closed := len(failClosed) > 0 && failClosed[0]
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := "rl:" + keyFn(r)
			ctx := r.Context()

			count, err := slidingWindowCount(ctx, rdb, key, window, limit)
			if err != nil {
				if closed {
					respond.Error(w, http.StatusTooManyRequests, "rate limit temporarily unavailable — please retry in a moment")
					return
				}
				next.ServeHTTP(w, r)
				return
			}

			if count >= int64(limit) {
				respond.Error(w, http.StatusTooManyRequests, "rate limit exceeded")
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// slidingWindowScript implements a sliding window rate limiter as an atomic Lua script.
//
// The previous pipeline approach had two issues:
//  1. ZADD ran unconditionally — rejected requests still consumed a slot, causing the
//     window to bloat with phantom entries and tighten the effective limit.
//  2. math/rand was used for member uniqueness — non-deterministic and allocates.
//
// The Lua script prunes stale entries, checks the live count, and only records the
// request if it is under the limit. The count returned reflects whether this request
// was admitted (count ≤ limit) or refused (count > limit, no ZADD performed).
//
// KEYS[1]  = sorted set key (prefixed rl:...)
// ARGV[1]  = now (nanoseconds, float string)
// ARGV[2]  = cutoff (nanoseconds, float string) — entries older than this are pruned
// ARGV[3]  = unique member (process counter + timestamp)
// ARGV[4]  = limit (int)
// ARGV[5]  = window TTL in seconds
//
// Returns: current window count AFTER the conditional ZADD.
// If count ≤ limit, the request was recorded; if count > limit, it was not.
var slidingWindowScript = redis.NewScript(`
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[2])
local count = redis.call('ZCARD', KEYS[1])
if count < tonumber(ARGV[4]) then
  redis.call('ZADD', KEYS[1], ARGV[1], ARGV[3])
  redis.call('EXPIRE', KEYS[1], ARGV[5])
  return count + 1
end
return count
`)

func slidingWindowCount(ctx context.Context, rdb *redis.Client, key string, window time.Duration, limit int) (int64, error) {
	now := time.Now()
	nowNs := fmt.Sprintf("%v", float64(now.UnixNano()))
	cutoffNs := fmt.Sprintf("%v", float64(now.Add(-window).UnixNano()))
	// Unique member: monotonic counter + timestamp — no allocations, no randomness.
	member := fmt.Sprintf("%d-%d", requestCounter.Add(1), now.UnixNano())
	windowSecs := int(window.Seconds())

	result, err := slidingWindowScript.Run(ctx, rdb, []string{key}, nowNs, cutoffNs, member, limit, windowSecs).Int64()
	if err != nil {
		return 0, fmt.Errorf("redis sliding window script: %w", err)
	}
	return result, nil
}

// IPKeyFn extracts the real client IP for rate-limit keying.
//
// X-Forwarded-For can contain a comma-separated list of IPs added by each proxy:
//   client, proxy1, proxy2
//
// We take only the first value (the original client). This is still user-controlled
// in the absence of a trusted proxy, so production deployments should configure
// Cloudflare/Nginx to strip and re-add X-Forwarded-For from a trusted source.
// As a second layer, Cloudflare's CF-Connecting-IP is preferred when present.
func IPKeyFn(r *http.Request) string {
	// CF-Connecting-IP is set by Cloudflare and cannot be spoofed by end users.
	if cf := r.Header.Get("CF-Connecting-IP"); cf != "" {
		if ip := net.ParseIP(strings.TrimSpace(cf)); ip != nil {
			return "ip:" + ip.String()
		}
	}

	// X-Forwarded-For: take the first (leftmost) IP only.
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		first := strings.SplitN(xff, ",", 2)[0]
		if ip := net.ParseIP(strings.TrimSpace(first)); ip != nil {
			return "ip:" + ip.String()
		}
	}

	// Fall back to RemoteAddr (host:port or bare IP).
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	return "ip:" + host
}
