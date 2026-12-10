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
	ErrNotFound           = errors.New("interview session not found")
	ErrForbidden          = errors.New("access denied")
	ErrCompleted          = errors.New("interview session already completed")
	ErrBadProblem         = errors.New("problem not found")
	ErrProblemRequiresPro = errors.New("this interview problem requires a Pro subscription")
)

type QuestionSummary struct {
	Slug       string `json:"slug"`
	Title      string `json:"title"`
	Difficulty string `json:"difficulty"`
	Category   string `json:"category"`
	Type       string `json:"type"`
}

type ResumeSummary struct {
	ID            string    `json:"id"`
	ProblemSlug   string    `json:"problem_slug"`
	ProblemTitle  string    `json:"problem_title"`
	StartedAt     time.Time `json:"started_at"`
	TimeLimitSecs int       `json:"time_limit_secs"`
}

type Session struct {
	ID              string          `json:"id"`
	UserID          string          `json:"user_id"`
	ProblemID       string          `json:"problem_id"`
	Mode            string          `json:"mode"`
	TimeLimitSecs   int             `json:"time_limit_secs"`
	TimeUsedSecs    *int            `json:"time_used_secs,omitempty"`
	Transcript      json.RawMessage `json:"transcript"`
	FinalScore      *int            `json:"final_score,omitempty"`
	Verdict         *string         `json:"verdict,omitempty"`
	VerdictReason   *string         `json:"verdict_reason,omitempty"`
	DimensionScores json.RawMessage `json:"dimension_scores,omitempty"`
	Feedback        json.RawMessage `json:"feedback,omitempty"`
	Problem         QuestionSummary `json:"problem"`
	Completed       bool            `json:"completed"`
	StartedAt       time.Time       `json:"started_at"`
	EndedAt         *time.Time      `json:"ended_at,omitempty"`
	// Server-driven phase, persisted across refresh. Frontend uses this as
	// the canonical phase when re-mounting the page; the local phaseOverride
	// state is hydrated from this on session load.
	CurrentPhase string `json:"current_phase"`
	// PhaseEnteredAt is when CurrentPhase began. The client computes exact
	// phase-elapsed (now − phase_entered_at) so a refresh resumes the phase
	// clock precisely instead of falling back to the time-ladder estimate.
	PhaseEnteredAt time.Time `json:"phase_entered_at"`
	ProblemSlug    string    `json:"problem_slug"`
	Processing     bool      `json:"processing"`
}

type Repository struct {
	db *pgxpool.Pool
}

func NewRepository(db *pgxpool.Pool) *Repository {
	return &Repository{db: db}
}

const sessionFields = `id, user_id, problem_id, mode, time_limit_secs, time_used_secs,
       COALESCE(transcript, '[]'::jsonb), final_score, verdict, verdict_reason, dimension_scores, feedback,
       completed, started_at, ended_at, current_phase, phase_entered_at,
       (SELECT jsonb_build_object('slug', slug, 'title', title, 'difficulty', difficulty,
           'category', category, 'type', problem_type) FROM problems WHERE id = interview_sessions.problem_id),
       COALESCE(operation_until > clock_timestamp(), false)`

func scanSession(row pgx.Row) (*Session, error) {
	var s Session
	err := row.Scan(&s.ID, &s.UserID, &s.ProblemID, &s.Mode, &s.TimeLimitSecs, &s.TimeUsedSecs,
		&s.Transcript, &s.FinalScore, &s.Verdict, &s.VerdictReason, &s.DimensionScores, &s.Feedback,
		&s.Completed, &s.StartedAt, &s.EndedAt, &s.CurrentPhase, &s.PhaseEnteredAt, &s.Problem, &s.Processing)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	s.ProblemSlug = s.Problem.Slug
	return &s, nil
}

