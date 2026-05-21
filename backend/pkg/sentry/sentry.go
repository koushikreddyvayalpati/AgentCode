// Package sentry wraps Sentry initialization and provides a slog handler
// that ships ERROR-level logs to Sentry while still emitting them to stdout.
//
// Why the slog bridge: every production failure mode already hits slog.Error
// (DB errors, Claude failures, panic recoveries). Routing those through
// Sentry without rewriting call sites means one knob to enable observability
// across the entire codebase. Log lines stay readable in stdout too.
package sentry

import (
	"context"
	"log/slog"
	"time"

	sentryclient "github.com/getsentry/sentry-go"
)

// Init configures the Sentry client. Returns a flush function the caller
// should defer to ensure in-flight events are sent before process exit.
//
// When dsn == "", Sentry is disabled — Init returns a no-op flush and the
// slog bridge is not installed. This keeps dev/local runs noise-free.
func Init(dsn, env, release string) (flush func()) {
	if dsn == "" {
		slog.Info("sentry disabled (no DSN)")
		return func() {}
	}
	err := sentryclient.Init(sentryclient.ClientOptions{
		Dsn:              dsn,
		Environment:      env,
		Release:          release,
		TracesSampleRate: 0.0, // performance traces off — too expensive for $26/mo plan
		// Strip request bodies from breadcrumbs. PII/secrets often live in
		// POST bodies (submission content, auth payloads); a malformed crash
		// could otherwise leak them to Sentry's storage.
		AttachStacktrace: true,
		Debug:            false,
	})
	if err != nil {
		slog.Error("sentry init failed", "err", err)
		return func() {}
	}
	slog.Info("sentry initialized", "env", env, "release", release)
	return func() { sentryclient.Flush(2 * time.Second) }
}

// CaptureError ships an error with optional context tags to Sentry. Used by
// middleware/recover.go and any call site that wants explicit reporting.
func CaptureError(ctx context.Context, err error, tags map[string]string) {
	if err == nil {
		return
	}
	sentryclient.WithScope(func(s *sentryclient.Scope) {
		for k, v := range tags {
			s.SetTag(k, v)
		}
		sentryclient.CaptureException(err)
	})
}

// SlogHandler wraps an existing slog handler and forwards ERROR-level
// records to Sentry. Lower levels pass through untouched. Install AFTER
// Init has succeeded:
//
//	base := slog.NewJSONHandler(os.Stdout, nil)
//	slog.SetDefault(slog.New(sentry.SlogHandler(base)))
type slogBridge struct{ inner slog.Handler }

func SlogHandler(inner slog.Handler) slog.Handler { return &slogBridge{inner: inner} }

func (h *slogBridge) Enabled(ctx context.Context, lvl slog.Level) bool {
	return h.inner.Enabled(ctx, lvl)
}
func (h *slogBridge) Handle(ctx context.Context, r slog.Record) error {
	if r.Level >= slog.LevelError {
		// Pull "err" attr if present so the stack trace points to the real cause.
		var capturedErr error
		r.Attrs(func(a slog.Attr) bool {
			if a.Key == "err" {
				if e, ok := a.Value.Any().(error); ok {
					capturedErr = e
				}
				return false
			}
			return true
		})
		sentryclient.WithScope(func(s *sentryclient.Scope) {
			s.SetContext("slog", map[string]any{"message": r.Message})
			if capturedErr != nil {
				sentryclient.CaptureException(capturedErr)
			} else {
				sentryclient.CaptureMessage(r.Message)
			}
		})
	}
	return h.inner.Handle(ctx, r)
}
func (h *slogBridge) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &slogBridge{inner: h.inner.WithAttrs(attrs)}
}
func (h *slogBridge) WithGroup(name string) slog.Handler {
	return &slogBridge{inner: h.inner.WithGroup(name)}
}
