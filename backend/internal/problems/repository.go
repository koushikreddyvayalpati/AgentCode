package problems

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct {
	db *pgxpool.Pool
}

func NewRepository(db *pgxpool.Pool) *Repository {
	return &Repository{db: db}
}

// ListGlobal returns the problem catalogue without any per-user fields.
// This is the share-across-all-users path: same filter combo → same SQL
// result → ONE cache entry serves 10M users.
//
// The (solved, best_score) overlay is fetched separately via GetUserStats
// and composed at the service layer. This separation is the difference
// between "10M cache entries" (was) and "N cache entries where N=number
// of distinct filter combos" (is).
func (r *Repository) ListGlobal(ctx context.Context, params ListParams) ([]ProblemListItem, error) {
	args := []any{}
	argN := 0

	where := "WHERE pr.is_active = true"

	addArg := func(v any) string {
		argN++
		args = append(args, v)
		return fmt.Sprintf("$%d", argN)
	}

	if params.Difficulty != "" {
		where += " AND pr.difficulty = " + addArg(params.Difficulty) + "::difficulty_level"
	}
	if params.Category != "" {
		where += " AND pr.category = " + addArg(params.Category) + "::problem_category"
	}
	if params.ProblemType != "" {
		where += " AND pr.problem_type = " + addArg(params.ProblemType) + "::problem_type"
	}
	if params.FreeOnly {
		where += " AND pr.tier_required = 'free'"
	}
	if params.Company != "" {
		where += " AND pr.company_tags @> ARRAY[" + addArg(params.Company) + "]::text[]"
	}
	if params.Search != "" {
		where += " AND pr.title ILIKE " + addArg("%"+params.Search+"%")
	}

	// Defence-in-depth limit clamp. The handler already bounds this, but the
	// repo enforces its own ceiling so a future caller can't issue an
	// unbounded scan. 500 matches the handler cap — high enough to render
	// the whole curated problem bank in one page, low enough to bound cost.
	limit := params.Limit
	if limit <= 0 || limit > 500 {
		limit = 50
	}
	offset := params.Offset

	limitArg := addArg(limit)
	offsetArg := addArg(offset)

	query := fmt.Sprintf(`
		SELECT pr.id, pr.slug, pr.title, pr.difficulty, pr.category,
		       pr.problem_type, pr.tier_required, pr.company_tags,
		       pr.solve_count, pr.attempt_count, pr.avg_score
		FROM problems pr
		%s
		ORDER BY pr.sort_order ASC, pr.created_at ASC, pr.id ASC
		LIMIT %s OFFSET %s
	`, where, limitArg, offsetArg)

	rows, err := r.db.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list problems global: %w", err)
	}
	defer rows.Close()

	var items []ProblemListItem
	for rows.Next() {
		var item ProblemListItem
		if err := rows.Scan(
			&item.ID, &item.Slug, &item.Title, &item.Difficulty, &item.Category,
			&item.ProblemType, &item.TierRequired, &item.CompanyTags,
			&item.SolveCount, &item.AttemptCount, &item.AvgScore,
		); err != nil {
			return nil, fmt.Errorf("scan problem list: %w", err)
		}
		// Explicitly nil — overlay is applied later by the service layer.
		item.Solved = nil
		item.BestScore = nil
		items = append(items, item)
	}
	return items, rows.Err()
}

// UserProblemStat is the minimal per-user overlay for a single problem.
// Sent as a compact map so the network payload scales with what the user
// has DONE, not the size of the catalogue.
type UserProblemStat struct {
	Solved    bool  `json:"solved"`
	BestScore int16 `json:"best_score"`
}

// GetUserStats returns the user's per-problem state as a map keyed by
// problem_id. Returns ONLY rows where the user has at least attempted
// the problem — typical engaged user touches 5-30 problems out of 200+,
// so payloads stay tiny (~30 entries × 80 bytes ≈ 2.4KB).
//
// At 10M users this query hits the (user_id, problem_id) unique index;
// per-call cost is O(log N) over the user's own row count, not the
// catalogue size.
func (r *Repository) GetUserStats(ctx context.Context, userID string) (map[string]UserProblemStat, error) {
	rows, err := r.db.Query(ctx, `
		SELECT problem_id, solved, best_score
		FROM user_problem_stats
		WHERE user_id = $1
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("get user stats: %w", err)
	}
	defer rows.Close()

	out := make(map[string]UserProblemStat, 32)
	for rows.Next() {
		var pid string
		var s UserProblemStat
		if err := rows.Scan(&pid, &s.Solved, &s.BestScore); err != nil {
			return nil, fmt.Errorf("scan user stats: %w", err)
		}
		out[pid] = s
	}
	return out, rows.Err()
}

func (r *Repository) GetBySlug(ctx context.Context, slug string, userTier string) (*Problem, error) {
	// Always fetch all fields; tier-based stripping is done in the service layer.
	// Using CASE WHEN $2::text in SQL breaks with PgBouncer simple-protocol mode
	// because pgx sends untyped parameters and PostgreSQL can't resolve the CASE type.
	row := r.db.QueryRow(ctx, `
		SELECT id, slug, title, difficulty, category, problem_type, tier_required,
		       description, starter_code, broken_code, expected_behaviour,
		       eval_rubric, company_tags, solve_count, attempt_count, avg_score, sort_order, created_at,
		       hints, solution, solution_code
		FROM problems
		WHERE slug = $1 AND is_active = true
	`, slug)

	var p Problem
	if err := row.Scan(
		&p.ID, &p.Slug, &p.Title, &p.Difficulty, &p.Category, &p.ProblemType, &p.TierRequired,
		&p.Description, &p.StarterCode, &p.BrokenCode, &p.ExpectedBehaviour,
		&p.EvalRubric, &p.CompanyTags, &p.SolveCount, &p.AttemptCount, &p.AvgScore,
		&p.SortOrder, &p.CreatedAt,
		&p.Hints, &p.Solution, &p.SolutionCode,
	); err != nil {
		if err == pgx.ErrNoRows {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get problem by slug: %w", err)
	}
	return &p, nil
}

var ErrNotFound = fmt.Errorf("problem not found")