// CreateOrResume serializes starts for the account. The monthly count and the
// new session are recorded in the same transaction on the primary.
func (r *Repository) CreateOrResume(ctx context.Context, userID, problemID, mode string, timeLimitSecs int, transcript json.RawMessage, interviewLimit func(tier string) (int, error)) (*Session, bool, error) {
	tx, err := r.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback(ctx)
	var tier string
	if err := tx.QueryRow(ctx, `SELECT tier FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&tier); err != nil {
		return nil, false, err
	}
	sess, err := scanSession(tx.QueryRow(ctx, `SELECT `+sessionFields+`
		FROM interview_sessions WHERE user_id = $1 AND problem_id = $2
		ORDER BY started_at DESC, id DESC LIMIT 1`, userID, problemID))
	if err == nil && !sess.Completed && time.Since(sess.StartedAt) < time.Duration(sess.TimeLimitSecs)*time.Second {
		return sess, false, nil
	}
	if err != nil && !errors.Is(err, ErrNotFound) {
		return nil, false, err
	}
	limit, err := interviewLimit(tier)
	if err != nil {
		return nil, false, err
	}
	var used int
	var startedAt time.Time
	if err := tx.QueryRow(ctx, `WITH started AS (SELECT clock_timestamp() AS at)
		SELECT at, (SELECT COUNT(*) FROM interview_sessions WHERE user_id = $1
		AND started_at >= date_trunc('month', at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
		FROM started`, userID).Scan(&startedAt, &used); err != nil {
		return nil, false, err
	}
	if used >= limit {
		return nil, false, &InterviewQuotaExceeded{Limit: limit}
	}
	sess, err = scanSession(tx.QueryRow(ctx, `
		INSERT INTO interview_sessions (user_id, problem_id, mode, time_limit_secs, transcript, started_at, phase_entered_at)
		VALUES ($1, $2, $3::interview_mode, $4, $5::jsonb, $6, $6)
		RETURNING `+sessionFields, userID, problemID, mode, timeLimitSecs, string(transcript), startedAt))
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, false, err
	}
	return sess, true, nil
}

func (r *Repository) GetByID(ctx context.Context, id, userID string) (*Session, error) {
	return scanSession(r.db.QueryRow(ctx, `SELECT `+sessionFields+`
		FROM interview_sessions WHERE id = $1 AND user_id = $2`, id, userID))
}

func (r *Repository) ResumeSummary(ctx context.Context, userID string) (*ResumeSummary, error) {
	var summary ResumeSummary
	err := r.db.QueryRow(ctx, `SELECT s.id, p.slug, p.title, s.started_at, s.time_limit_secs
		FROM (SELECT id, problem_id, started_at, time_limit_secs FROM interview_sessions
			WHERE user_id = $1 AND NOT completed ORDER BY started_at DESC, id DESC LIMIT 1) s
		JOIN problems p ON p.id = s.problem_id`, userID).Scan(&summary.ID, &summary.ProblemSlug, &summary.ProblemTitle,
		&summary.StartedAt, &summary.TimeLimitSecs)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &summary, nil
}

func (r *Repository) GetLatest(ctx context.Context, userID, slug string) (*Session, error) {
	if slug == "" {
		return scanSession(r.db.QueryRow(ctx, `SELECT `+sessionFields+`
			FROM interview_sessions WHERE user_id = $1 AND NOT completed
			ORDER BY started_at DESC, id DESC LIMIT 1`, userID))
	}
	return scanSession(r.db.QueryRow(ctx, `SELECT `+sessionFields+`
		FROM interview_sessions WHERE user_id = $1 AND problem_id = (SELECT id FROM problems WHERE slug = $2)
		ORDER BY started_at DESC, id DESC LIMIT 1`, userID, slug))
}

// ClaimOperation grants a bounded lease for a turn or verdict. Every write
// verifies this lease, so a paused or partitioned pod cannot publish stale work.
func (r *Repository) ClaimOperation(ctx context.Context, id, userID string, leaseSeconds int) (string, error) {
	var operationID string
	err := r.db.QueryRow(ctx, `UPDATE interview_sessions
		SET operation_id = gen_random_uuid(), operation_until = clock_timestamp() + $3 * INTERVAL '1 second'
		WHERE id = $1 AND user_id = $2 AND NOT completed
		  AND (operation_until IS NULL OR operation_until <= clock_timestamp())
		RETURNING operation_id`, id, userID, leaseSeconds).Scan(&operationID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrSessionBusy
	}
	return operationID, err
}

func (r *Repository) ReleaseOperation(ctx context.Context, id, operationID string) error {
	_, err := r.db.Exec(ctx, `UPDATE interview_sessions SET operation_id = NULL, operation_until = NULL
		WHERE id = $1 AND operation_id = $2`, id, operationID)
	return err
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
	IsNudge bool   `json:"is_nudge,omitempty"`
	TurnID  string `json:"turn_id,omitempty"`
}

// transcriptHardCap bounds the stored transcript so a single user can't
// grow a JSONB row to MB-scale by spamming messages. 200 entries is well
// past any realistic interview (typically 20-40 turns) but small enough
// that the row stays cheap to scan/serialize. Older entries roll off
// FIFO-style — Claude already only sees the last 16 via historyWindow,
// so trimming here doesn't change model behaviour.
const transcriptHardCap = 200

// CommitTurn records both turns and the phase together, only for the current lease.
func (r *Repository) CommitTurn(ctx context.Context, id, operationID string, entries []TranscriptEntry, phase string) error {
	transcript, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	tag, err := r.db.Exec(ctx, `UPDATE interview_sessions
		SET transcript = (SELECT jsonb_agg(entry ORDER BY ord) FROM (
			SELECT entry, ord FROM jsonb_array_elements(COALESCE(transcript, '[]'::jsonb) || $3::jsonb)
			WITH ORDINALITY AS items(entry, ord) ORDER BY ord DESC LIMIT $5
		) recent),
		phase_entered_at = CASE WHEN current_phase <> $4 THEN clock_timestamp() ELSE phase_entered_at END,
		current_phase = $4, operation_id = NULL, operation_until = NULL
		WHERE id = $1 AND operation_id = $2 AND operation_until > clock_timestamp() AND NOT completed`,
		id, operationID, string(transcript), phase, transcriptHardCap)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrSessionBusy
	}
	return err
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

func (r *Repository) Finalize(ctx context.Context, id, operationID string, score int, verdict, reason string, dimensions, feedback json.RawMessage, timeUsedSecs int) error {
	tag, err := r.db.Exec(ctx, `
		UPDATE interview_sessions SET
			final_score      = $3,
			verdict          = $4::interview_verdict,
			verdict_reason   = $5,
			dimension_scores = $6::jsonb,
			feedback         = NULLIF($7::jsonb, 'null'::jsonb),
			time_used_secs   = $8,
			completed        = true,
			ended_at         = clock_timestamp(),
			operation_id     = NULL,
			operation_until  = NULL
		WHERE id = $1 AND operation_id = $2 AND operation_until > clock_timestamp() AND NOT completed
	`, id, operationID, score, verdict, reason, string(dimensions), string(feedback), timeUsedSecs)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrSessionBusy
	}
	return err
}

// ProblemContext holds everything the interviewer needs to conduct a
// rubric-aligned, problem-type-aware session.
type ProblemContext struct {
	Title        string
	Description  string
	ProblemType  string // build | debug | optimize | design
	Rubric       json.RawMessage
	TierRequired string
	Active       bool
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
		SELECT title, description, problem_type, COALESCE(eval_rubric, '[]'::jsonb), tier_required, is_active
		FROM problems WHERE id = $1
	`, problemID).Scan(&pc.Title, &pc.Description, &pc.ProblemType, &pc.Rubric, &pc.TierRequired, &pc.Active)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrBadProblem
		}
		return nil, fmt.Errorf("get problem context: %w", err)
	}
	return &pc, nil
}
