package users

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
	ErrNotFound     = errors.New("user not found")
	ErrInvalidTrack = errors.New("invalid track")
)

// ValidTracks is the closed set of values accepted for selected_track.
// Matches problem_category enum + company track names used in company_tags.
var ValidTracks = map[string]bool{
	// Skill categories (problem_category enum)
	"react_agent": true, "tool_use": true, "prompt_engineering": true,
	"memory_systems": true, "multi_agent": true, "evaluation": true,
	"safety_guardrails": true, "production_scaling": true, "rag": true,
	"workflow_design": true,
	// Company tracks
	"anthropic": true, "openai": true, "google": true,
	"microsoft": true, "meta": true, "amazon": true,
}

// CalendarDay represents one day in the streak calendar heatmap.
type CalendarDay struct {
	Date                string `json:"date"` // "2006-01-02"
	ProblemsSolved      int    `json:"problems_solved"`
	ScoreEarned         int    `json:"score_earned"`
	Level               int    `json:"level"` // Activity intensity from 0 to 4
	InterviewsCompleted int    `json:"interviews_completed,omitempty"`
}

type Profile struct {
	ID                string          `json:"id"`
	Username          string          `json:"username"`
	AvatarURL         *string         `json:"avatar_url"`
	Tier              string          `json:"tier"`
	GlobalRank        int             `json:"global_rank"`
	TotalScore        int             `json:"total_score"`
	ProblemsSolved    int             `json:"problems_solved"`
	ProblemsAttempted int             `json:"problems_attempted"`
	StreakDays        int             `json:"streak_days"`
	LongestStreak     int             `json:"longest_streak"`
	LastActiveAt      *time.Time      `json:"last_active_at"`
	CreatedAt         time.Time       `json:"created_at"`
	SkillBreakdown    json.RawMessage `json:"skill_breakdown"`
	SelectedTrack     *string         `json:"selected_track"` // nullable — nil = no roadmap chosen
}

// SubmissionSummary is a lightweight row returned by the submission history list.
// It omits heavy fields (content, feedback) to keep list responses small.
type SubmissionSummary struct {
	ID             string `json:"id"`
	ProblemID      string `json:"problem_id"`
	ProblemTitle   string `json:"problem_title"`
	ProblemSlug    string `json:"problem_slug"`
	SubmissionType string `json:"submission_type"`
	Status         string `json:"status"`
	Score          *int   `json:"score"` // nil when pending/evaluating/error
	SubmittedAt    string `json:"submitted_at"`
}

// SubmissionHistory is the paginated response for GET /users/me/submissions.
type SubmissionHistory struct {
	Submissions []SubmissionSummary `json:"submissions"`
	Total       int                 `json:"total"`
	Limit       int                 `json:"limit"`
	Offset      int                 `json:"offset"`
}

type Repository struct {
	db *pgxpool.Pool
}

func NewRepository(db *pgxpool.Pool) *Repository {
	return &Repository{db: db}
}

func (r *Repository) GetProfileRevision(ctx context.Context, username string) (string, time.Time, error) {
	var userID string
	var updatedAt time.Time
	err := r.db.QueryRow(ctx, `SELECT id, updated_at FROM users WHERE username = $1`, username).Scan(&userID, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", time.Time{}, ErrNotFound
	}
	return userID, updatedAt, err
}

func (r *Repository) GetByUsername(ctx context.Context, username string) (*Profile, error) {
	var p Profile
	err := r.db.QueryRow(ctx, `
		SELECT id, username, avatar_url, tier, global_rank, total_score,
		       problems_solved, problems_attempted, streak_days, longest_streak,
		       last_active_at, created_at, skill_breakdown,
		       selected_track
		FROM user_profile
		WHERE username = $1
	`, username).Scan(
		&p.ID, &p.Username, &p.AvatarURL, &p.Tier, &p.GlobalRank, &p.TotalScore,
		&p.ProblemsSolved, &p.ProblemsAttempted, &p.StreakDays, &p.LongestStreak,
		&p.LastActiveAt, &p.CreatedAt, &p.SkillBreakdown, &p.SelectedTrack,
	)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get user by username: %w", err)
	}
	return &p, nil
}

func (r *Repository) GetInterviewUsage(ctx context.Context, userID string) (int, string, error) {
	var tier string
	var used int
	err := r.db.QueryRow(ctx, `SELECT tier, (SELECT COUNT(*) FROM interview_sessions
		WHERE user_id = users.id AND started_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
		FROM users WHERE id = $1`, userID).Scan(&tier, &used)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, "", ErrNotFound
	}
	return used, tier, err
}

