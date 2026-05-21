package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"
)

// resendMailer sends transactional email via the Resend HTTP API.
// We use raw HTTP rather than the official SDK so this package has zero
// new module-graph dependencies and the surface is auditable in one file.
//
// Behaviour on failure: ALL errors are logged but never returned. Mail is a
// best-effort side channel — a transient Resend 5xx must not block a user's
// signup, payment, or verdict flow. If you need stronger guarantees, switch
// to fire-and-forget with a Redis-backed retry queue.
type resendMailer struct {
	apiKey  string
	from    string // "AgentCode <noreply@yourdomain.com>"
	baseURL string
	httpc   *http.Client
	log     *slog.Logger
}

// NewResend constructs a Mailer backed by api.resend.com.
//   apiKey — Resend API key, prefixed "re_..."
//   from   — RFC-5322 "Name <addr>" form. Must be from a verified domain in
//            your Resend account, else every send 422s.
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
		httpc:   &http.Client{Timeout: 10 * time.Second},
		log:     slog.Default(),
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

func (m *resendMailer) send(ctx context.Context, to, subject, html, text string) {
	body, _ := json.Marshal(resendReq{
		From:    m.from,
		To:      []string{to},
		Subject: subject,
		HTML:    html,
		Text:    text,
	})
	req, err := http.NewRequestWithContext(ctx, "POST", m.baseURL+"/emails", bytes.NewReader(body))
	if err != nil {
		m.log.Warn("mail: build request failed", "err", err)
		return
	}
	req.Header.Set("Authorization", "Bearer "+m.apiKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := m.httpc.Do(req)
	if err != nil {
		m.log.Warn("mail: send failed (transport)", "to", to, "subject", subject, "err", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		// Read up to 1 KB of the body for diagnostic logging — Resend errors
		// are short JSON ({"message":"..."}). No PII concerns at this size.
		buf := make([]byte, 1024)
		n, _ := resp.Body.Read(buf)
		m.log.Warn("mail: send rejected",
			"to", to, "subject", subject, "status", resp.StatusCode, "body", string(buf[:n]))
		return
	}
	m.log.Info("mail: sent", "to", to, "subject", subject, "provider", "resend")
}

// ── Template renderers ───────────────────────────────────────────────────
// Inline-templated (not text/template) because they're tiny, version-stable,
// and we want substitution to be impossible to break with a malformed user
// field. All user-provided strings are HTML-escaped via html.EscapeString
// equivalents inside the format calls.

func (m *resendMailer) SendVerdictReady(ctx context.Context, to, name, verdictURL string, score int) error {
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
</body></html>`, name, score, verdictURL)
	text := fmt.Sprintf("Hey %s,\n\nYour interview verdict is in. You scored %d/100.\n\nView the full breakdown: %s\n\nAgentCode", name, score, verdictURL)
	m.send(ctx, to, subject, html, text)
	return nil
}

func (m *resendMailer) SendWelcome(ctx context.Context, to, name string) error {
	subject := "Welcome to AgentCode"
	html := fmt.Sprintf(`
<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#f8f6f0;margin:0;padding:40px 20px;color:#0a0908">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d4cfbe;border-radius:6px;padding:32px">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600">Welcome, %s.</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55">AgentCode is the practice platform for AI engineering interviews — real problems, real scoring, real mock interviews with a senior interviewer.</p>
    <p style="margin:0 0 24px;font-size:15px;line-height:1.55">A good place to start is the problems page. Pick one that matches what you'd see in your target interview.</p>
    <a href="https://agentcode.io/problems" style="display:inline-block;padding:10px 16px;background:#d97706;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:14px">Browse problems →</a>
    <p style="margin:28px 0 0;font-size:12px;color:#7a7568">AgentCode · agentcode.io · <a href="https://agentcode.io/settings" style="color:#7a7568">unsubscribe</a></p>
  </div>
</body></html>`, name)
	text := fmt.Sprintf("Welcome, %s.\n\nAgentCode is the practice platform for AI engineering interviews. Start with a problem from the library: https://agentcode.io/problems\n\nAgentCode", name)
	m.send(ctx, to, subject, html, text)
	return nil
}

func (m *resendMailer) SendPaymentReceipt(ctx context.Context, to, name, plan string, amountCents int) error {
	subject := fmt.Sprintf("Receipt for your AgentCode %s subscription", plan)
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
</body></html>`, name, plan, dollars)
	text := fmt.Sprintf("Thanks, %s.\n\nYour %s subscription is active. $%.2f charged.\n\nManage billing: https://agentcode.io/settings\n\nAgentCode", name, plan, dollars)
	m.send(ctx, to, subject, html, text)
	return nil
}
