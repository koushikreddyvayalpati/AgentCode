package interviews

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/mail"
	"github.com/agentcode/backend/pkg/quota"
)

// ErrSessionBusy is returned when a respond request arrives while another
// is already in flight for the same session. Prevents duplicate Claude API
// calls from network retries / double-click double-submits / parallel tabs.
var ErrSessionBusy = errors.New("interview session is processing another turn")

type Service struct {
	repo      *Repository
	claudeSvc *claude.Client
	quota     *quota.Limiter // per-tier interview count limits
	mailer    mail.Mailer    // verdict-ready email; nil-safe via guard

	// Problem context is immutable for the lifetime of an interview session
	// — it's pure problems-table data (title, description, type, rubric).
	// At ~10–20 turns per session this cache eliminates the same number of
	// DB roundtrips per session. Cleared lazily on session end.
	pcCache sync.Map // map[problemID string] *ProblemContext

	// Per-session in-flight set. Block concurrent /respond calls on the
	// same session to prevent double-Claude-charge + transcript race.
	// For single-instance deploys this is sufficient. For multi-instance,
	// switch to a Redis SET NX lock keyed by session_id with short TTL.
	inFlight sync.Map // map[sessionID string] struct{}
}

func NewService(repo *Repository, claudeSvc *claude.Client, q *quota.Limiter) *Service {
	return &Service{repo: repo, claudeSvc: claudeSvc, quota: q}
}

// WithMailer attaches the transactional mailer. Optional — when unset,
// verdict-ready emails are silently skipped (no error path).
func (s *Service) WithMailer(m mail.Mailer) *Service { s.mailer = m; return s }

// problemContext returns a cached *ProblemContext for the problem ID,
// fetching once per process lifetime per problem.
func (s *Service) problemContext(ctx context.Context, problemID string) (*ProblemContext, error) {
	if cached, ok := s.pcCache.Load(problemID); ok {
		return cached.(*ProblemContext), nil
	}
	pc, err := s.repo.GetProblemContext(ctx, problemID)
	if err != nil {
		return nil, err
	}
	s.pcCache.Store(problemID, pc)
	return pc, nil
}

func (s *Service) Start(ctx context.Context, userID, problemID, mode, tier string) (*Session, error) {
	const timeLimitSecs = 2700 // 45 min

	// Tier-aware interview cap. Free tier has 0 interviews/month so this
	// gate also enforces "interviews are Pro-only" without a separate check.
	// Pro gets 20/month — a marketable number that's well above typical use.
	if s.quota != nil {
		if err := s.quota.CheckInterview(ctx, userID, tier); err != nil {
			return nil, ErrInterviewQuotaExceeded
		}
	}

	sess, err := s.repo.Create(ctx, userID, problemID, mode, timeLimitSecs)
	if err != nil {
		return nil, fmt.Errorf("create interview session: %w", err)
	}

	// Record the interview AFTER successful session creation. If Create errors
	// (e.g. DB constraint), we don't burn the user's quota for nothing.
	if s.quota != nil {
		s.quota.RecordInterview(ctx, userID)
	}

	pc, err := s.problemContext(ctx, problemID)
	if err != nil {
		return nil, fmt.Errorf("get problem context: %w", err)
	}

	// Opening message varies by problem type so the arc feels intentional,
	// not copy-pasted. Debug problems start with diagnosis framing; design
	// problems start with requirements; build/optimize with architecture.
	opening := buildOpening(pc)

	entry := TranscriptEntry{
		Role:    "interviewer",
		Content: opening,
		Ts:      time.Now(),
	}
	if err := s.repo.AppendTranscript(ctx, sess.ID, entry); err != nil {
		return nil, fmt.Errorf("append opening: %w", err)
	}

	sess.Transcript, _ = json.Marshal([]TranscriptEntry{entry})
	return sess, nil
}

// buildOpening returns a problem-type-specific opening line so every
// session feels purposeful rather than templated.
// buildOpening returns the interviewer's first message — written to be
// spoken aloud. The structure mirrors how a real interviewer opens:
// quick personal intro, name the problem, gesture at the setup on screen,
// invite clarifying questions on constraints. Keep it under ~80 spoken
// words so the candidate isn't sitting through a monologue before they
// can talk.
func buildOpening(pc *ProblemContext) string {
	// One-line problem framing per type so the intro doesn't sound generic.
	var frame string
	switch pc.ProblemType {
	case "debug":
		frame = "It's a debugging problem — we'll work through what's broken and how you'd fix it"
	case "build":
		frame = "It's a build problem — you'll walk me through how you'd architect a solution from scratch"
	case "optimize":
		frame = "It's an optimization problem — we'll look at making something faster or cheaper without breaking it"
	default:
		frame = "It's a design problem — we'll work through how you'd architect a system to meet the requirements"
	}

	return fmt.Sprintf(
		"Hey, I'm running your interview today. We've got about 45 minutes together.\n\n"+
			"Today's problem is **%s**. %s.\n\n"+
			"You'll see the full scenario, the problem statement, and the constraints on the left panel — take a moment to read through them. "+
			"When you're ready, walk me through any clarifying questions you have on the constraints, then we'll dive in.",
		pc.Title, frame,
	)
}

