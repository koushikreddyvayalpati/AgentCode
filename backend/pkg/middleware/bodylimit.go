package middleware

import (
	"net/http"
)

// MaxBodySize wraps the request body with http.MaxBytesReader so any handler
// that reads r.Body cannot accept more than `n` bytes. Excess data is
// truncated and reading returns *http.MaxBytesError, which most handlers
// surface as a 400.
//
// Different endpoints want different caps:
//   - /submissions (8KB content + metadata)        → 16KB
//   - /interviews/{id}/respond (chat turn)         → 16KB
//   - /sandbox/run (code submission)               → 64KB
//   - /webhooks/stripe (Stripe payload)            → 64KB (already wired)
//
// The default for everything else is set on the router at 1MB so a stray
// large upload can never balloon memory. Per-route caps below that are
// applied via this middleware on specific groups.
func MaxBodySize(n int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, n)
			next.ServeHTTP(w, r)
		})
	}
}
