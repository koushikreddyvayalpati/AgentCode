package submissions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Submission struct {
	ID             string          `json:"id"`
	UserID         string          `json:"user_id"`
	ProblemID      string          `json:"problem_id"`
	Content        string          `json:"content,omitempty"`
	SubmissionType string          `json:"submission_type"`
	Status         string          `json:"status"`
	Score          *int            `json:"score,omitempty"`
	RubricScores   json.RawMessage `json:"rubric_scores,omitempty"`
	Feedback       *string         `json:"feedback,omitempty"`
	Strengths      json.RawMessage `json:"strengths,omitempty"`
	Gaps           json.RawMessage `json:"gaps,omitempty"`
	ModelComparison *string        `json:"model_comparison,omitempty"`
	TokensUsed     *int            `json:"tokens_used,omitempty"`
	EvalLatencyMs  *int            `json:"eval_latency_ms,omitempty"`
	// Eval lifecycle timestamps — used by phase UI and observability.
	QueuedAt        *time.Time      `json:"queued_at,omitempty"`
	EvalStartedAt   *time.Time      `json:"eval_started_at,omitempty"`
	EvalCompletedAt *time.Time      `json:"eval_completed_at,omitempty"`
	ErrorCode       *string         `json:"error_code,omitempty"`
	SubmittedAt     time.Time       `json:"submitted_at"`
}

type Repository struct {
	db *pgxpool.Pool
}

func NewRepository(db *pgxpool.Pool) *Repository {
	return &Repository{db: db}
}

func (r *Repository) Create(ctx context.Context, userID, problemID, content, subType string) (*Submission, error) {
	var s Submission
	err := r.db.QueryRow(ctx, `
		INSERT INTO submissions (user_id, problem_id, content, submission_type, status, queued_at)
		VALUES ($1, $2, $3, $4::submission_type, 'pending', NOW())
		RETURNING id, user_id, problem_id, content, submission_type, status, queued_at, submitted_at
	`, userID, problemID, content, subType).Scan(
		&s.ID, &s.UserID, &s.ProblemID, &s.Content, &s.SubmissionType, &s.Status, &s.QueuedAt, &s.SubmittedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("insert submission: %w", err)
	}
	return &s, nil
}

func (r *Repository) GetByID(ctx context.Context, id, userID string) (*Submission, error) {
	var s Submission
	// Ownership filter in SQL — avoids fetching the row at all for unauthorized access.
	// Returns ErrNoRows for both "not found" and "found but wrong user"; we map both to ErrNotFound
	// so callers can't enumerate other users' submission IDs via timing differences.
	err := r.db.QueryRow(ctx, `
		SELECT id, user_id, problem_id, submission_type, status, score,
		       rubric_scores, feedback, strengths, gaps, model_comparison,
		       tokens_used, eval_latency_ms,
		       queued_at, eval_started_at, eval_completed_at, error_code,
		       submitted_at
		FROM submissions
		WHERE id = $1 AND user_id = $2
	`, id, userID).Scan(
		&s.ID, &s.UserID, &s.ProblemID, &s.SubmissionType, &s.Status, &s.Score,
		&s.RubricScores, &s.Feedback, &s.Strengths, &s.Gaps, &s.ModelComparison,
		&s.TokensUsed, &s.EvalLatencyMs,
		&s.QueuedAt, &s.EvalStartedAt, &s.EvalCompletedAt, &s.ErrorCode,
		&s.SubmittedAt,
	)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get submission: %w", err)
	}
	return &s, nil
}

func (r *Repository) UpdateEvaluating(ctx context.Context, id string) error {
	_, err := r.db.Exec(ctx, `
		UPDATE submissions SET status = 'evaluating', eval_started_at = NOW() WHERE id = $1
	`, id)
	return err
}

func (r *Repository) UpdateResult(ctx context.Context, id string, score int, feedback, status string, rubric json.RawMessage, strengths, gaps []string, comparison string, tokens, latencyMs int) error {
	strengthsJSON, _ := json.Marshal(strengths)
	gapsJSON, _ := json.Marshal(gaps)

	// Pass JSONB values as string, not []byte.
	// In PgBouncer simple-protocol mode pgx sends []byte as bytea hex,
	// which PostgreSQL rejects for jsonb columns (SQLSTATE 22P02).
	// Passing as string lets PostgreSQL parse it as JSON text directly.
	_, err := r.db.Exec(ctx, `
		UPDATE submissions SET
			status            = $2::submission_status,
			score             = $3,
			feedback          = $4,
			rubric_scores     = $5::jsonb,
			strengths         = $6::jsonb,
			gaps              = $7::jsonb,
			model_comparison  = $8,
			tokens_used       = $9,
			eval_latency_ms   = $10,
			eval_completed_at = NOW()
		WHERE id = $1
	`, id, status, score, feedback,
		string(rubric), string(strengthsJSON), string(gapsJSON),
		comparison, tokens, latencyMs)
	if err != nil {
		return fmt.Errorf("update submission result: %w", err)
	}
	return nil
}

func (r *Repository) UpdateError(ctx context.Context, id, errorCode string) error {
	_, err := r.db.Exec(ctx, `
		UPDATE submissions SET
			status            = 'error',
			error_code        = $2,
			eval_completed_at = NOW()
		WHERE id = $1
	`, id, errorCode)
	return err
}

// CountTodayFree returns how many submissions user made today.
func (r *Repository) CountToday(ctx context.Context, userID string) (int, error) {
	var count int
	err := r.db.QueryRow(ctx, `
		SELECT COUNT(*) FROM submissions
		WHERE user_id = $1 AND submitted_at >= CURRENT_DATE
	`, userID).Scan(&count)
	return count, err
}

// GetProblemForEval returns problem details needed for evaluation.
type ProblemForEval struct {
	ID          string
	Title       string
	Description string
	EvalRubric  json.RawMessage
}

// GetProblemTier returns the tier_required for a problem (or ErrProblemNotFound).
// Lightweight — used by Submit to gate free-tier users out of Pro problems
// before queueing an eval. Cached in-process so the check costs ~zero on
// repeat submissions to the same problem.
func (r *Repository) GetProblemTier(ctx context.Context, problemID string) (string, error) {
	var tier string
	err := r.db.QueryRow(ctx, `SELECT tier_required::text FROM problems WHERE id = $1`, problemID).Scan(&tier)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrProblemNotFound
		}
		return "", fmt.Errorf("get problem tier: %w", err)
	}
	return tier, nil
}

func (r *Repository) GetProblemForEval(ctx context.Context, problemID string) (*ProblemForEval, error) {
	var p ProblemForEval
	err := r.db.QueryRow(ctx, `
		SELECT id, title, description, eval_rubric FROM problems WHERE id = $1
	`, problemID).Scan(&p.ID, &p.Title, &p.Description, &p.EvalRubric)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, ErrProblemNotFound
		}
		return nil, fmt.Errorf("get problem for eval: %w", err)
	}
	return &p, nil
}
