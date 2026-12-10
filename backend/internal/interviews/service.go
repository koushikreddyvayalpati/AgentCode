package interviews

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/mail"
	"github.com/agentcode/backend/pkg/quota"
)

// ErrSessionBusy is returned when a respond request arrives while another
// is already in flight for the same session. Prevents duplicate Claude API
// calls from network retries / double-click double-submits / parallel tabs.
var ErrSessionBusy = errors.New("interview session is processing another turn")
var ErrSessionExpired = errors.New("interview time is up")
var ErrTurnMismatch = errors.New("message ID was already used for another turn")

type InterviewQuotaExceeded struct{ Limit int }

func (e *InterviewQuotaExceeded) Error() string {
	return fmt.Sprintf("You've used all %d interviews for this month. Your allowance resets on the first of next month (UTC).", e.Limit)
}

type Service struct {
	repo      *Repository
	claudeSvc *claude.Client
	mailer    mail.Mailer // verdict-ready email; nil-safe via guard

	frontendURL string
}

func NewService(repo *Repository, claudeSvc *claude.Client) *Service {
	return &Service{repo: repo, claudeSvc: claudeSvc}
}

// WithMailer attaches the transactional mailer. Optional — when unset,
// verdict-ready emails are silently skipped (no error path).
func (s *Service) WithMailer(m mail.Mailer, frontendURL string) *Service {
	s.mailer = m
	s.frontendURL = strings.TrimRight(frontendURL, "/")
	return s
}

func (s *Service) Start(ctx context.Context, userID, problemID, mode string) (*Session, bool, error) {
	const timeLimitSecs = 2700

	pc, err := s.repo.GetProblemContext(ctx, problemID)
	if err != nil {
		return nil, false, fmt.Errorf("get problem context: %w", err)
	}
	transcript, err := json.Marshal([]TranscriptEntry{{Role: "interviewer", Content: buildOpening(pc), Ts: time.Now()}})
	if err != nil {
		return nil, false, fmt.Errorf("marshal interview opening: %w", err)
	}
	return s.repo.CreateOrResume(ctx, userID, problemID, mode, timeLimitSecs, transcript, func(tier string) (int, error) {
		if !pc.Active {
			return 0, ErrBadProblem
		}
		if pc.TierRequired != "free" && tier != "pro" && tier != "team" {
			return 0, ErrProblemRequiresPro
		}
		return quota.CountsFor(tier).InterviewsPerMonth, nil
	})
}

// buildOpening gives the candidate a short invitation to clarify the brief.
func buildOpening(pc *ProblemContext) string {
	var focus string
	switch pc.ProblemType {
	case "debug":
		focus = "how you'd diagnose and fix the issue"
	case "build":
		focus = "what you'd build and how you'd test it"
	case "optimize":
		focus = "what you'd measure and where you'd make changes"
	default:
		focus = "your design and the trade-offs you'd make"
	}
	return fmt.Sprintf("Take a moment to read the brief. What would you like to clarify before we talk through %s?", focus)
}

// The upstream deadline is shorter than the database lease. The lease also
// recovers automatically if a pod exits before it can clear its claim.
const interviewOperationTimeout = 2 * time.Minute
const interviewLeaseSeconds = 135

func (s *Service) releaseOperation(ctx context.Context, sessionID, operationID string) {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if err := s.repo.ReleaseOperation(cleanupCtx, sessionID, operationID); err != nil {
		slog.Warn("interview lease release failed", "session_id", sessionID, "err", err)
	}
}

func (s *Service) Respond(ctx context.Context, sessionID, userID, userMessage, turnID string, isNudge bool, onChunk func(string)) error {
	// Finish a bounded, authenticated POST even when its stream disconnects.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), interviewOperationTimeout)
	defer cancel()

	sess, err := s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return err
	}
	if sess.Completed {
		return ErrCompleted
	}
	operationID, err := s.repo.ClaimOperation(ctx, sessionID, userID, interviewLeaseSeconds)
	if err != nil {
		return err
	}
	defer s.releaseOperation(ctx, sessionID, operationID)

	sess, err = s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return err
	}
	var transcript []TranscriptEntry
	if err := json.Unmarshal(sess.Transcript, &transcript); err != nil {
		return fmt.Errorf("parse transcript: %w", err)
	}
	for _, entry := range transcript {
		if turnID != "" && entry.TurnID == turnID && entry.Role == "user" {
			if entry.Content != userMessage || entry.IsNudge != isNudge {
				return ErrTurnMismatch
			}
			return nil
		}
	}
	elapsedSecs := int(time.Since(sess.StartedAt).Seconds())
	if elapsedSecs >= sess.TimeLimitSecs {
		return ErrSessionExpired
	}
	tier, err := s.repo.GetUserTier(ctx, userID)
	if err != nil {
		return err
	}
	if err := s.claudeSvc.CheckUserCap(ctx, userID, tier); err != nil {
		return err
	}
	pc, err := s.repo.GetProblemContext(ctx, sess.ProblemID)
	if err != nil {
		return fmt.Errorf("get problem context: %w", err)
	}

	candidate := TranscriptEntry{Role: "user", Content: userMessage, Ts: time.Now(), IsNudge: isNudge, TurnID: turnID}
	history := transcriptToHistory(append(transcript, candidate))
	phase := sess.CurrentPhase
	var reply strings.Builder
	tokensUsed, streamErr := s.claudeSvc.StreamInterviewResponse(
		ctx, pc, history, phase, max(0, elapsedSecs), isNudge,
		func(chunk string) { reply.WriteString(chunk); onChunk(chunk) },
		func(transition claude.PhaseTransition) { phase = transition.To },
	)
	accountingCtx, cancelAccounting := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	s.claudeSvc.RecordUserTokens(accountingCtx, userID, tokensUsed)
	cancelAccounting()
	if streamErr != nil {
		return fmt.Errorf("stream interview response: %w", streamErr)
	}
	if strings.TrimSpace(reply.String()) == "" {
		return errors.New("empty interview response")
	}
	interviewer := TranscriptEntry{Role: "interviewer", Content: reply.String(), Ts: time.Now(), TurnID: turnID}
	return s.repo.CommitTurn(ctx, sessionID, operationID, []TranscriptEntry{candidate, interviewer}, phase)
}

