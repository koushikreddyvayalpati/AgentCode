package auth

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/agentcode/backend/pkg/config"
	"github.com/agentcode/backend/pkg/respond"
)

// checkSameOrigin returns nil iff the request's Origin (or, fallback, Referer)
// header matches one of the comma-separated origins in `allowed`.
// Used as a CSRF defence on cookie-authenticated state-changing endpoints
// (currently /auth/refresh). Browsers always populate Origin on POST, so the
// Referer fallback handles Safari-edge cases and HTTPS→HTTPS redirects.
func checkSameOrigin(r *http.Request, allowed string) error {
	got := r.Header.Get("Origin")
	if got == "" {
		got = r.Header.Get("Referer")
	}
	if got == "" {
		return errors.New("missing Origin/Referer")
	}
	u, err := url.Parse(got)
	if err != nil || u.Host == "" {
		return errors.New("invalid Origin/Referer")
	}
	gotOrigin := u.Scheme + "://" + u.Host
	for _, allow := range strings.Split(allowed, ",") {
		if strings.TrimSpace(allow) == gotOrigin {
			return nil
		}
	}
	return fmt.Errorf("origin %q not allowed", gotOrigin)
}

type Handler struct {
	cfg *config.Config
	svc *Service
}

func NewHandler(cfg *config.Config, svc *Service) *Handler {
	return &Handler{cfg: cfg, svc: svc}
}

// JWKS serves the JSON Web Key Set at /.well-known/jwks.json. Third-party
// services validating tokens we issued (Supabase RLS, edge functions, an
// API gateway) can pull the public keys here instead of having a PEM
// configured. Caching is safe at 1 hour — kid only changes on key rotation.
func (h *Handler) JWKS(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_ = json.NewEncoder(w).Encode(h.svc.jwt.JWKS())
}

