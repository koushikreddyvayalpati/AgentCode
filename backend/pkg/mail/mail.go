// Package mail defines a transactional-email interface and a default no-op
// sender used until a provider (Resend / Postmark / SES) is wired up.
//
// The interface deliberately keeps the surface tiny: callers only need to
// know "send a templated email to this user". Provider-specific concepts
// (sandbox vs. live, IP pools, dedicated domains, suppression lists) stay
// inside provider implementations.
//
// Switching providers is a one-line change in main.go:
//
//	mailer := mail.NewResend(cfg.ResendAPIKey)   // production
//	mailer := mail.NewLogOnly(slog.Default())    // staging / preview
//	mailer := mail.NewNoop()                     // tests, current default
package mail

import (
	"context"
	"log/slog"
)

// Mailer is the single port through which the rest of the codebase sends
// transactional email. Use a small set of named methods (not a generic
// Send(subject, body)) so each call site is auditable and so we can change
// templates centrally without touching callers.
type Mailer interface {
	// SendVerdictReady notifies a user that their interview / submission
	// evaluation has finished. Typically the most-engagement-driving email.
	SendVerdictReady(ctx context.Context, to, name, verdictURL string, score int) error

	// SendWelcome lands at signup completion.
	SendWelcome(ctx context.Context, to, name string) error

	// SendPaymentReceipt confirms a successful Pro subscription charge.
	// Stripe also sends its own receipt; this is the branded version.
	SendPaymentReceipt(ctx context.Context, to, name, plan string, amountCents int) error
}

// ─── Default no-op implementation ────────────────────────────────────────
//
// Used until a real provider is configured. Logs at Info so the dev still
// sees what *would* have been sent. Returning nil rather than an error keeps
// product flows green during development; we never want signup to fail just
// because Resend isn't wired.

type noopMailer struct {
	log *slog.Logger
}

// NewNoop returns a Mailer that logs every send and returns nil.
// The log line includes the recipient + template name only — never PII like
// scores or dollar amounts (even though those are technically in the call) —
// so developer logs don't end up containing user data.
func NewNoop() Mailer {
	return &noopMailer{log: slog.Default()}
}

func (m *noopMailer) SendVerdictReady(_ context.Context, to, _, _ string, _ int) error {
	m.log.Info("mail (noop) verdict_ready", "to", to)
	return nil
}

func (m *noopMailer) SendWelcome(_ context.Context, to, _ string) error {
	m.log.Info("mail (noop) welcome", "to", to)
	return nil
}

func (m *noopMailer) SendPaymentReceipt(_ context.Context, to, _, _ string, _ int) error {
	m.log.Info("mail (noop) payment_receipt", "to", to)
	return nil
}