func (s *Service) End(ctx context.Context, sessionID, userID string) (*Session, error) {
	sess, err := s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return nil, err
	}
	if sess.Completed {
		return sess, nil
	}

	operationID, err := s.repo.ClaimOperation(ctx, sessionID, userID, interviewLeaseSeconds)
	if err != nil {
		return nil, err
	}
	defer s.releaseOperation(ctx, sessionID, operationID)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), interviewOperationTimeout)
	defer cancel()
	sess, err = s.repo.GetByID(ctx, sessionID, userID)
	if err != nil {
		return nil, err
	}
	timeUsed := min(sess.TimeLimitSecs, max(0, int(time.Since(sess.StartedAt).Seconds())))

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

	pc, err := s.repo.GetProblemContext(ctx, sess.ProblemID)
	if err != nil {
		return nil, fmt.Errorf("get problem context: %w", err)
	}

	verdict, err := s.claudeSvc.GenerateVerdict(ctx, pc, history, nudgeCount)
	if err != nil {
		return nil, fmt.Errorf("generate verdict: %w", err)
	}

	s.claudeSvc.RecordUserTokens(ctx, userID, verdict.TokensUsed)

	dimJSON, _ := json.Marshal(verdict.DimensionScores)
	feedbackJSON, _ := json.Marshal(verdict.Feedback)

	if err := s.repo.Finalize(ctx, sessionID, operationID, verdict.Score, verdict.Verdict, verdict.Reason, dimJSON, feedbackJSON, timeUsed); err != nil {
		return nil, fmt.Errorf("finalize session: %w", err)
	}

	// Fire-and-forget verdict-ready email. End-of-interview is the highest-
	// engagement moment we have — getting an email keeps users returning to
	// review their feedback and consider Pro upgrade. Errors are swallowed
	// in the mailer; auth/billing flows never hang on email delivery.
	if s.mailer != nil {
		if recipient, name, err := s.repo.GetUserContact(ctx, userID); err == nil && recipient != "" {
			verdictURL := s.frontendURL + "/interview/" + url.PathEscape(sess.ProblemSlug) + "?session=" + url.QueryEscape(sess.ID)
			go func(email, displayName string, score int, verdictURL string) {
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				_ = s.mailer.SendVerdictReady(ctx, email, displayName, verdictURL, score)
			}(recipient, name, verdict.Score, verdictURL)
		}
	}

	return s.repo.GetByID(ctx, sessionID, userID)
}

func (s *Service) ResumeSummary(ctx context.Context, userID string) (*ResumeSummary, error) {
	return s.repo.ResumeSummary(ctx, userID)
}

func (s *Service) GetLatest(ctx context.Context, userID, slug string) (*Session, error) {
	return s.repo.GetLatest(ctx, userID, slug)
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
	SessionID          string            `json:"-"`
	ProblemTitle       string            `json:"problem_title"`
	ProblemDescription string            `json:"problem_description"`
	InterviewerName    string            `json:"interviewer_name"`
	CandidateUsername  string            `json:"candidate_username"`
	StartedAt          time.Time         `json:"started_at"`
	Duration           string            `json:"duration,omitempty"`
	Transcript         []TranscriptEntry `json:"transcript"`
	Verdict            *VerdictExport    `json:"verdict,omitempty"`
}

type VerdictExport struct {
	Score           int             `json:"score"`
	Decision        string          `json:"decision"` // strong_hire | hire | borderline | no_hire
	Reason          string          `json:"reason"`
	DimensionScores map[string]int  `json:"dimension_scores"`
	Feedback        json.RawMessage `json:"feedback,omitempty"`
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

	pc, err := s.repo.GetProblemContext(ctx, sess.ProblemID)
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
			Feedback:        sess.Feedback,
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