// PhaseChange surfaces server-side phase transitions to the SSE handler.
type PhaseChange = claude.PhaseTransition

func (s *Service) Respond(ctx context.Context, sessionID, userID, userMessage, phase string, elapsedSecs int, isNudge bool, onChunk func(string), onPhaseChange func(PhaseChange)) error {
	// In-flight lock — only one /respond per session at a time. LoadOrStore
	// returns true if the value already existed (lock already held by a
	// concurrent request). The deferred Delete releases on return regardless
	// of success/error path.
	if _, busy := s.inFlight.LoadOrStore(sessionID, struct{}{}); busy {
		return ErrSessionBusy
	}
	defer s.inFlight.Delete(sessionID)

	sess, err := s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return err
	}
	if sess.Completed {
		return ErrCompleted
	}

	// Daily Claude token budget. Reading the user's tier requires an extra
	// query — skip when the cap isn't configured.
	if tier, terr := s.repo.GetUserTier(ctx, userID); terr == nil {
		if err := s.claudeSvc.CheckUserCap(ctx, userID, tier); err != nil {
			return err // ErrTokenCapExceeded surfaced to handler
		}
	}

	// Append user message — carry the nudge flag through so the verdict
	// generator can later see which turns were assisted.
	userEntry := TranscriptEntry{
		Role:    "user",
		Content: userMessage,
		Ts:      time.Now(),
		IsNudge: isNudge,
	}
	if err := s.repo.AppendTranscript(ctx, sessionID, userEntry); err != nil {
		return fmt.Errorf("append user message: %w", err)
	}

	// Build history for Claude
	var transcript []TranscriptEntry
	if err := json.Unmarshal(sess.Transcript, &transcript); err != nil {
		return fmt.Errorf("parse transcript: %w", err)
	}
	transcript = append(transcript, userEntry)

	history := transcriptToHistory(transcript)

	pc, err := s.problemContext(ctx, sess.ProblemID)
	if err != nil {
		return fmt.Errorf("get problem context: %w", err)
	}

	var responseText string
	// Wrap onPhaseChange so we persist the new phase to the DB before
	// forwarding to the HTTP/SSE callback. This way a browser refresh or
	// duplicate tab loads the up-to-date phase from the session row.
	persistPhaseChange := func(pt PhaseChange) {
		if err := s.repo.UpdatePhase(ctx, sessionID, pt.To); err != nil {
			// Non-fatal: phase still updates in-memory + SSE for this turn.
			// Worst case: a refresh resets to time-based phase.
			slog.Warn("persist phase advance failed", "session_id", sessionID, "to", pt.To, "err", err)
		}
		if onPhaseChange != nil {
			onPhaseChange(pt)
		}
	}
	tokensUsed, streamErr := s.claudeSvc.StreamInterviewResponse(
		ctx, pc, history, phase, elapsedSecs, isNudge,
		func(chunk string) { responseText += chunk; onChunk(chunk) },
		persistPhaseChange,
	)
	// Record tokens regardless of stream error — partial consumption still
	// counts against the daily budget so half-failed turns can't be used to
	// bypass the cap by aborting late.
	s.claudeSvc.RecordUserTokens(ctx, userID, tokensUsed)
	if streamErr != nil {
		return fmt.Errorf("stream interview response: %w", streamErr)
	}

	interviewerEntry := TranscriptEntry{
		Role:    "interviewer",
		Content: responseText,
		Ts:      time.Now(),
	}
	if err := s.repo.AppendTranscript(ctx, sessionID, interviewerEntry); err != nil {
		return fmt.Errorf("append interviewer response: %w", err)
	}

	return nil
}

func (s *Service) End(ctx context.Context, sessionID, userID string) (*Session, error) {
	sess, err := s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return nil, err
	}
	if sess.Completed {
		return sess, nil
	}

	var transcript []TranscriptEntry
	if err := json.Unmarshal(sess.Transcript, &transcript); err != nil {
		return nil, fmt.Errorf("parse transcript: %w", err)
	}

	// Count practice-mode nudges so the verdict generator can apply the
	// calibration penalty. Counting on End keeps the transcript as source
	// of truth — replays and audits stay correct.
	nudgeCount := 0
	for _, t := range transcript {
		if t.IsNudge {
			nudgeCount++
		}
	}

	history := transcriptToHistory(transcript)

	pc, err := s.problemContext(ctx, sess.ProblemID)
	if err != nil {
		return nil, fmt.Errorf("get problem context: %w", err)
	}

	verdict, err := s.claudeSvc.GenerateVerdict(ctx, pc, history, nudgeCount)
	if err != nil {
		return nil, fmt.Errorf("generate verdict: %w", err)
	}

	dimJSON, _ := json.Marshal(verdict.DimensionScores)
	timeUsed := int(time.Since(sess.StartedAt).Seconds())

	if err := s.repo.Finalize(ctx, sessionID, verdict.Score, verdict.Verdict, verdict.Reason, dimJSON, timeUsed); err != nil {
		return nil, fmt.Errorf("finalize session: %w", err)
	}

	// Fire-and-forget verdict-ready email. End-of-interview is the highest-
	// engagement moment we have — getting an email keeps users returning to
	// review their feedback and consider Pro upgrade. Errors are swallowed
	// in the mailer; auth/billing flows never hang on email delivery.
	if s.mailer != nil {
		if recipient, name, err := s.repo.GetUserContact(ctx, userID); err == nil && recipient != "" {
			go func(email, displayName string, score int, sid string) {
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				verdictURL := fmt.Sprintf("https://agentcode.io/interview/%s", sid)
				_ = s.mailer.SendVerdictReady(ctx, email, displayName, verdictURL, score)
			}(recipient, name, verdict.Score, sessionID)
		}
	}

	return s.repo.GetByID(ctx, sessionID, userID)
}

