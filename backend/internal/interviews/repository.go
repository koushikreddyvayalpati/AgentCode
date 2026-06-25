package interviews

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound              = errors.New("interview session not found")
	ErrForbidden             = errors.New("access denied")
	ErrCompleted             = errors.New("interview session already completed")
	ErrBadProblem            = errors.New("problem not found")
	ErrInterviewQuotaExceeded = errors.New("monthly interview limit reached — upgrade to Pro for 20 interviews/month")
)

type Session struct {
	ID             string          `json:"id"`
	UserID         string          `json:"user_id"`
	ProblemID      string          `json:"problem_id"`
	Mode           string          `json:"mode"`
	TimeLimitSecs  int             `json:"time_limit_secs"`
	TimeUsedSecs   *int            `json:"time_used_secs,omitempty"`
	Transcript     json.RawMessage `json:"transcript"`
	FinalScore     *int            `json:"final_score,omitempty"`
	Verdict        *string         `json:"verdict,omitempty"`
	VerdictReason  *string         `json:"verdict_reason,omitempty"`
	DimensionScores json.RawMessage `json:"dimension_scores,omitempty"`
	Completed      bool            `json:"completed"`
	StartedAt      time.Time       `json:"started_at"`
	EndedAt        *time.Time      `json:"ended_at,omitempty"`
	// Server-driven phase, persisted across refresh. Frontend uses this as
	// the canonical phase when re-mounting the page; the local phaseOverride
	// state is hydrated from this on session load.
	CurrentPhase   string          `json:"current_phase"`
	// PhaseEnteredAt is when CurrentPhase began. The client computes exact
	// phase-elapsed (now − phase_entered_at) so a refresh resumes the phase
	// clock precisely instead of falling back to the time-ladder estimate.
	PhaseEnteredAt time.Time       `json:"phase_entered_at"`
}

type Repository struct {
	db *pgxpool.Pool
}

func NewRepository(db *pgxpool.Pool) *Repository {
	return &Repository{db: db}
}

func (r *Repository) Create(ctx context.Context, userID, problemID, mode string, timeLimitSecs int) (*Session, error) {
	var s Session
	err := r.db.QueryRow(ctx, `
		INSERT INTO interview_sessions (user_id, problem_id, mode, time_limit_secs, transcript)
		VALUES ($1, $2, $3::interview_mode, $4, '[]'::jsonb)
		RETURNING id, user_id, problem_id, mode, time_limit_secs, transcript, completed, started_at, current_phase, phase_entered_at
	`, userID, problemID, mode, timeLimitSecs).Scan(
		&s.ID, &s.UserID, &s.ProblemID, &s.Mode, &s.TimeLimitSecs, &s.Transcript, &s.Completed, &s.StartedAt, &s.CurrentPhase, &s.PhaseEnteredAt,
	)
	if err != nil {
		return nil, fmt.Errorf("create session: %w", err)
	}
	return &s, nil
}

func (r *Repository) GetByID(ctx context.Context, id, userID string) (*Session, error) {
	// Filter by both id AND user_id in SQL — not in Go — for two reasons:
	//   1. Eliminates a timing side-channel: "not found" and "wrong user" both
	//      return ErrNoRows, preventing session-ID enumeration via response-time
	//      differences.
	//   2. Saves one unnecessary DB row fetch on every unauthorized access attempt.
	// (Matches the pattern used in submissions/repository.go GetByID)
	var s Session
	err := r.db.QueryRow(ctx, `
		SELECT id, user_id, problem_id, mode, time_limit_secs, time_used_secs,
		       transcript, final_score, verdict, verdict_reason, dimension_scores,
		       completed, started_at, ended_at, current_phase, phase_entered_at
		FROM interview_sessions WHERE id = $1 AND user_id = $2
	`, id, userID).Scan(
		&s.ID, &s.UserID, &s.ProblemID, &s.Mode, &s.TimeLimitSecs, &s.TimeUsedSecs,
		&s.Transcript, &s.FinalScore, &s.Verdict, &s.VerdictReason, &s.DimensionScores,
		&s.Completed, &s.StartedAt, &s.EndedAt, &s.CurrentPhase, &s.PhaseEnteredAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get session: %w", err)
	}
	return &s, nil
}

type TranscriptEntry struct {
	Role    string    `json:"role"`
	Content string    `json:"content"`
	Ts      time.Time `json:"ts"`
	// IsNudge marks turns where the candidate explicitly asked for a hint
	// (frontend "Stuck — nudge me" button in practice mode). Used by the
	// verdict generator to apply a calibrated penalty so practice-mode help
	// is reflected on the score the user sees. omitempty keeps existing
	// transcripts (no flag) byte-compatible.
	IsNudge bool `json:"is_nudge,omitempty"`
}

// transcriptHardCap bounds the stored transcript so a single user can't
// grow a JSONB row to MB-scale by spamming messages. 200 entries is well
// past any realistic interview (typically 20-40 turns) but small enough
// that the row stays cheap to scan/serialize. Older entries roll off
// FIFO-style — Claude already only sees the last 16 via historyWindow,
// so trimming here doesn't change model behaviour.
const transcriptHardCap = 200

