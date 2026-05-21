package sandbox

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/respond"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

type runRequest struct {
	ProblemID string `json:"problem_id"`
	Code      string `json:"code"`
	Language  string `json:"language"`
}

func (h *Handler) Run(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	var req runRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respond.Error(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.Language == "" {
		req.Language = "python"
	}

	result, err := h.svc.Run(r.Context(), RunRequest{
		UserID:    claims.UserID,
		UserTier:  claims.Tier,
		ProblemID: req.ProblemID,
		Code:      req.Code,
		Language:  req.Language,
	})

	if err != nil {
		switch {
		case errors.Is(err, ErrDailyRunLimitReached):
			respond.Error(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, ErrMonthlyCostCapReached):
			respond.Error(w, http.StatusTooManyRequests, "monthly sandbox spending cap reached — contact support")
		case errors.Is(err, ErrCodeTooLarge):
			respond.Error(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, ErrDangerousCode):
			respond.Error(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, ErrUnsupportedLanguage):
			respond.Error(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, ErrE2BNotConfigured):
			respond.Error(w, http.StatusServiceUnavailable, "E2B sandbox is not configured on the server (set E2B_API_KEY)")
		default:
			slog.Error("sandbox run failed", "err", err, "user_id", claims.UserID)
			respond.Error(w, http.StatusInternalServerError, "internal error")
		}
		return
	}

	respond.JSON(w, http.StatusOK, result)
}