// GetCalendar returns the last 365 days of activity for a user.
//
// Submission activity comes from streaks. Completed interviews are included
// only for the authenticated owner's calendar.
func (r *Repository) GetCalendar(ctx context.Context, userID string, includeInterviews bool) ([]CalendarDay, error) {
	rows, err := r.db.Query(ctx, `
		WITH today AS (SELECT (NOW() AT TIME ZONE 'UTC')::date AS day),
		activity AS (
			SELECT streak_date AS day, problems_solved, score_earned, 0 AS interviews_completed
			FROM streaks, today
			WHERE user_id = $1 AND streak_date BETWEEN today.day - 364 AND today.day
			UNION ALL
			SELECT (ended_at AT TIME ZONE 'UTC')::date, 0, 0, COUNT(*)::int
			FROM interview_sessions, today
			WHERE $2::boolean AND user_id = $1 AND completed
			  AND ended_at >= ((today.day - 364)::timestamp AT TIME ZONE 'UTC')
			  AND ended_at < ((today.day + 1)::timestamp AT TIME ZONE 'UTC')
			GROUP BY (ended_at AT TIME ZONE 'UTC')::date
		), totals AS (
			SELECT day, SUM(problems_solved) AS submissions, SUM(score_earned) AS score,
			       SUM(interviews_completed) AS interviews
			FROM activity GROUP BY day
		)
		SELECT
			to_char(day, 'YYYY-MM-DD'), submissions, score, interviews,
			CASE
				WHEN submissions + interviews = 0 THEN 0
				WHEN submissions + interviews = 1 THEN 1
				WHEN submissions + interviews <= 3 THEN 2
				WHEN submissions + interviews <= 5 THEN 3
				ELSE 4
			END AS level
		FROM totals ORDER BY day
	`, userID, includeInterviews)
	if err != nil {
		return nil, fmt.Errorf("get calendar: %w", err)
	}
	defer rows.Close()

	var days []CalendarDay
	for rows.Next() {
		var d CalendarDay
		if err := rows.Scan(&d.Date, &d.ProblemsSolved, &d.ScoreEarned, &d.InterviewsCompleted, &d.Level); err != nil {
			return nil, fmt.Errorf("scan calendar: %w", err)
		}
		days = append(days, d)
	}
	if rows.Err() != nil {
		return nil, rows.Err()
	}
	if days == nil {
		days = []CalendarDay{} // never return nil — JSON encodes as []
	}
	return days, nil
}

func (r *Repository) GetByID(ctx context.Context, id string) (*Profile, error) {
	var p Profile
	err := r.db.QueryRow(ctx, `
		SELECT id, username, avatar_url, tier, global_rank, total_score,
		       problems_solved, problems_attempted, streak_days, longest_streak,
		       last_active_at, created_at, skill_breakdown,
		       selected_track
		FROM user_profile
		WHERE id = $1
	`, id).Scan(
		&p.ID, &p.Username, &p.AvatarURL, &p.Tier, &p.GlobalRank, &p.TotalScore,
		&p.ProblemsSolved, &p.ProblemsAttempted, &p.StreakDays, &p.LongestStreak,
		&p.LastActiveAt, &p.CreatedAt, &p.SkillBreakdown, &p.SelectedTrack,
	)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get user by id: %w", err)
	}
	return &p, nil
}

