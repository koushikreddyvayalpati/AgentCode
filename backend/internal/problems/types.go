package problems

import (
	"encoding/json"
	"time"
)

type Problem struct {
	ID                string          `json:"id"`
	Slug              string          `json:"slug"`
	Title             string          `json:"title"`
	Difficulty        string          `json:"difficulty"`
	Category          string          `json:"category"`
	ProblemType       string          `json:"problem_type"`
	TierRequired      string          `json:"tier_required"`
	Description       string          `json:"description"`
	StarterCode       *string         `json:"starter_code,omitempty"`
	BrokenCode        *string         `json:"broken_code,omitempty"`
	ExpectedBehaviour *string         `json:"expected_behaviour,omitempty"`
	EvalRubric        json.RawMessage `json:"eval_rubric"`
	Hints             json.RawMessage `json:"hints,omitempty"`
	Solution          *string         `json:"solution,omitempty"`
	SolutionCode      *string         `json:"solution_code,omitempty"`
	CompanyTags       []string        `json:"company_tags"`
	SolveCount        int             `json:"solve_count"`
	AttemptCount      int             `json:"attempt_count"`
	AvgScore          float64         `json:"avg_score"`
	SortOrder         int             `json:"sort_order"`
	CreatedAt         time.Time       `json:"created_at"`
}

type ProblemListItem struct {
	ID           string   `json:"id"`
	Slug         string   `json:"slug"`
	Title        string   `json:"title"`
	Difficulty   string   `json:"difficulty"`
	Category     string   `json:"category"`
	ProblemType  string   `json:"problem_type"`
	TierRequired string   `json:"tier_required"`
	CompanyTags  []string `json:"company_tags"`
	SolveCount   int      `json:"solve_count"`
	AttemptCount int      `json:"attempt_count"`
	AvgScore     float64  `json:"avg_score"`
	// User-specific (populated if authenticated)
	Solved    *bool `json:"solved,omitempty"`
	BestScore *int  `json:"best_score,omitempty"`
}

type ListParams struct {
	Difficulty  string
	Category    string
	ProblemType string
	FreeOnly    bool
	Company     string
	Search      string
	Limit       int
	Offset      int
}
