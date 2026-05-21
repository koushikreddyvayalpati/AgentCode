package middleware

import (
	"bufio"
	"context"
	"log/slog"
	"net"
	"net/http"
	"time"

	chimid "github.com/go-chi/chi/v5/middleware"
)

// Context key for the per-request logger.
type loggerKey struct{}

// LoggerFromContext returns the request-scoped logger (with req_id baked in)
// or the default logger if none was attached. Downstream code calls this
// instead of slog.Default() to get correlated logs across the request span.
func LoggerFromContext(ctx context.Context) *slog.Logger {
	if l, ok := ctx.Value(loggerKey{}).(*slog.Logger); ok {
		return l
	}
	return slog.Default()
}

// WithLogger attaches a logger to a context. Used by the Logger middleware
// to bind the request ID for the lifetime of the request.
func WithLogger(ctx context.Context, l *slog.Logger) context.Context {
	return context.WithValue(ctx, loggerKey{}, l)
}

// responseWriter wraps http.ResponseWriter to capture status + size for logging.
//
// Critical: when embedding http.ResponseWriter we lose optional interfaces like
// http.Flusher (needed for SSE), http.Hijacker (WebSocket), and http.Pusher (HTTP/2).
// The Go net/http handler chain uses interface assertion to discover these, so
// we must re-expose them explicitly on the wrapper; otherwise SSE handlers
// fail with "streaming not supported".
type responseWriter struct {
	http.ResponseWriter
	status      int
	size        int
	wroteHeader bool
}

func (rw *responseWriter) WriteHeader(status int) {
	if rw.wroteHeader {
		return
	}
	rw.wroteHeader = true
	rw.status = status
	rw.ResponseWriter.WriteHeader(status)
}

func (rw *responseWriter) Write(b []byte) (int, error) {
	if !rw.wroteHeader {
		rw.wroteHeader = true
	}
	n, err := rw.ResponseWriter.Write(b)
	rw.size += n
	return n, err
}

// Flush forwards to the underlying writer's Flush if it implements http.Flusher.
// Required for Server-Sent Events and any streaming response.
func (rw *responseWriter) Flush() {
	if f, ok := rw.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Hijack forwards to the underlying writer's Hijack if it implements http.Hijacker.
// Required for WebSocket upgrades.
func (rw *responseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := rw.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}
	return nil, nil, http.ErrNotSupported
}

// Push forwards to the underlying writer's Push if it implements http.Pusher (HTTP/2).
func (rw *responseWriter) Push(target string, opts *http.PushOptions) error {
	if p, ok := rw.ResponseWriter.(http.Pusher); ok {
		return p.Push(target, opts)
	}
	return http.ErrNotSupported
}

func Logger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rw := &responseWriter{ResponseWriter: w, status: http.StatusOK}

		// Inject the chi-generated request ID into a per-request logger
		// stored in context. Downstream slog.InfoContext / slog.ErrorContext
		// calls automatically attach req_id so logs can be correlated across
		// the SSE stream, worker queue, and DB-trigger callbacks.
		reqID := chimid.GetReqID(r.Context())
		if reqID == "" {
			// Should never be empty since chimid.RequestID runs before us,
			// but if it is, generate a short fallback so logs still correlate.
			reqID = "req-" + time.Now().UTC().Format("150405.000")
		}
		logger := slog.Default().With("req_id", reqID)
		r = r.WithContext(WithLogger(r.Context(), logger))

		next.ServeHTTP(rw, r)

		// Top-level access log. IPKeyFn reads CF-Connecting-IP → X-Real-IP →
		// X-Forwarded-For → RemoteAddr so logs contain the real client IP
		// even behind Cloudflare/Nginx proxies.
		logger.Info("request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", rw.status,
			"size", rw.size,
			"latency_ms", time.Since(start).Milliseconds(),
			"ip", IPKeyFn(r),
		)
	})
}
