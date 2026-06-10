package submissions

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/cache"
	"github.com/agentcode/backend/pkg/respond"
	"github.com/redis/go-redis/v9"
)

type Handler struct {
	svc *Service
	rdb *redis.Client
	bus *ResultBus
}

func NewHandler(svc *Service, rdb *redis.Client, bus *ResultBus) *Handler {
	return &Handler{svc: svc, rdb: rdb, bus: bus}
}

type submitRequest struct {
	ProblemID      string `json:"problem_id"`
	Content        string `json:"content"`
	SubmissionType string `json:"submission_type"`
}

func (h *Handler) Submit(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	// Idempotency key — optional header sent by the frontend to prevent
	// duplicate eval jobs on network retries or double-clicks.
	// If we've seen this key from this user in the last 24h, return the
	// cached submission_id immediately without re-evaluating.
	if ikey := r.Header.Get("X-Idempotency-Key"); ikey != "" {
		cacheKey := fmt.Sprintf("idem:submit:%s:%s", claims.UserID, ikey)
		if cached, err := h.rdb.Get(r.Context(), cacheKey).Bytes(); err == nil {
			w.Header().Set("X-Idempotency-Replayed", "true")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			w.Write(cached) //nolint:errcheck
			return
		}
	}

	var req submitRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respond.Error(w, http.StatusBadRequest, "invalid request body")
		return
	}

	sub, err := h.svc.Submit(r.Context(), claims.UserID, req.ProblemID, req.Content, req.SubmissionType, claims.Tier)
	if err != nil {
		switch {
		case errors.Is(err, ErrEmptyContent):
			respond.Error(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, ErrContentTooLong):
			respond.Error(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, ErrDailyLimitReached):
			respond.Error(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, ErrMonthlySubmissionLimitReached):
			respond.Error(w, http.StatusPaymentRequired, err.Error())
		case errors.Is(err, ErrDailyClaudeBudgetExceeded):
			respond.Error(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, ErrMonthlyClaudeBudgetExceeded):
			respond.Error(w, http.StatusPaymentRequired, err.Error())
		case errors.Is(err, ErrTierRequired):
			// 402 Payment Required — the frontend already treats 402 as the
			// upgrade-prompt trigger across the app (consistent with sandbox/E2B).
			respond.Error(w, http.StatusPaymentRequired, err.Error())
		case errors.Is(err, ErrProblemNotFound):
			respond.Error(w, http.StatusNotFound, "problem not found")
		default:
			slog.Error("submit failed", "err", err, "user_id", claims.UserID)
			respond.Error(w, http.StatusInternalServerError, "internal error")
		}
		return
	}

	body := map[string]string{
		"submission_id": sub.ID,
		"status":        sub.Status,
	}

	// Cache for idempotency replay if key was provided
	if ikey := r.Header.Get("X-Idempotency-Key"); ikey != "" {
		if b, err := json.Marshal(body); err == nil {
			cacheKey := fmt.Sprintf("idem:submit:%s:%s", claims.UserID, ikey)
			h.rdb.Set(r.Context(), cacheKey, b, 24*time.Hour)
		}
	}

	// Bust the submission history cache so the new pending entry appears
	// immediately. Single O(1) INCR, done synchronously — the previous
	// goroutine used r.Context() after the handler returned (always cancelled,
	// so it silently never ran) and a KEYS scan (blocks Redis at scale).
	if err := cache.BumpUserSubmissionsVersion(r.Context(), h.rdb, claims.UserID); err != nil {
		slog.Warn("submission history cache bump failed", "user_id", claims.UserID, "err", err)
	}

	respond.JSON(w, http.StatusCreated, body)
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	id := chi.URLParam(r, "id")

	sub, err := h.svc.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		switch {
		case errors.Is(err, ErrNotFound):
			respond.Error(w, http.StatusNotFound, "submission not found")
		case errors.Is(err, ErrForbidden):
			respond.Error(w, http.StatusForbidden, "access denied")
		default:
			slog.Error("get submission failed", "err", err, "id", id)
			respond.Error(w, http.StatusInternalServerError, "internal error")
		}
		return
	}

	respond.JSON(w, http.StatusOK, sub)
}

