package auth

import (
	"context"
	"net/http"
	"strings"

	"github.com/agentcode/backend/pkg/respond"
)

// claimsCtxKey is a zero-size unexported struct type used as the context key
// for JWT claims. Using a named struct (not a string) prevents collisions with
// keys from other packages and is the idiomatic pattern from go.dev/blog/context:
// "To avoid key collisions, define an unexported type and use a value of that type."
type claimsCtxKey struct{}

func (s *Service) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bearer := r.Header.Get("Authorization")
		if !strings.HasPrefix(bearer, "Bearer ") {
			respond.Error(w, http.StatusUnauthorized, "missing authorization header")
			return
		}
		tokenStr := strings.TrimPrefix(bearer, "Bearer ")

		claims, err := s.jwt.Verify(tokenStr)
		if err != nil {
			respond.Error(w, http.StatusUnauthorized, "invalid or expired token")
			return
		}

		ctx := context.WithValue(r.Context(), claimsCtxKey{}, claims)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// OptionalAuth extracts JWT claims if a valid Bearer token is present,
// but does not reject the request if no token is provided.
// Used on public endpoints that need tier-aware responses (e.g. problem hints).
func (s *Service) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bearer := r.Header.Get("Authorization")
		if strings.HasPrefix(bearer, "Bearer ") {
			tokenStr := strings.TrimPrefix(bearer, "Bearer ")
			if claims, err := s.jwt.Verify(tokenStr); err == nil {
				ctx := context.WithValue(r.Context(), claimsCtxKey{}, claims)
				r = r.WithContext(ctx)
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Service) RequirePro(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims := ClaimsFromCtx(r.Context())
		if claims == nil {
			respond.Error(w, http.StatusUnauthorized, "not authenticated")
			return
		}
		if claims.Tier != "pro" && claims.Tier != "team" {
			respond.Error(w, http.StatusPaymentRequired, "pro subscription required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func ClaimsFromCtx(ctx context.Context) *Claims {
	c, _ := ctx.Value(claimsCtxKey{}).(*Claims)
	return c
}