// ListSubmissions returns a paginated, lightweight submission history for a user.
// Joins problems so the response includes title + slug — avoids N+1 on the client.
// status filter is optional; empty string = all terminal statuses.
func (r *Repository) ListSubmissions(ctx context.Context, userID, statusFilter string, limit, offset int) (*SubmissionHistory, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}

	tx, err := r.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// Count query — reuses the same filter so pagination totals are accurate.
	countArgs := []any{userID}
	countWhere := "s.user_id = $1"
	if statusFilter != "" {
		countWhere += " AND s.status = $2"
		countArgs = append(countArgs, statusFilter)
	}

	var total int
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM submissions s WHERE `+countWhere, countArgs...,
	).Scan(&total); err != nil {
		return nil, fmt.Errorf("count submissions: %w", err)
	}

	// List query — newest first, joins problems for title/slug.
	listArgs := []any{userID}
	listWhere := "s.user_id = $1"
	if statusFilter != "" {
		listWhere += " AND s.status = $2"
		listArgs = append(listArgs, statusFilter)
	}
	limitPlaceholder := fmt.Sprintf("$%d", len(listArgs)+1)
	offsetPlaceholder := fmt.Sprintf("$%d", len(listArgs)+2)
	listArgs = append(listArgs, limit, offset)

	rows, err := tx.Query(ctx, `
		SELECT s.id, s.problem_id, p.title, p.slug,
		       s.submission_type, s.status, s.score,
		       s.submitted_at
		FROM submissions s
		JOIN problems p ON p.id = s.problem_id
		WHERE `+listWhere+`
		ORDER BY s.submitted_at DESC, s.id DESC
		LIMIT `+limitPlaceholder+` OFFSET `+offsetPlaceholder,
		listArgs...,
	)
	if err != nil {
		return nil, fmt.Errorf("list submissions: %w", err)
	}
	defer rows.Close()

	subs := make([]SubmissionSummary, 0, limit)
	for rows.Next() {
		var s SubmissionSummary
		var submittedAt time.Time
		if err := rows.Scan(
			&s.ID, &s.ProblemID, &s.ProblemTitle, &s.ProblemSlug,
			&s.SubmissionType, &s.Status, &s.Score, &submittedAt,
		); err != nil {
			return nil, fmt.Errorf("scan submission: %w", err)
		}
		s.SubmittedAt = submittedAt.UTC().Format(time.RFC3339)
		subs = append(subs, s)
	}
	if rows.Err() != nil {
		return nil, fmt.Errorf("rows error: %w", rows.Err())
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &SubmissionHistory{
		Submissions: subs,
		Total:       total,
		Limit:       limit,
		Offset:      offset,
	}, nil
}

// ExportSubmissions returns every submission row for a user as a map slice.
// Returns map[string]any (not a typed struct) so new columns added to the
// submissions table appear in exports automatically — GDPR portability is
// "all the data we have", not "the subset we modeled in Go".
func (r *Repository) ExportSubmissions(ctx context.Context, userID string) ([]map[string]any, error) {
	rows, err := r.db.Query(ctx, `
		SELECT id, problem_id, content, status, score, feedback, rubric_scores,
		       tokens_used, created_at, evaluated_at
		FROM submissions WHERE user_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return collectMaps(rows), nil
}

// ExportInterviews — full transcript and verdict per session.
func (r *Repository) ExportInterviews(ctx context.Context, userID string) ([]map[string]any, error) {
	rows, err := r.db.Query(ctx, `
		SELECT id, problem_id, mode, transcript, verdict, score, dimension_scores,
		       verdict_reason, started_at, completed_at, time_used_secs
		FROM interview_sessions WHERE user_id = $1 ORDER BY started_at`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return collectMaps(rows), nil
}

// ExportSandboxRuns — code execution audit log.
func (r *Repository) ExportSandboxRuns(ctx context.Context, userID string) ([]map[string]any, error) {
	rows, err := r.db.Query(ctx, `
		SELECT id, problem_id, code, language, runtime, output, error,
		       exit_code, duration_ms, ran_at
		FROM sandbox_runs WHERE user_id = $1 ORDER BY ran_at`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return collectMaps(rows), nil
}

// collectMaps drains pgx rows into []map[string]any, using FieldDescriptions
// to label columns. Used by all Export* functions so adding a new SELECT
// column auto-flows into the export with no further wiring.
func collectMaps(rows pgx.Rows) []map[string]any {
	out := []map[string]any{}
	fields := rows.FieldDescriptions()
	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			continue
		}
		row := make(map[string]any, len(fields))
		for i, f := range fields {
			row[string(f.Name)] = vals[i]
		}
		out = append(out, row)
	}
	return out
}

// DeleteUser removes the user row and all related data via ON DELETE CASCADE.
// Idempotent — a missing row produces 0 rows affected, returns nil.
//
// The schema's foreign keys (submissions, sandbox_runs, skill_scores,
// user_problem_stats, streaks, daily_challenge_entries, interview_sessions,
// subscriptions) all reference users(id) ON DELETE CASCADE, so this single
// statement performs the full erasure in one transaction.
func (r *Repository) DeleteUser(ctx context.Context, userID string) error {
	if _, err := r.db.Exec(ctx, `DELETE FROM users WHERE id = $1`, userID); err != nil {
		return fmt.Errorf("delete user: %w", err)
	}
	return nil
}

// UpdateTrack sets the user's selected learning track.
// Pass an empty string to clear the selection (sets NULL in DB).
func (r *Repository) UpdateTrack(ctx context.Context, userID, track string) error {
	var err error
	if track == "" {
		_, err = r.db.Exec(ctx,
			`UPDATE users SET selected_track = NULL, updated_at = NOW() WHERE id = $1`, userID)
	} else {
		_, err = r.db.Exec(ctx,
			`UPDATE users SET selected_track = $1, updated_at = NOW() WHERE id = $2`, track, userID)
	}
	if err != nil {
		return fmt.Errorf("update track: %w", err)
	}
	return nil
}
