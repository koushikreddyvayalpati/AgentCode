package middleware

import (
	"bufio"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"

	"github.com/agentcode/backend/pkg/respond"
)

// Recover catches panics from downstream handlers and returns a 500.
//
// Middleware execution order in main.go:
//   Recover → Logger → RateLimit → (handler)
//
// This means Recover receives the *raw* http.ResponseWriter from net/http.
// Logger (which runs next) wraps it in *responseWriter. By the time a panic
// can happen, the writer passed to the panicking handler is Logger's wrapper.
//
// Strategy: use a simple `headerWritten` flag tracked via a thin non-wrapping
// observer so we never re-wrap the writer and never break Flusher/Hijacker.
func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Track whether the downstream chain wrote headers.
		// We use a wrapper only for observation; we forward every call directly
		// to w so the Flusher/Hijacker interfaces on w remain accessible to
		// type assertions further down the chain.
		obs := &headerObserver{ResponseWriter: w}

		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("panic recovered",
					"panic", rec,
					"path", r.URL.Path,
					"stack", string(debug.Stack()),
				)
				if obs.wrote {
					// Headers already sent — we cannot overwrite the status.
					// The client will see a truncated/partial response body.
					slog.Warn("panic after headers sent — client receives truncated body",
						"path", r.URL.Path,
					)
					return
				}
				respond.Error(obs, http.StatusInternalServerError, "internal error")
			}
		}()

		next.ServeHTTP(obs, r)
	})
}

// headerObserver is a minimal wrapper that tracks whether WriteHeader has been
// called. It re-exposes all optional interfaces (Flusher, Hijacker, Pusher) so
// downstream middleware can still discover and use them via type assertion.
type headerObserver struct {
	http.ResponseWriter
	wrote bool
}

func (o *headerObserver) WriteHeader(status int) {
	o.wrote = true
	o.ResponseWriter.WriteHeader(status)
}

func (o *headerObserver) Write(b []byte) (int, error) {
	o.wrote = true
	return o.ResponseWriter.Write(b)
}

func (o *headerObserver) Flush() {
	if f, ok := o.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (o *headerObserver) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := o.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}
	return nil, nil, http.ErrNotSupported
}

func (o *headerObserver) Push(target string, opts *http.PushOptions) error {
	if p, ok := o.ResponseWriter.(http.Pusher); ok {
		return p.Push(target, opts)
	}
	return http.ErrNotSupported
}
