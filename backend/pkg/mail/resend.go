package mail

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"time"
)

// resendMailer sends transactional email via the Resend HTTP API.
// We use raw HTTP rather than the official SDK so this package has zero new
// module-graph dependencies and the surface is auditable in one file.
//
// Production properties:
//   - HTML-escapes every user-controlled substitution before insertion so a
//     hostile display name can't inject script tags into the receipt email.
//   - Retries on transient failures (network, 408/425/429/5xx) up to 3 attempts
//     with full-jitter exponential backoff capped at 8s. Permanent rejections
//     (4xx other than 408/425/429) fail fast — no point retrying a bad
//     payload.
//   - Idempotency-Key header derived from (recipient + template + key fields)
//     so a Stripe webhook retry doesn't double-send a receipt. Resend dedupes
//     on this key for 24h.
//   - All errors are logged but never returned. Mail is a best-effort side
//     channel — a Resend outage must not block signup / payment / verdict.
//
// Future hardening (not blocking launch):
//   - Async send via Redis queue when latency-sensitive flows can't afford
//     a 10s blocking call on a degraded provider.
//   - Suppression-list check before send once unsubscribe is wired.
type resendMailer struct {
	apiKey  string
	from    string // "AgentCode <noreply@yourdomain.com>"
	baseURL string
	httpc   *http.Client
	log     *slog.Logger
}

// NewResend constructs a Mailer backed by api.resend.com.
//
//	apiKey — Resend API key, prefixed "re_..."
//	from   — RFC-5322 "Name <addr>" form. Must be from a verified domain in
//	         your Resend account, else every send 422s.
func NewResend(apiKey, from string) Mailer {
	if apiKey == "" || from == "" {
		// Fall back gracefully — never crash startup over an unconfigured mailer.
		slog.Warn("mail: Resend not configured (missing apiKey/from); using no-op")
		return NewNoop()
	}
	return &resendMailer{
		apiKey:  apiKey,
		from:    from,
		baseURL: "https://api.resend.com",
		// 10s per attempt, not for the whole retry sequence. Each retry gets
		// a fresh deadline so a single hung connection can't poison the lot.
		httpc: &http.Client{Timeout: 10 * time.Second},
		log:   slog.Default(),
	}
}

// resendReq matches https://resend.com/docs/api-reference/emails/send-email
type resendReq struct {
	From    string   `json:"from"`
	To      []string `json:"to"`
	Subject string   `json:"subject"`
	HTML    string   `json:"html,omitempty"`
	Text    string   `json:"text,omitempty"`
}

// transient HTTP statuses worth retrying. Anything else (400/401/403/422)
// indicates a permanent problem with the payload or auth — retrying just
// burns API quota and delays the eventual log line.
var transientStatuses = map[int]struct{}{
	408: {}, // request timeout
	425: {}, // too early
	429: {}, // rate limited
	500: {}, // upstream error
	502: {}, // bad gateway
	503: {}, // service unavailable
	504: {}, // gateway timeout
}

// idempotencyKey derives a deterministic key from the fields that identify
// "this same email." Two calls with identical fields yield identical keys,
// so a Stripe webhook retry that re-fires SendPaymentReceipt with the same
// (to, plan, amountCents) produces the same key, and Resend dedupes.
// Different recipients or different templates produce different keys so
// distinct emails are not collapsed.
func idempotencyKey(parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		_, _ = h.Write([]byte(p))
		_, _ = h.Write([]byte{0}) // null delim so "ab"+"c" ≠ "a"+"bc"
	}
	return hex.EncodeToString(h.Sum(nil))[:32] // first 128 bits is plenty
}