func (s *Service) GetSession(ctx context.Context, sessionID, userID string) (*Session, error) {
	return s.repo.GetByID(ctx, sessionID, userID)
}

// TranscriptExport is the structured payload for transcript downloads.
//
// Security: NO internal identifiers are exposed — no session_id, user_id,
// or problem_id. Just the transcript content and the verdict feedback,
// which is what the user actually wants.
type TranscriptExport struct {
	// Internal only — used for filename generation, never serialized.
	SessionID          string             `json:"-"`
	ProblemTitle       string             `json:"problem_title"`
	ProblemDescription string             `json:"problem_description"`
	InterviewerName    string             `json:"interviewer_name"`
	CandidateUsername  string             `json:"candidate_username"`
	StartedAt          time.Time          `json:"started_at"`
	Duration           string             `json:"duration,omitempty"`
	Transcript         []TranscriptEntry  `json:"transcript"`
	Verdict            *VerdictExport     `json:"verdict,omitempty"`
}

type VerdictExport struct {
	Score           int            `json:"score"`
	Decision        string         `json:"decision"` // strong_hire | hire | borderline | no_hire
	Reason          string         `json:"reason"`
	DimensionScores map[string]int `json:"dimension_scores"`
}

// ExportTranscript assembles a downloadable transcript for a finished or
// in-progress interview session. Owner-only (the repository.GetByID filters
// by user_id so an unrelated user trying to download someone else's session
// gets ErrNotFound, not 403, eliminating the existence side-channel).
func (s *Service) ExportTranscript(ctx context.Context, sessionID, userID string) (*TranscriptExport, error) {
	sess, err := s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return nil, err
	}

	pc, err := s.problemContext(ctx, sess.ProblemID)
	if err != nil {
		return nil, fmt.Errorf("get problem context for export: %w", err)
	}

	var transcript []TranscriptEntry
	if err := json.Unmarshal(sess.Transcript, &transcript); err != nil {
		return nil, fmt.Errorf("parse transcript for export: %w", err)
	}

	// Fetch the candidate's username for the markdown render. If lookup fails
	// we fall back to "candidate" — non-fatal, the download still works.
	username := "candidate"
	if u, err := s.repo.GetUsernameByID(ctx, userID); err == nil && u != "" {
		username = u
	}

	export := &TranscriptExport{
		SessionID:          sess.ID, // internal; not serialized
		ProblemTitle:       pc.Title,
		ProblemDescription: pc.Description,
		InterviewerName:    "Jordan", // matches the default persona in the frontend
		CandidateUsername:  username,
		StartedAt:          sess.StartedAt,
		Transcript:         transcript,
	}

	if sess.EndedAt != nil {
		export.Duration = sess.EndedAt.Sub(sess.StartedAt).Round(time.Second).String()
	}

	// Attach verdict if the session is completed.
	if sess.Completed && sess.FinalScore != nil && sess.Verdict != nil {
		var dims map[string]int
		if len(sess.DimensionScores) > 0 {
			_ = json.Unmarshal(sess.DimensionScores, &dims)
		}
		reason := ""
		if sess.VerdictReason != nil {
			reason = *sess.VerdictReason
		}
		export.Verdict = &VerdictExport{
			Score:           *sess.FinalScore,
			Decision:        *sess.Verdict,
			Reason:          reason,
			DimensionScores: dims,
		}
	}

	return export, nil
}

// transcriptToHistory converts stored transcript entries to the format Claude expects.
// "interviewer" turns become "assistant" so the conversation alternates user/assistant.
func transcriptToHistory(transcript []TranscriptEntry) []claude.InterviewMessage {
	msgs := make([]claude.InterviewMessage, 0, len(transcript))
	for _, t := range transcript {
		role := t.Role
		if role == "interviewer" {
			role = "assistant"
		}
		msgs = append(msgs, claude.InterviewMessage{Role: role, Content: t.Content})
	}
	return msgs
}