func (r *Repository) AppendTranscript(ctx context.Context, id string, entry TranscriptEntry) error {
	b, err := json.Marshal(entry)
	if err != nil {
		return fmt.Errorf("marshal transcript entry: %w", err)
	}
	// Append AND trim in a single SQL statement. The trim path only fires
	// when the array would exceed cap; otherwise it's a no-op append.
	// Guard against appending to a finalized session.
	tag, err := r.db.Exec(ctx, `
		UPDATE interview_sessions
		SET transcript = CASE
			WHEN jsonb_array_length(transcript) + 1 <= $3 THEN
				transcript || $2::jsonb
			ELSE
				-- Keep last (cap - 1) entries + the new one
				(SELECT jsonb_agg(elem)
				 FROM (
					SELECT elem FROM jsonb_array_elements(transcript) elem
					OFFSET (jsonb_array_length(transcript) - $3 + 1)
				 ) sub) || $2::jsonb
			END
		WHERE id = $1 AND completed = false
	`, id, fmt.Sprintf("[%s]", b), transcriptHardCap)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrCompleted
	}
	return nil
}

// GetUserTier returns the tier ("free"|"pro"|...) for a user, defaulting to
// "free" if the row is missing (treat any auth gap as the safer cheaper path).
func (r *Repository) GetUserTier(ctx context.Context, userID string) (string, error) {
	var tier string
	err := r.db.QueryRow(ctx, `SELECT tier FROM users WHERE id = $1`, userID).Scan(&tier)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "free", nil
		}
		return "free", err
	}
	return tier, nil
}

// GetUserContact returns the email + display name for a user, used for
// transactional email sending after interview end. Empty email is OK —
// caller checks and skips sending. Non-existent user returns nil error +
// empty strings to keep the caller's happy path simple.
func (r *Repository) GetUserContact(ctx context.Context, userID string) (email, name string, err error) {
	err = r.db.QueryRow(ctx, `SELECT COALESCE(email, ''), username FROM users WHERE id = $1`, userID).
		Scan(&email, &name)
	if err != nil && errors.Is(err, pgx.ErrNoRows) {
		return "", "", nil
	}
	return email, name, err
}

// GetUsernameByID returns the username for a user id, or "" if not found.
// Used by transcript export so the downloaded file shows the candidate's
// actual name rather than an opaque UUID.
func (r *Repository) GetUsernameByID(ctx context.Context, userID string) (string, error) {
	var username string
	err := r.db.QueryRow(ctx, `SELECT username FROM users WHERE id = $1`, userID).Scan(&username)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return "", err
	}
	return username, nil
}

// UpdatePhase persists the current phase on the session row. Called whenever
// a phase advance fires (tool or fallback) so a browser refresh or alternate
// tab sees the up-to-date phase.
//
// phase_entered_at is reset to NOW() ONLY when the phase actually changes
// (guarded by `current_phase IS DISTINCT FROM $2`). This matters because a
// turn can re-assert the same phase — without the guard, every turn would
// reset the phase clock and the client's phase-elapsed would never advance.
// IS DISTINCT FROM (not <>) so a NULL legacy value still triggers the update.
func (r *Repository) UpdatePhase(ctx context.Context, id, phase string) error {
	_, err := r.db.Exec(ctx, `
		UPDATE interview_sessions
		SET current_phase    = $2,
		    phase_entered_at  = CASE
		                          WHEN current_phase IS DISTINCT FROM $2 THEN NOW()
		                          ELSE phase_entered_at
		                        END
		WHERE id = $1 AND completed = false
	`, id, phase)
	return err
}

func (r *Repository) Finalize(ctx context.Context, id string, score int, verdict, reason string, dimensions json.RawMessage, timeUsedSecs int) error {
	_, err := r.db.Exec(ctx, `
		UPDATE interview_sessions SET
			final_score      = $2,
			verdict          = $3::interview_verdict,
			verdict_reason   = $4,
			dimension_scores = $5::jsonb,
			time_used_secs   = $6,
			completed        = true,
			ended_at         = NOW()
		WHERE id = $1
	`, id, score, verdict, reason, string(dimensions), timeUsedSecs)
	return err
}

// ProblemContext holds everything the interviewer needs to conduct a
// rubric-aligned, problem-type-aware session.
type ProblemContext struct {
	Title       string
	Description string
	ProblemType string // build | debug | optimize | design
	Rubric      json.RawMessage
}

// Getter methods satisfy the claude.ProblemContext interface, keeping the
// claude package free of internal/ imports (avoids import cycles).
func (pc *ProblemContext) GetTitle() string           { return pc.Title }
func (pc *ProblemContext) GetDescription() string     { return pc.Description }
func (pc *ProblemContext) GetProblemType() string     { return pc.ProblemType }
func (pc *ProblemContext) GetRubric() json.RawMessage { return pc.Rubric }

func (r *Repository) GetProblemContext(ctx context.Context, problemID string) (*ProblemContext, error) {
	var pc ProblemContext
	err := r.db.QueryRow(ctx, `
		SELECT title, description, problem_type, COALESCE(eval_rubric, '[]'::jsonb)
		FROM problems WHERE id = $1
	`, problemID).Scan(&pc.Title, &pc.Description, &pc.ProblemType, &pc.Rubric)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrBadProblem
		}
		return nil, fmt.Errorf("get problem context: %w", err)
	}
	return &pc, nil
}