// send POSTs a single email with retries. `idemKey` is optional; pass empty
// string for emails that don't need dedup (e.g. one-off admin notifications).
// Logs the outcome at the end regardless — we never return errors because
// mail is a best-effort side channel.
func (m *resendMailer) send(ctx context.Context, to, subject, htmlBody, text, idemKey string) {
	body, err := json.Marshal(resendReq{
		From:    m.from,
		To:      []string{to},
		Subject: subject,
		HTML:    htmlBody,
		Text:    text,
	})
	if err != nil {
		// Marshal of a fixed-shape struct only fails on impossible inputs
		// (NaN floats etc). Log defensively and bail.
		m.log.Warn("mail: marshal failed", "to", to, "subject", subject, "err", err)
		return
	}

	const maxAttempts = 3
	var lastErr error
	for attempt := 0; attempt < maxAttempts; attempt++ {
		// Per-attempt context with the client's own 10s timeout — derived from
		// the request ctx so an upstream cancel still propagates.
		req, rerr := http.NewRequestWithContext(ctx, "POST", m.baseURL+"/emails", bytes.NewReader(body))
		if rerr != nil {
			// Only happens on malformed URL — won't get better with a retry.
			m.log.Warn("mail: build request failed", "err", rerr)
			return
		}
		req.Header.Set("Authorization", "Bearer "+m.apiKey)
		req.Header.Set("Content-Type", "application/json")
		if idemKey != "" {
			// Resend honours Idempotency-Key for 24h on the /emails endpoint.
			req.Header.Set("Idempotency-Key", idemKey)
		}

		resp, derr := m.httpc.Do(req)
		if derr != nil {
			// Network-level failure (DNS, TCP reset, timeout). Retry.
			lastErr = derr
			if ctx.Err() != nil || attempt == maxAttempts-1 {
				m.log.Warn("mail: send failed (transport)",
					"to", to, "subject", subject, "attempts", attempt+1, "err", derr)
				return
			}
			m.sleep(ctx, backoff(attempt))
			continue
		}

		// Read a bounded amount of the body for diagnostic logging. Resend
		// errors are short JSON; cap at 1 KB so a misbehaving response
		// can't fill our log pipeline.
		buf, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		_ = resp.Body.Close()

		if resp.StatusCode < 300 {
			m.log.Info("mail: sent",
				"to", to, "subject", subject, "provider", "resend",
				"status", resp.StatusCode, "attempts", attempt+1)
			return
		}

		// Categorise the failure.
		if _, transient := transientStatuses[resp.StatusCode]; !transient {
			// Permanent rejection — bad payload, suppressed recipient,
			// missing domain verification. Don't retry; just log loudly.
			m.log.Warn("mail: rejected (permanent)",
				"to", to, "subject", subject,
				"status", resp.StatusCode, "body", string(buf))
			return
		}

		lastErr = fmt.Errorf("status %d: %s", resp.StatusCode, string(buf))
		if attempt == maxAttempts-1 {
			break
		}
		// Honour Retry-After when Resend sends one; otherwise exp-jitter.
		wait := backoff(attempt)
		if ra := resp.Header.Get("Retry-After"); ra != "" {
			if parsed, perr := time.ParseDuration(ra + "s"); perr == nil && parsed > 0 {
				wait = parsed
			}
		}
		m.sleep(ctx, wait)
	}

	m.log.Warn("mail: send exhausted retries",
		"to", to, "subject", subject, "attempts", maxAttempts, "last_err", lastErr)
}

// sleep respects context cancellation so an unmounted goroutine doesn't
// block the worker pool for the full backoff window.
func (m *resendMailer) sleep(ctx context.Context, d time.Duration) {
	select {
	case <-time.After(d):
	case <-ctx.Done():
	}
}

// backoff returns a full-jitter delay (AWS Architecture Blog patterns).
// Full jitter avoids retry storms when many mail sends hit a 5xx at once.
// Capped at 8s so a request thread doesn't block longer than the user
// would reasonably wait for the parent operation.
func backoff(attempt int) time.Duration {
	const baseMs = 200
	const capMs = 8_000
	max := baseMs << attempt
	if max > capMs {
		max = capMs
	}
	return time.Duration(rand.IntN(max)) * time.Millisecond
}

// ── Template renderers ───────────────────────────────────────────────────
// Inline-templated (not text/template) because they're tiny, version-stable,
// and we want substitution to be impossible to break with a malformed user
// field. Every user-supplied substitution is run through html.EscapeString
// for the HTML body so a hostile display name like
//
//	<img src=x onerror=alert(1)>
//
// becomes literal text rather than executable markup in the recipient's
// email client. The text body is fine — text/plain has no executable
// surface — but we still keep substitutions terse so a 5 KB display name
// can't blow up the message size.

// esc is shorthand for HTML-escaped substitution. Keeps templates legible.
func esc(s string) string { return html.EscapeString(s) }

// trunc bounds untrusted text fields so a hostile or accidentally-long
// display name can't bloat email size past Resend's per-payload limits.
func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

