package users

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/quota"
	"github.com/agentcode/backend/pkg/respond"
	"github.com/go-chi/chi/v5"
)

type Handler struct {
	svc      *Service
	tokenCap *claude.TokenCap
	quota    *quota.Limiter
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) WithTokenCap(tc *claude.TokenCap) *Handler {
	h.tokenCap = tc
	return h
}

func (h *Handler) WithQuota(q *quota.Limiter) *Handler {
	h.quota = q
	return h
}

// MyUsage returns the user's primary usage — interviews used this month
// (count-based) and submissions used today + this month (count-based). The
// count-based limits are the user-facing, marketable numbers. Token caps
// remain as silent backstops and aren't surfaced here anymore.
func (h *Handler) MyUsage(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	if h.quota == nil {
		respond.JSON(w, http.StatusOK, quota.UsageSnapshot{Tier: claims.Tier})
		return
	}
	snap, err := h.svc.GetUsage(r.Context(), claims.UserID, h.quota)
	if errors.Is(err, ErrNotFound) {
		respond.Error(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		slog.Error("get usage failed", "user_id", claims.UserID, "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	respond.JSON(w, http.StatusOK, snap)
}

func (h *Handler) Me(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	profile, err := h.svc.GetMe(r.Context(), claims.UserID)
	if err != nil {
		slog.Error("get me failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, profile)
}

// ExportMe handles GET /api/v1/users/me/export — GDPR right to data portability.
//
// Returns a single JSON document containing every row keyed to the user's
// account: profile, submissions (with feedback), interview transcripts, sandbox
// runs, skill scores, and stats. Sets Content-Disposition so browsers offer a
// "save as" dialog (the file name encodes the user and current date so the
// downloaded blob is self-describing).
//
// Rate-limit budget: this endpoint runs N queries (one per related table); we
// cap the daily call budget upstream at 1 export/24h via a Redis counter the
// service layer enforces, so a misclick can't DoS the DB.
func (h *Handler) ExportMe(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	doc, err := h.svc.ExportMe(r.Context(), claims.UserID)
	if err != nil {
		slog.Error("data export failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition",
		`attachment; filename="agentcode-export-`+claims.UserID[:8]+`.json"`)
	_ = json.NewEncoder(w).Encode(doc)
}

// DeleteMe handles DELETE /api/v1/users/me — GDPR right to erasure.
//
// Deletion semantics:
//  1. The user row is removed; ON DELETE CASCADE cleans up submissions,
//     sandbox_runs, skill_scores, user_problem_stats, streaks, daily_entries,
//     and interview_sessions in one transaction.
//  2. Stripe subscription is cancelled separately by the billing service so
//     the deletion does NOT race with the next webhook.
//  3. The refresh-token cookie is cleared; the access token continues to
//     validate until its 15-minute TTL expires (acceptable — no further
//     authenticated reads can succeed because the user row is gone).
//
// Idempotent: a second call returns 204 even if the user is already deleted.
func (h *Handler) DeleteMe(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	if err := h.svc.DeleteMe(r.Context(), claims.UserID); err != nil {
		slog.Error("delete account failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	// Clear the refresh-token cookie so the browser doesn't keep retrying.
	http.SetCookie(w, &http.Cookie{
		Name:     "refresh_token",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteStrictMode,
	})

	w.WriteHeader(http.StatusNoContent)
}

// GetMyCalendar returns the authenticated user's 365-day streak calendar.
func (h *Handler) GetMyCalendar(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	w.Header().Set("Cache-Control", "private, no-store")

	days, err := h.svc.GetCalendar(r.Context(), claims.UserID, true)
	if err != nil {
		slog.Error("get calendar failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}
	respond.JSON(w, http.StatusOK, map[string]any{"calendar": days})
}

// GetCalendarByUsername returns a public user's 365-day streak calendar.
func (h *Handler) GetCalendarByUsername(w http.ResponseWriter, r *http.Request) {
	username := chi.URLParam(r, "username")

	profile, err := h.svc.GetByUsername(r.Context(), username)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "user not found")
			return
		}
		slog.Error("get user for calendar failed", "err", err, "username", username)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	days, err := h.svc.GetCalendar(r.Context(), profile.ID, false)
	if err != nil {
		slog.Error("get calendar failed", "err", err, "username", username)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}
	respond.JSON(w, http.StatusOK, map[string]any{"calendar": days})
}

// MySubmissions handles GET /api/v1/users/me/submissions
// Query params:
//   - status=pass|fail|error|pending  (optional, default = all)
//   - limit=20                        (max 50)
//   - offset=0
func (h *Handler) MySubmissions(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	statusFilter := r.URL.Query().Get("status")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if limit <= 0 {
		limit = 20
	}

	history, err := h.svc.ListSubmissions(r.Context(), claims.UserID, statusFilter, limit, offset)
	if err != nil {
		slog.Error("list submissions failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}
	respond.JSON(w, http.StatusOK, history)
}

// UpdateTrack handles PATCH /api/v1/users/me/track
// Body: { "track": "react_agent" }  or { "track": "" } to clear.
func (h *Handler) UpdateTrack(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	var body struct {
		Track string `json:"track"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		respond.Error(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := h.svc.UpdateTrack(r.Context(), claims.UserID, body.Track); err != nil {
		if errors.Is(err, ErrInvalidTrack) {
			respond.Error(w, http.StatusBadRequest, "unknown track — must be a valid category or company track")
			return
		}
		slog.Error("update track failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, map[string]string{"selected_track": body.Track})
}

func (h *Handler) GetByUsername(w http.ResponseWriter, r *http.Request) {
	username := chi.URLParam(r, "username")

	profile, err := h.svc.GetByUsername(r.Context(), username)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "user not found")
			return
		}
		slog.Error("get user failed", "err", err, "username", username)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, profile)
}
