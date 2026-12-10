package leaderboard

import (
	"log/slog"
	"net/http"
	"strconv"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/respond"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) Global(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	entries, err := h.svc.GetGlobal(r.Context(), limit, offset)
	if err != nil {
		slog.Error("get global leaderboard failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, map[string]any{
		"leaderboard": entries,
		"count":       len(entries),
	})
}

func (h *Handler) Daily(w http.ResponseWriter, r *http.Request) {
	entries, err := h.svc.GetDaily(r.Context())
	if err != nil {
		slog.Error("get daily leaderboard failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, map[string]any{
		"daily_leaderboard": entries,
		"count":             len(entries),
	})
}

// DailyChallenge returns today's featured problem (not the daily leaderboard).
func (h *Handler) DailyChallenge(w http.ResponseWriter, r *http.Request) {
	dc, err := h.svc.GetDailyProblem(r.Context())
	if err != nil {
		slog.Error("get daily challenge failed", "err", err)
		respond.Error(w, http.StatusNotFound, "no daily challenge today")
		return
	}
	respond.JSON(w, http.StatusOK, dc)
}

func (h *Handler) Nearby(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	w.Header().Set("Cache-Control", "private, no-store")

	nearby, err := h.svc.GetNearby(r.Context(), claims.UserID)
	if err != nil {
		slog.Error("get nearby rank failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, nearby)
}
