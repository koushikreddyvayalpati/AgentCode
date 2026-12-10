package problems

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/respond"
	"github.com/go-chi/chi/v5"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// Whitelists prevent the filter cache from being poisoned with arbitrary
// values (each unique value → cache key explosion → eviction storm). Also
// rejects probe attempts that try non-enum values to see error responses.
var allowedDifficulty = map[string]bool{"": true, "easy": true, "medium": true, "hard": true}
var allowedType = map[string]bool{"": true, "build": true, "debug": true, "optimize": true, "design": true}
var allowedCategory = map[string]bool{
	"": true, "react_agent": true, "tool_use": true, "prompt_engineering": true,
	"memory_systems": true, "multi_agent": true, "evaluation": true,
	"safety_guardrails": true, "production_scaling": true, "rag": true,
	"workflow_design": true,
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	// Bound pagination — at 1M users, a single client asking for offset=10M
	// would force a full table scan. The problem bank itself is a curated,
	// bounded catalogue (roadmap caps it around ~200), so a generous limit
	// lets the /problems page render the whole bank in one request and do
	// discovery client-side via the filter bar — no pagination UI needed.
	// 500 leaves headroom well past the roadmap target.
	if limit <= 0 || limit > 500 {
		limit = 50
	}
	if offset < 0 || offset > 5_000 {
		offset = 0
	}

	// Whitelist enum values; reject anything else with 400 (vs. silently
	// pass through to Postgres and let it raise an enum cast error — which
	// would leak the underlying schema).
	difficulty := q.Get("difficulty")
	if !allowedDifficulty[difficulty] {
		respond.Error(w, http.StatusBadRequest, "invalid difficulty")
		return
	}
	category := q.Get("category")
	if !allowedCategory[category] {
		respond.Error(w, http.StatusBadRequest, "invalid category")
		return
	}
	problemType := q.Get("type")
	if !allowedType[problemType] {
		respond.Error(w, http.StatusBadRequest, "invalid problem type")
		return
	}
	access := q.Get("access")
	if access != "" && access != "free" {
		respond.Error(w, http.StatusBadRequest, "invalid access filter")
		return
	}

	// Cap search length to bound the index scan cost + prevent ReDoS-style
	// abuse. 80 chars is more than enough for any real problem title.
	search := q.Get("search")
	if len(search) > 80 {
		search = search[:80]
	}

	// Company tags are user-supplied free text — bound length similarly.
	company := q.Get("company")
	if len(company) > 40 {
		company = company[:40]
	}

	params := ListParams{
		Difficulty:  difficulty,
		Category:    category,
		ProblemType: problemType,
		FreeOnly:    access == "free",
		Company:     company,
		Search:      search,
		Limit:       limit,
		Offset:      offset,
	}

	userID := ""
	if claims := auth.ClaimsFromCtx(r.Context()); claims != nil {
		userID = claims.UserID
	}

	items, err := h.svc.List(r.Context(), params, userID)
	if err != nil {
		slog.Error("list problems failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	// Edge-cacheable for 5 minutes. Stale-while-revalidate gives users a
	// near-instant response while the cache refreshes in the background.
	// Anonymous-only — authenticated requests vary on user_id (hint state)
	// so they should NOT hit the shared edge cache.
	if userID == "" {
		w.Header().Set("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=600")
	} else {
		w.Header().Set("Cache-Control", "private, max-age=0, must-revalidate")
	}

	respond.JSON(w, http.StatusOK, map[string]any{
		"problems": items,
		"count":    len(items),
	})
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	slug := chi.URLParam(r, "slug")

	userTier := "free"
	if claims := auth.ClaimsFromCtx(r.Context()); claims != nil {
		userTier = claims.Tier
	}

	p, err := h.svc.GetBySlug(r.Context(), slug, userTier)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "problem not found")
			return
		}
		slog.Error("get problem failed", "slug", slug, "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, p)
}