func (m *resendMailer) SendVerdictReady(ctx context.Context, to, name, verdictURL string, score int) error {
	safeName := esc(trunc(name, 80))
	subject := fmt.Sprintf("Your AgentCode verdict is ready (%d/100)", score)
	html := fmt.Sprintf(`
<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#f8f6f0;margin:0;padding:40px 20px;color:#0a0908">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d4cfbe;border-radius:6px;padding:32px">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600">Hey %s,</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55">Your interview verdict is in. You scored <strong>%d / 100</strong>.</p>
    <p style="margin:0 0 24px;font-size:15px;line-height:1.55">Click through to see the dimension breakdown and feedback.</p>
    <a href="%s" style="display:inline-block;padding:10px 16px;background:#d97706;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:14px">View verdict →</a>
    <p style="margin:28px 0 0;font-size:12px;color:#7a7568">AgentCode · agentcode.io</p>
  </div>
</body></html>`, safeName, score, esc(verdictURL))
	text := fmt.Sprintf("Hey %s,\n\nYour interview verdict is in. You scored %d/100.\n\nView the full breakdown: %s\n\nAgentCode", trunc(name, 80), score, verdictURL)

	// Idempotency: each unique verdict URL is a unique event. A retry of
	// the same verdict won't double-send.
	key := idempotencyKey("verdict_ready", to, verdictURL)
	m.send(ctx, to, subject, html, text, key)
	return nil
}

func (m *resendMailer) SendWelcome(ctx context.Context, to, name string) error {
	safeName := esc(trunc(name, 80))
	subject := "Welcome to AgentCode"
	html := fmt.Sprintf(`
<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#f8f6f0;margin:0;padding:40px 20px;color:#0a0908">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d4cfbe;border-radius:6px;padding:32px">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600">Welcome, %s.</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55">AgentCode is the practice platform for AI engineering interviews. Real problems, real scoring, real mock interviews with a senior interviewer.</p>
    <p style="margin:0 0 24px;font-size:15px;line-height:1.55">A good place to start is the problems page. Pick one that matches what you'd see in your target interview.</p>
    <a href="https://agentcode.io/problems" style="display:inline-block;padding:10px 16px;background:#d97706;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:14px">Browse problems →</a>
    <p style="margin:28px 0 0;font-size:12px;color:#7a7568">AgentCode · agentcode.io · <a href="https://agentcode.io/settings" style="color:#7a7568">unsubscribe</a></p>
  </div>
</body></html>`, safeName)
	text := fmt.Sprintf("Welcome, %s.\n\nAgentCode is the practice platform for AI engineering interviews. Start with a problem from the library: https://agentcode.io/problems\n\nAgentCode", trunc(name, 80))

	// Idempotency: one welcome per recipient, ever. Re-running signup never
	// double-welcomes.
	key := idempotencyKey("welcome", to)
	m.send(ctx, to, subject, html, text, key)
	return nil
}

func (m *resendMailer) SendPaymentReceipt(ctx context.Context, to, name, plan string, amountCents int) error {
	safeName := esc(trunc(name, 80))
	safePlan := esc(trunc(plan, 32))
	subject := fmt.Sprintf("Receipt for your AgentCode %s subscription", trunc(plan, 32))
	dollars := float64(amountCents) / 100
	html := fmt.Sprintf(`
<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#f8f6f0;margin:0;padding:40px 20px;color:#0a0908">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d4cfbe;border-radius:6px;padding:32px">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600">Thanks, %s.</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55">Your <strong>%s</strong> subscription is active. We've charged <strong>$%.2f</strong>.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55">You now have access to 20 mock interviews/month, 300 submissions/month, the full problem library, voice-mode, transcript exports, and the skill radar.</p>
    <a href="https://agentcode.io/settings" style="display:inline-block;padding:10px 16px;background:#d97706;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:14px">Manage billing →</a>
    <p style="margin:28px 0 0;font-size:12px;color:#7a7568">AgentCode · agentcode.io · A Stripe receipt with detailed line items will follow.</p>
  </div>
</body></html>`, safeName, safePlan, dollars)
	text := fmt.Sprintf("Thanks, %s.\n\nYour %s subscription is active. $%.2f charged.\n\nManage billing: https://agentcode.io/settings\n\nAgentCode", trunc(name, 80), trunc(plan, 32), dollars)

	// Idempotency: critical for receipts. Stripe retries webhooks on any
	// 5xx, and we don't want a paying customer to receive 3 receipt emails
	// because the DB upsert flapped. Key includes the amount so a renewal
	// (same plan, new charge) still goes through.
	key := idempotencyKey("payment_receipt", to, plan, fmt.Sprintf("%d", amountCents))
	m.send(ctx, to, subject, html, text, key)
	return nil
}

// Sentinel for callers that want to detect "no mailer configured" without
// poking at concrete types. Currently nothing uses it but it's cheap to
// expose for future flow gates ("can't ship a campaign without a real mailer").
var ErrMailerUnconfigured = errors.New("mail: no provider configured")
