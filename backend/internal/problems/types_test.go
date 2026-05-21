package problems

import (
	"encoding/json"
	"testing"
)

func TestListParamsDefaults(t *testing.T) {
	// When Limit is 0, service should handle it — this tests the zero value behavior
	params := ListParams{}
	if params.Limit != 0 {
		t.Errorf("default Limit = %d, want 0", params.Limit)
	}
	if params.Offset != 0 {
		t.Errorf("default Offset = %d, want 0", params.Offset)
	}
}

func TestProblemJSONSerialization(t *testing.T) {
	rubric := json.RawMessage(`{"criteria":[{"name":"Tool Selection","weight":0.3}]}`)
	p := Problem{
		ID:         "test-id",
		Slug:       "react-agent-build",
		Title:      "Build a ReAct Agent",
		Difficulty: "medium",
		Category:   "react_agent",
		EvalRubric: rubric,
		CompanyTags: []string{"openai", "anthropic"},
	}

	b, err := json.Marshal(p)
	if err != nil {
		t.Fatalf("marshal Problem: %v", err)
	}

	var got Problem
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("unmarshal Problem: %v", err)
	}

	if got.Slug != p.Slug {
		t.Errorf("Slug = %q, want %q", got.Slug, p.Slug)
	}
	if len(got.CompanyTags) != 2 {
		t.Errorf("CompanyTags len = %d, want 2", len(got.CompanyTags))
	}
}

func TestProblemListItemOptionalFields(t *testing.T) {
	item := ProblemListItem{
		Slug:     "test-problem",
		Solved:   nil,
		BestScore: nil,
	}

	b, err := json.Marshal(item)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}

	var m map[string]any
	json.Unmarshal(b, &m)

	// nil pointer fields should be omitted (omitempty)
	if _, ok := m["solved"]; ok {
		t.Error("solved should be omitted when nil")
	}
	if _, ok := m["best_score"]; ok {
		t.Error("best_score should be omitted when nil")
	}
}

func TestDifficultyValues(t *testing.T) {
	valid := []string{"easy", "medium", "hard"}
	for _, d := range valid {
		p := ProblemListItem{Difficulty: d}
		if p.Difficulty != d {
			t.Errorf("Difficulty %q not preserved", d)
		}
	}
}