func (h *Handler) GitHubCallback(w http.ResponseWriter, r *http.Request) {
	code := r.URL.Query().Get("code")
	if code == "" {
		respond.Error(w, http.StatusBadRequest, "missing code parameter")
		return
	}

	pair, err := h.svc.GitHubLogin(r.Context(), code)
	if err != nil {
		slog.Error("github login failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "authentication failed")
		return
	}

	setRefreshCookie(w, pair.RefreshToken)
	respond.JSON(w, http.StatusOK, map[string]any{
		"access_token": pair.AccessToken,
		"user": map[string]string{
			"id":         pair.User.ID,
			"username":   pair.User.Username,
			"avatar_url": pair.User.AvatarURL,
			"tier":       pair.User.Tier,
		},
	})
}

// GitHubTokenCallback accepts a GitHub access_token (already exchanged by NextAuth)
// and returns a backend RS256 JWT. Used by the Next.js server-side auth flow.
func (h *Handler) GitHubTokenCallback(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.AccessToken == "" {
		respond.Error(w, http.StatusBadRequest, "missing access_token")
		return
	}

	pair, err := h.svc.GitHubTokenLogin(r.Context(), body.AccessToken)
	if err != nil {
		slog.Error("github token login failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "authentication failed")
		return
	}

	setRefreshCookie(w, pair.RefreshToken)
	respond.JSON(w, http.StatusOK, map[string]any{
		"access_token": pair.AccessToken,
		"user": map[string]string{
			"id":         pair.User.ID,
			"username":   pair.User.Username,
			"avatar_url": pair.User.AvatarURL,
			"tier":       pair.User.Tier,
		},
	})
}

// GoogleTokenCallback accepts a Google access_token from the frontend
// (NextAuth's Google provider exchanges the auth code server-side and gives
// us the access token) and returns a backend RS256 JWT.
//
// We verify the token by calling Google's userinfo endpoint server-side —
// the frontend can lie about claims, but it can't fake a token Google won't
// honour. This matches the GitHub token-callback pattern.
func (h *Handler) GoogleTokenCallback(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.AccessToken == "" {
		respond.Error(w, http.StatusBadRequest, "missing access_token")
		return
	}

	pair, err := h.svc.GoogleTokenLogin(r.Context(), body.AccessToken)
	if err != nil {
		slog.Error("google token login failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "authentication failed")
		return
	}

	setRefreshCookie(w, pair.RefreshToken)
	respond.JSON(w, http.StatusOK, map[string]any{
		"access_token": pair.AccessToken,
		"user": map[string]string{
			"id":         pair.User.ID,
			"username":   pair.User.Username,
			"avatar_url": pair.User.AvatarURL,
			"tier":       pair.User.Tier,
		},
	})
}

func (h *Handler) Refresh(w http.ResponseWriter, r *http.Request) {
	// CSRF defence: the refresh-token cookie is HttpOnly + SameSite=Strict, so
	// browsers will not send it cross-site under normal conditions. SameSite is
	// the primary defence; the Origin/Referer check is belt-and-braces in case
	// of misconfigured browsers, future spec changes, or non-browser clients
	// that ignore SameSite.
	if err := checkSameOrigin(r, h.cfg.AllowedOrigins); err != nil {
		respond.Error(w, http.StatusForbidden, "cross-origin refresh denied")
		return
	}

	cookie, err := r.Cookie("refresh_token")
	if err != nil {
		respond.Error(w, http.StatusUnauthorized, "no refresh token")
		return
	}

	pair, err := h.svc.Refresh(r.Context(), cookie.Value)
	if err != nil {
		respond.Error(w, http.StatusUnauthorized, "invalid refresh token")
		return
	}

	setRefreshCookie(w, pair.RefreshToken)
	w.Header().Set("Cache-Control", "private, no-store")
	respond.JSON(w, http.StatusOK, map[string]string{
		"access_token": pair.AccessToken,
		"tier":         pair.User.Tier,
		"username":     pair.User.Username,
	})
}

func (h *Handler) Logout(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("refresh_token")
	if err == nil {
		if logoutErr := h.svc.Logout(r.Context(), cookie.Value); logoutErr != nil {
			slog.Error("logout failed", "err", logoutErr)
		}
	}

	// Clear the cookie
	http.SetCookie(w, &http.Cookie{
		Name:     "refresh_token",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
	})

	respond.NoContent(w)
}

func (h *Handler) Me(w http.ResponseWriter, r *http.Request) {
	claims := ClaimsFromCtx(r.Context())
	respond.JSON(w, http.StatusOK, map[string]string{
		"user_id":  claims.UserID,
		"username": claims.Username,
		"tier":     claims.Tier,
	})
}

// DevLogin issues a long-lived token for local development. Only works when ENV=development.
// Accepts optional JSON body: {"username":"foo","tier":"free|pro"}
func (h *Handler) DevLogin(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Env != "development" {
		respond.Error(w, http.StatusNotFound, "not found")
		return
	}

	var body struct {
		Username string `json:"username"`
		Tier     string `json:"tier"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)

	username := body.Username
	if username == "" {
		// Avoid colliding with a common GitHub login like "testuser" (users.username UNIQUE).
		username = "local_dev"
	}
	tier := body.Tier
	if tier != "free" && tier != "pro" && tier != "team" {
		tier = "pro"
	}

	// Derive a stable UUID-shaped user ID from the username so each dev user
	// gets their own isolated profile row instead of sharing one hardcoded ID.
	// Format: 00000000-XXXX-XXXX-XXXX-XXXXXXXXXXXX where X's come from sha256(username).
	hb := sha256.Sum256([]byte(username))
	userID := fmt.Sprintf("00000000-%04x-%04x-%04x-%012x",
		hb[0:2], hb[2:4], hb[4:6], hb[6:12])

	// Ensure the user row exists in the DB so FK constraints on submissions etc. pass.
	canonicalID, err := h.svc.DevUpsert(r.Context(), userID, username, tier)
	if err != nil {
		if errors.Is(err, ErrDevLoginUsernameTaken) {
			respond.Error(w, http.StatusConflict, "username already registered — use another ?username= in dev-login body or sign in with GitHub")
			return
		}
		slog.Error("dev login upsert failed", "err", err, "username", username)
		respond.Error(w, http.StatusInternalServerError, "dev login failed")
		return
	}

	token, err := h.svc.jwt.SignWithTTL(canonicalID, username, tier, 30*24*time.Hour)
	if err != nil {
		respond.Error(w, http.StatusInternalServerError, "token generation failed")
		return
	}
	respond.JSON(w, http.StatusOK, map[string]any{
		"access_token": token,
		"user": map[string]string{
			"id":         canonicalID,
			"username":   username,
			"avatar_url": "https://avatars.githubusercontent.com/u/583231",
			"tier":       tier,
		},
	})
}

func setRefreshCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     "refresh_token",
		Value:    token,
		Path:     "/",
		MaxAge:   int((7 * 24 * time.Hour).Seconds()),
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
	})
}
