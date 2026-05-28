package claude

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
	"github.com/sony/gobreaker/v2"

	"github.com/agentcode/backend/pkg/config"
	"github.com/agentcode/backend/pkg/metrics"
)

// Client wraps the official Anthropic Go SDK.
// Benefits over raw HTTP:
//   - Built-in retry (3 attempts, exponential backoff) for 429/408/5xx
//   - Per-retry timeout via option.WithRequestTimeout — retries don't burn the parent ctx timeout
//   - Type-safe request/response — no manual JSON marshaling
//   - Native streaming via Messages.NewStreaming() — no manual SSE parsing
//   - *anthropic.Error with RequestID for support debugging
type Client struct {
	ac        *anthropic.Client
	model     anthropic.Model
	maxTokens int64
	// breaker trips when Claude is consistently failing — once open we fail
	// fast for 30s instead of holding goroutines on doomed requests. Stops a
	// single Anthropic incident from cascading into a queue backup.
	breaker   *gobreaker.CircuitBreaker[*anthropic.Message]
	// tokenCap enforces per-user daily budgets — optional, set via WithTokenCap.
	// If nil, no cap is applied (used by the worker for trusted system calls).
	tokenCap  *TokenCap
}

// WithTokenCap attaches a daily-budget enforcer. Returns the same client
// for chaining. Called from main() after the Redis client is available.
func (c *Client) WithTokenCap(tc *TokenCap) *Client {
	c.tokenCap = tc
	return c
}

// CheckUserCap is exposed so handlers can pre-flight a Claude call without
// making the request. Returns ErrTokenCapExceeded if over budget.
func (c *Client) CheckUserCap(ctx context.Context, userID, tier string) error {
	if c.tokenCap == nil {
		return nil
	}
	return c.tokenCap.CheckAndReserve(ctx, userID, tier)
}

// RecordUserTokens deducts after a call. No-op if cap not configured.
func (c *Client) RecordUserTokens(ctx context.Context, userID string, tokens int) {
	if c.tokenCap == nil || userID == "" {
		return
	}
	c.tokenCap.Record(ctx, userID, tokens)
}

// weightedTokens returns a cost-equivalent token count that reflects what
// Anthropic actually bills, so the daily/monthly cap tracks dollars rather
// than raw token throughput. Without this, a heavily-cached interview spends
// 90% of its tokens on cache_read (billed at 10% of input price) but still
// counts at 100% toward the cap — exhausting a Pro user in 2-3 turns despite
// burning only ~$0.10 of actual API cost.
//
// Multipliers per current Sonnet 4.x pricing (input = $3/MTok baseline):
//   input        100% — $3/MTok
//   output       500% — $15/MTok (5× input)
//   cache_read    10% — $0.30/MTok (10% input — the cache hit discount)
//   cache_write  200% — $6/MTok at 1h TTL, which is what cachedTextBlock()
//                       uses everywhere in this codebase. The 5-min tier is
//                       1.25×; if we ever expose a flag to downgrade TTL,
//                       this weight needs to follow.
//
// Net effect on a typical 8K-cache-read turn: was counted as 8K raw, now
// ~800 weighted — Pro users get ~10× more practical headroom without
// changing the published cap value. Total weighted * $3/MTok always equals
// the exact Anthropic charge for that call, by construction.
//
// Integer math: scale by 100, divide at the end. Round to nearest so a
// single-token recording doesn't truncate to zero.
func weightedTokens(input, output, cacheRead, cacheWrite int) int {
	const denom = 100
	weighted := input*100 + output*500 + cacheRead*10 + cacheWrite*200
	return (weighted + denom/2) / denom
}

// ErrRateLimited is returned when Claude responds with HTTP 429.
// The SDK already retries 429s automatically (3 attempts), so callers
// only see this error after all retries are exhausted.
var ErrRateLimited = fmt.Errorf("claude api rate limited")

// ErrTimeout is returned when the per-attempt or context deadline is exceeded.
var ErrTimeout = fmt.Errorf("claude api timeout")

// cachedTextBlock returns a system/tool TextBlockParam marked for ephemeral
// (5-minute) prompt caching. Cached input tokens cost 10% of standard input
// tokens on cache hits, and 125% on cache writes. Net break-even: a single
// reuse within 5 minutes pays for the cache. Beyond 2 reuses → pure savings.
//
// Cache breakpoints have minimums: ~1024 tokens for Sonnet/Opus, ~2048 for
// Haiku. Below that, the API silently treats the block as uncached. We never
// rely on a hit — code stays correct regardless of cache state.
func cachedTextBlock(text string) anthropic.TextBlockParam {
	// 1-hour TTL instead of the 5-minute default. A typical interview runs
	// 45 minutes; 5-minute cache would expire mid-session and force re-write
	// at 125% cost roughly 9 times. With 1-hour TTL we pay the write tax
	// once per session. Write cost is ~2× the 5-min tier but breakeven is
	// 2 reads — every interview hits that easily.
	cc := anthropic.NewCacheControlEphemeralParam()
	cc.TTL = anthropic.CacheControlEphemeralTTLTTL1h
	return anthropic.TextBlockParam{
		Text:         text,
		CacheControl: cc,
	}
}