// Events streams SSE until the submission result is ready.
//
// Flow:
//  1. Verify ownership (404 for missing or not-owned — no enumeration).
//  2. If already terminal, write one data frame + [DONE] and return.
//  3. Otherwise subscribe to Redis channel "submission:<id>" BEFORE sending
//     any headers — this avoids a race where the worker publishes between
//     our DB read and our Subscribe.
//  4. Re-read submission once after Subscribe — covers the window above.
//  5. Stream SSE with 10s heartbeats until result arrives or 60s timeout.
func (h *Handler) Events(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	id := chi.URLParam(r, "id")

	// Check Flusher capability BEFORE writing any headers, so we can return
	// a proper JSON error instead of a half-streamed response.
	flusher, ok := w.(http.Flusher)
	if !ok {
		respond.Error(w, http.StatusInternalServerError, "streaming not supported")
		return
	}

	sub, err := h.svc.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "submission not found")
			return
		}
		slog.Error("sse: fetch submission failed", "id", id, "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	setSSEHeaders(w)

	if isTerminal(sub.Status) {
		writeSubmissionFrame(w, flusher, sub)
		writeDoneFrame(w, flusher)
		return
	}

	// Register with the shared result bus BEFORE re-reading status to close
	// the race window. One pod-wide PSUBSCRIBE serves every SSE client, so
	// this is an in-process map insert — no per-client Redis connection, no
	// SUBSCRIBE round-trip.
	resultCh, cancelWait := h.bus.Wait(id)
	defer cancelWait()

	// Re-read after registering in case the worker finished between the first
	// GetByID and the registration.
	if refreshed, refErr := h.svc.GetByID(r.Context(), id, claims.UserID); refErr == nil && isTerminal(refreshed.Status) {
		writeSubmissionFrame(w, flusher, refreshed)
		writeDoneFrame(w, flusher)
		return
	}

	// Flush headers + a "hello" comment so clients (and proxies) see the
	// connection is live immediately rather than waiting for the first event.
	fmt.Fprintf(w, ": connected\n\n")
	flusher.Flush()

	heartbeat := time.NewTicker(10 * time.Second)
	defer heartbeat.Stop()
	// 5 min: 150s eval × 1 attempt (SDK retries internally) + 30s buffer.
	// Previously 60s was shorter than a single Claude call, causing phantom timeouts.
	timeout := time.After(5 * time.Minute)

	for {
		select {
		case <-r.Context().Done():
			return
		case <-timeout:
			fmt.Fprintf(w, "event: timeout\ndata: eval not completed within 5 minutes\n\n")
			flusher.Flush()
			return
		case <-heartbeat.C:
			// SSE comment frames — keep NATs/proxies/load-balancers from
			// closing idle connections, and let clients detect dead sockets.
			fmt.Fprintf(w, ": ping\n\n")
			flusher.Flush()
			// Poll fallback: Redis pub/sub is fire-and-forget, so a publish
			// during a reconnect window is lost. Re-checking here converts
			// that into ≤10s extra latency instead of a 5-minute hang.
			if refreshed, refErr := h.svc.GetByID(r.Context(), id, claims.UserID); refErr == nil && isTerminal(refreshed.Status) {
				writeSubmissionFrame(w, flusher, refreshed)
				writeDoneFrame(w, flusher)
				return
			}
		case <-resultCh:
			finalSub, fetchErr := h.svc.GetByID(r.Context(), id, claims.UserID)
			if fetchErr != nil {
				fmt.Fprintf(w, "event: error\ndata: fetch failed\n\n")
				flusher.Flush()
				return
			}
			writeSubmissionFrame(w, flusher, finalSub)
			writeDoneFrame(w, flusher)
			return
		}
	}
}

func setSSEHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache, no-transform")
	h.Set("Connection", "keep-alive")
	// Nginx/proxy hint — don't buffer this response.
	h.Set("X-Accel-Buffering", "no")
}

func isTerminal(status string) bool {
	return status == "pass" || status == "fail" || status == "error"
}

func writeSubmissionFrame(w http.ResponseWriter, f http.Flusher, sub *Submission) {
	b, err := json.Marshal(sub)
	if err != nil {
		slog.Error("sse: marshal submission failed", "id", sub.ID, "err", err)
		fmt.Fprintf(w, "event: error\ndata: encode failed\n\n")
		f.Flush()
		return
	}
	fmt.Fprintf(w, "data: %s\n\n", b)
	f.Flush()
}

func writeDoneFrame(w http.ResponseWriter, f http.Flusher) {
	fmt.Fprintf(w, "event: done\ndata: [DONE]\n\n")
	f.Flush()
}
