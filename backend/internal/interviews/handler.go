package interviews

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/respond"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

type startRequest struct {
	ProblemID string `json:"problem_id"`
	Mode      string `json:"mode"`
}

func (h *Handler) Start(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	var req startRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respond.Error(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.ProblemID == "" {
		respond.Error(w, http.StatusBadRequest, "problem_id is required")
		return
	}
	var problemID pgtype.UUID
	if err := problemID.Scan(req.ProblemID); err != nil {
		respond.Error(w, http.StatusBadRequest, "problem_id must be a UUID")
		return
	}
	if req.Mode == "" {
		req.Mode = "practice"
	}
	switch req.Mode {
	case "practice", "timed", "mock":
	default:
		respond.Error(w, http.StatusBadRequest, "invalid interview mode")
		return
	}

	sess, created, err := h.svc.Start(r.Context(), claims.UserID, req.ProblemID, req.Mode)
	if err != nil {
		var limit *InterviewQuotaExceeded
		switch {
		case errors.Is(err, ErrBadProblem):
			respond.Error(w, http.StatusNotFound, "problem not found")
		case errors.Is(err, ErrProblemRequiresPro):
			respond.Error(w, http.StatusPaymentRequired, err.Error())
		case errors.As(err, &limit):
			respond.Error(w, http.StatusPaymentRequired, limit.Error())
		default:
			slog.Error("start interview failed", "err", err, "user_id", claims.UserID)
			respond.Error(w, http.StatusInternalServerError, "internal error")
		}
		return
	}

	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	respond.JSON(w, status, sess)
}

type respondRequest struct {
	Message string `json:"message"`
	TurnID  string `json:"turn_id"`
	IsNudge bool   `json:"is_nudge"`
}

func (h *Handler) Respond(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	id := chi.URLParam(r, "id")
	var sessionID pgtype.UUID
	if err := sessionID.Scan(id); err != nil {
		respond.Error(w, http.StatusNotFound, "session not found")
		return
	}

	var req respondRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respond.Error(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Message = strings.TrimSpace(req.Message)
	if req.Message == "" {
		respond.Error(w, http.StatusBadRequest, "message is required")
		return
	}

	if req.TurnID != "" {
		var turnID pgtype.UUID
		if err := turnID.Scan(req.TurnID); err != nil || len(req.TurnID) != 36 {
			respond.Error(w, http.StatusBadRequest, "turn_id must be a UUID")
			return
		}
		req.TurnID = strings.ToLower(req.TurnID)
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		respond.Error(w, http.StatusInternalServerError, "streaming not supported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")

	var writeMu sync.Mutex
	writeFrame := func(format string, args ...any) {
		writeMu.Lock()
		defer writeMu.Unlock()
		if r.Context().Err() == nil {
			fmt.Fprintf(w, format, args...)
			flusher.Flush()
		}
	}
	writeFrame(": connected\n\n")
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				writeFrame(": ping\n\n")
			case <-r.Context().Done():
				return
			case <-stop:
				return
			}
		}
	}()
	err := func() error {
		defer func() {
			close(stop)
			<-stopped
		}()
		return h.svc.Respond(r.Context(), id, claims.UserID, req.Message, req.TurnID, req.IsNudge, func(chunk string) {
			payload, _ := json.Marshal(chunk)
			writeFrame("event: delta\ndata: %s\n\n", payload)
		})
	}()
	if err != nil {
		switch {
		case errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden):
			fmt.Fprintf(w, "event: error\ndata: access denied\n\n")
		case errors.Is(err, ErrCompleted):
			// Already committed SSE headers — can't send 409, use SSE error event.
			fmt.Fprintf(w, "event: error\ndata: interview already completed\n\n")
		case errors.Is(err, ErrSessionExpired):
			fmt.Fprintf(w, "event: error\ndata: interview time is up. End the interview to get your verdict.\n\n")
		case errors.Is(err, ErrTurnMismatch):
			fmt.Fprintf(w, "event: error\ndata: message ID was already used for another turn\n\n")
		case errors.Is(err, ErrSessionBusy):
			fmt.Fprintf(w, "event: error\ndata: session busy — wait for current response to complete\n\n")
		case errors.Is(err, claude.ErrMonthlyTokenCapExceeded):
			fmt.Fprintf(w, "event: error\ndata: monthly Claude budget exhausted — upgrade to Pro for 7× the headroom\n\n")
		case errors.Is(err, claude.ErrDailyTokenCapExceeded):
			fmt.Fprintf(w, "event: error\ndata: daily Claude budget exhausted — resets at 00:00 UTC, or upgrade to Pro\n\n")
		default:
			slog.Error("interview respond failed", "err", err, "session_id", id)
			fmt.Fprintf(w, "event: error\ndata: internal error\n\n")
		}
		flusher.Flush()
		return
	}

	fmt.Fprintf(w, "event: done\ndata: done\n\n")
	flusher.Flush()
}