// logUsage emits a structured log entry AND increments Prometheus counters
// for cache hit/miss + token totals. Single source of truth so monitoring
// never drifts from billing.
func logUsage(callsite string, u anthropic.Usage) {
	cacheRead := int(u.CacheReadInputTokens)
	cacheWrite := int(u.CacheCreationInputTokens)
	input := int(u.InputTokens)
	output := int(u.OutputTokens)
	totalIn := input + cacheRead + cacheWrite
	hitRatio := 0.0
	if totalIn > 0 {
		hitRatio = float64(cacheRead) / float64(totalIn)
	}
	slog.Info("claude usage",
		"call", callsite,
		"input", input,
		"cache_read", cacheRead,
		"cache_write", cacheWrite,
		"output", output,
		"cache_hit_ratio", fmt.Sprintf("%.0f%%", hitRatio*100),
	)
	// Prometheus emission. Counters by kind so we can break down spend.
	if input > 0 {
		metrics.ClaudeTokens.WithLabelValues("input").Add(float64(input))
	}
	if cacheRead > 0 {
		metrics.ClaudeTokens.WithLabelValues("cache_read").Add(float64(cacheRead))
	}
	if cacheWrite > 0 {
		metrics.ClaudeTokens.WithLabelValues("cache_write").Add(float64(cacheWrite))
	}
	if output > 0 {
		metrics.ClaudeTokens.WithLabelValues("output").Add(float64(output))
	}
}

// ErrCircuitOpen surfaces from any Claude call when the breaker is OPEN.
// Callers should treat this as a transient upstream outage — surface to the
// user as 503 / "service degraded" rather than a generic 500.
var ErrCircuitOpen = fmt.Errorf("claude circuit breaker open")

func NewClient(cfg *config.Config) *Client {
	ac := anthropic.NewClient(
		option.WithAPIKey(cfg.ClaudeAPIKey),
		// 3 retries total: handles transient 429, 408, 5xx automatically.
		// Each retry uses a fresh per-retry timeout, not the parent context deadline.
		option.WithMaxRetries(3),
		// 90s per attempt. Interview streams with prompt caching + tool-use
		// loop can chain 2 Claude calls per turn (initial + after tool_result),
		// and large prompts (~2500 tokens with cache + history) generate longer.
		// Was 45s — observed "context deadline exceeded" on multi-iter tool turns.
		// 3 retries × 90s = 270s max, still well inside the HTTP WriteTimeout (7m).
		option.WithRequestTimeout(90*time.Second),
	)

	// Circuit breaker tuned for Claude's typical incident profile:
	// open after 5 failures within a 30s window, stay open 30s, then probe
	// with one half-open request before fully closing. ReadyToTrip ignores
	// 429 (rate limit) — that's per-user not global; the SDK already retries.
	br := gobreaker.NewCircuitBreaker[*anthropic.Message](gobreaker.Settings{
		Name:        "claude",
		MaxRequests: 1,
		Interval:    30 * time.Second,
		Timeout:     30 * time.Second,
		ReadyToTrip: func(counts gobreaker.Counts) bool {
			return counts.ConsecutiveFailures >= 5
		},
		OnStateChange: func(name string, from, to gobreaker.State) {
			slog.Warn("claude circuit breaker state change",
				"name", name, "from", from.String(), "to", to.String())
		},
	})

	return &Client{
		ac:        &ac,
		model:     anthropic.Model(cfg.ClaudeModel),
		maxTokens: int64(cfg.ClaudeMaxTokensEval),
		breaker:   br,
	}
}

// callBreaker wraps anthropic.Messages.New through the circuit breaker.
// Streaming calls are exempt — they manage their own lifecycle and would
// pollute the breaker's success/fail count with token-by-token events.
func (c *Client) callBreaker(ctx context.Context, params anthropic.MessageNewParams) (*anthropic.Message, error) {
	msg, err := c.breaker.Execute(func() (*anthropic.Message, error) {
		return c.ac.Messages.New(ctx, params)
	})
	if err != nil {
		// Classify outcome for the metric so dashboards can break down
		// what's failing (rate limits vs timeouts vs upstream errors).
		var apierr *anthropic.Error
		switch {
		case errors.Is(err, gobreaker.ErrOpenState), errors.Is(err, gobreaker.ErrTooManyRequests):
			metrics.ClaudeCalls.WithLabelValues("circuit_open").Inc()
			return nil, ErrCircuitOpen
		case errors.As(err, &apierr) && apierr.StatusCode == 429:
			metrics.ClaudeCalls.WithLabelValues("rate_limited").Inc()
		case errors.Is(err, context.DeadlineExceeded):
			metrics.ClaudeCalls.WithLabelValues("timeout").Inc()
		default:
			metrics.ClaudeCalls.WithLabelValues("error").Inc()
		}
		return nil, err
	}
	metrics.ClaudeCalls.WithLabelValues("ok").Inc()
	return msg, nil
}
