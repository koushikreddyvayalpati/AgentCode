package middleware

import (
	"log/slog"
	"net/http"
	"os"
	"strings"
)

// CORS builds a middleware from a comma-separated list of allowed origins.
//
// Safety guarantees:
//   - Wildcard "*" is never echoed back with Access-Control-Allow-Credentials.
//   - In production (ENV=production) an empty or wildcard origin list causes a
//     fatal startup abort — misconfigured CORS in prod is worse than not starting.
//   - Effective allowed origins are always logged at startup so they appear in
//     boot logs and can be audited in production observability tooling.
func CORS(allowedOrigins string) func(http.Handler) http.Handler {
	env := os.Getenv("ENV")

	// Build the origin set; strip whitespace from each entry.
	parts := strings.Split(allowedOrigins, ",")
	originSet := make(map[string]struct{}, len(parts))
	for _, o := range parts {
		trimmed := strings.TrimSpace(o)
		if trimmed == "" {
			continue
		}
		if trimmed == "*" {
			// Wildcard is incompatible with credentialed requests (cookies/JWT).
			// Fail hard in production; warn and skip in development.
			if env == "production" {
				slog.Error("CORS: wildcard '*' is not allowed in production with credentials=true — set ALLOWED_ORIGINS to explicit origins")
				os.Exit(1)
			}
			slog.Warn("CORS: wildcard '*' ignored — use explicit origins for credentialed requests")
			continue
		}
		originSet[trimmed] = struct{}{}
	}

	// Refuse to start in production with no valid origins configured.
	if env == "production" && len(originSet) == 0 {
		slog.Error("CORS: ALLOWED_ORIGINS is empty in production — set it to your frontend domain(s)")
		os.Exit(1)
	}

	// Log effective origins once at startup for auditability.
	allowed := make([]string, 0, len(originSet))
	for o := range originSet {
		allowed = append(allowed, o)
	}
	slog.Info("CORS configured", "allowed_origins", allowed)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if _, ok := originSet[origin]; ok {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Idempotency-Key")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