func (h *Handler) End(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	id := chi.URLParam(r, "id")
	var sessionID pgtype.UUID
	if err := sessionID.Scan(id); err != nil {
		respond.Error(w, http.StatusNotFound, "session not found")
		return
	}

	sess, err := h.svc.End(r.Context(), id, claims.UserID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "session not found")
			return
		}
		if errors.Is(err, ErrForbidden) {
			respond.Error(w, http.StatusForbidden, "access denied")
			return
		}
		if errors.Is(err, ErrSessionBusy) {
			respond.Error(w, http.StatusConflict, "Another interview operation is in progress. Please wait and try again.")
			return
		}
		slog.Error("end interview failed", "err", err, "session_id", id)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, sess)
}

// Transcript serves a downloadable export of an interview session in either
// JSON (full structured data including verdict + scores) or Markdown (human-
// readable Q&A format suitable for sharing / saving). Owner-only.
//
// Query params:
//
//	format=md   (default) — Markdown
//	format=json           — full JSON with verdict + dimension scores
//
// Sets Content-Disposition: attachment so browsers trigger a download dialog
// rather than rendering the response inline.
func (h *Handler) Transcript(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	id := chi.URLParam(r, "id")
	var sessionID pgtype.UUID
	if err := sessionID.Scan(id); err != nil {
		respond.Error(w, http.StatusNotFound, "session not found")
		return
	}

	format := r.URL.Query().Get("format")
	if format == "" {
		format = "md"
	}
	if format != "md" && format != "json" {
		respond.Error(w, http.StatusBadRequest, "format must be 'md' or 'json'")
		return
	}

	export, err := h.svc.ExportTranscript(r.Context(), id, claims.UserID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "session not found")
			return
		}
		if errors.Is(err, ErrForbidden) {
			respond.Error(w, http.StatusForbidden, "access denied")
			return
		}
		slog.Error("export transcript failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	// Filename uses the interview date — meaningful to the user, no leaked
	// identifiers. Collisions across multiple downloads of the same session
	// don't matter (browser appends "(1)" etc.).
	filename := fmt.Sprintf("agentcode-interview-%s-%s.%s",
		safeSlug(export.ProblemTitle),
		export.StartedAt.Format("2006-01-02"),
		format,
	)

	switch format {
	case "json":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
		if err := json.NewEncoder(w).Encode(export); err != nil {
			slog.Error("encode transcript json", "err", err)
		}
	case "md":
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
		_, _ = w.Write([]byte(renderTranscriptMarkdown(export)))
	}
}

// safeSlug normalises a problem title for use in a filename. Strips
// non-alphanumeric chars, lowercases, collapses runs of "-".
func safeSlug(s string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			prevDash = false
		case r == ' ' || r == '-' || r == '_':
			if !prevDash && b.Len() > 0 {
				b.WriteByte('-')
				prevDash = true
			}
		}
	}
	out := strings.TrimRight(b.String(), "-")
	if out == "" {
		out = "session"
	}
	if len(out) > 50 {
		out = out[:50]
	}
	return out
}

func (h *Handler) ResumeSummary(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	summary, err := h.svc.ResumeSummary(r.Context(), claims.UserID)
	if err != nil {
		slog.Error("get interview summary failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}
	respond.JSON(w, http.StatusOK, summary)
}

func (h *Handler) Latest(w http.ResponseWriter, r *http.Request) {
	slug := r.URL.Query().Get("slug")
	if len(slug) > 150 {
		respond.Error(w, http.StatusBadRequest, "a valid problem slug is required")
		return
	}
	claims := auth.ClaimsFromCtx(r.Context())
	sess, err := h.svc.GetLatest(r.Context(), claims.UserID, slug)
	if errors.Is(err, ErrNotFound) || (err == nil && sess.Completed) {
		respond.JSON(w, http.StatusOK, nil)
		return
	}
	if err != nil {
		slog.Error("find latest interview failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}
	respond.JSON(w, http.StatusOK, sess)
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())
	id := chi.URLParam(r, "id")
	var sessionID pgtype.UUID
	if err := sessionID.Scan(id); err != nil {
		respond.Error(w, http.StatusNotFound, "session not found")
		return
	}

	sess, err := h.svc.GetSession(r.Context(), id, claims.UserID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			respond.Error(w, http.StatusNotFound, "session not found")
			return
		}
		if errors.Is(err, ErrForbidden) {
			respond.Error(w, http.StatusForbidden, "access denied")
			return
		}
		slog.Error("get interview failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, sess)
}

// renderTranscriptMarkdown produces a human-readable transcript suitable for
// sharing or saving locally. Includes session metadata, the problem statement,
// each Q&A turn with role labels, and (if available) the verdict + dimension
// scores so the reader has full context.
func renderTranscriptMarkdown(e *TranscriptExport) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("# Interview transcript — %s\n\n", e.ProblemTitle))
	b.WriteString(fmt.Sprintf("**Date:** %s  \n", e.StartedAt.Format("2006-01-02 15:04 UTC")))
	if e.Duration != "" {
		b.WriteString(fmt.Sprintf("**Duration:** %s  \n", e.Duration))
	}
	b.WriteString(fmt.Sprintf("**Interviewer:** %s  \n", e.InterviewerName))
	b.WriteString(fmt.Sprintf("**Candidate:** %s  \n\n", e.CandidateUsername))

	// Verdict section (only if completed)
	if e.Verdict != nil {
		b.WriteString("---\n\n## Verdict\n\n")
		b.WriteString(fmt.Sprintf("**Score:** %d / 100  \n", e.Verdict.Score))
		b.WriteString(fmt.Sprintf("**Decision:** %s  \n\n", strings.ReplaceAll(e.Verdict.Decision, "_", " ")))
		if len(e.Verdict.DimensionScores) > 0 {
			b.WriteString("**Dimension scores:**\n\n")
			for k, v := range e.Verdict.DimensionScores {
				label := strings.ReplaceAll(k, "_", " ")
				label = strings.Title(label)
				b.WriteString(fmt.Sprintf("- %s: %d  \n", label, v))
			}
			b.WriteString("\n")
		}
		if e.Verdict.Reason != "" {
			b.WriteString("**Reasoning:**\n\n")
			b.WriteString(e.Verdict.Reason)
			b.WriteString("\n\n")
		}
		var feedback claude.VerdictFeedback
		if len(e.Verdict.Feedback) > 0 && json.Unmarshal(e.Verdict.Feedback, &feedback) == nil {
			for _, section := range []struct {
				title string
				items []string
			}{{"Strengths", feedback.Strengths}, {"Improvements", feedback.Improvements}} {
				if len(section.items) == 0 {
					continue
				}
				fmt.Fprintf(&b, "**%s**\n\n", section.title)
				for _, item := range section.items {
					fmt.Fprintf(&b, "- %s\n", item)
				}
				b.WriteString("\n")
			}
			if feedback.NextStep != "" {
				fmt.Fprintf(&b, "**Next practice step**\n\n%s\n\n", feedback.NextStep)
			}
		}
	}

	// Problem section
	b.WriteString("---\n\n## Problem\n\n")
	b.WriteString(e.ProblemDescription)
	b.WriteString("\n\n")

	// Transcript section
	b.WriteString("---\n\n## Transcript\n\n")
	for _, entry := range e.Transcript {
		role := entry.Role
		if role == "interviewer" {
			role = e.InterviewerName
		} else if role == "user" {
			role = e.CandidateUsername
		}
		ts := entry.Ts.Format("15:04:05")
		b.WriteString(fmt.Sprintf("**%s** *(%s)*\n\n", role, ts))
		// Indent the content slightly so it visually separates from the role line.
		for _, line := range strings.Split(entry.Content, "\n") {
			b.WriteString("> ")
			b.WriteString(line)
			b.WriteString("\n")
		}
		b.WriteString("\n")
	}

	b.WriteString("---\n\n")
	b.WriteString("*Exported from AgentCode*\n")
	return b.String()
}
