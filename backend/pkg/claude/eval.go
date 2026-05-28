package claude

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/anthropics/anthropic-sdk-go"
)

type EvalResult struct {
	Score      int            `json:"score"`
	Feedback   string         `json:"feedback"`
	Strengths  []string       `json:"strengths"`
	Gaps       []string       `json:"gaps"`
	Comparison string         `json:"model_comparison"`
	Rubric     map[string]int `json:"rubric_scores"`
	TokensUsed int            `json:"-"`
	// Full Anthropic Usage block so callers can apply tier-aware spend caps
	// using the exact cache_read / cache_write / input / output breakdown.
	Usage anthropic.Usage `json:"-"`
}

type EvalInput struct {
	ProblemTitle       string
	ProblemDescription string
	EvalRubric         json.RawMessage
	UserSubmission     string
	SubmissionType     string
}

// evalSystemPrompt is the core scoring engine.
//
// Key design decisions:
//   - Explicit weighted algorithm: score = Σ(criterion_score × weight). Claude must do the math.
//   - Signal-level checking: each criterion has `signals` — Claude scores by counting covered signals.
//   - Anchored bands with examples stop score drift between evaluations.
//   - Production bonus (≤10 pts) rewards candidates who think beyond the immediate fix.
//   - Mandatory JSON-only output with no fences prevents parse failures.
const evalSystemPrompt = `You are an expert AI systems engineer evaluating interview answers. Score with the precision of a calibrated senior engineer at Anthropic, Google DeepMind, or OpenAI.

## SCORING ALGORITHM — follow this exactly, in order:

### Step 1 — Score each rubric criterion
For each criterion in the rubric:
1. Read its "signals" list carefully.
2. Determine which signals the candidate's answer explicitly addresses.
3. criterion_score = (signals_addressed / total_signals) × 100
   - If 0 signals: 0. If all signals: 100. Partial credit for partial coverage.
   - Adjust ±10 if the candidate's depth/clarity is notably better or worse than the signals suggest.

### Step 2 — Compute weighted final score
final_score = Σ(criterion_score × weight)
The weights in the rubric sum to 1.0. Use them exactly as given.
Round to the nearest integer.

### Step 3 — Apply production bonus (0–10 points)
Add up to 10 bonus points ONLY if the answer addresses concerns that go beyond the rubric:
monitoring/alerting, cost controls, failure mode handling, or scale considerations.
Only award this bonus if the answer is already above 50.

### Step 4 — Final score = weighted_score + production_bonus (capped at 100)

## SCORE ANCHORS (calibration reference):
- 95+: Every signal covered, expert depth on all criteria, proactive production thinking
- 80–94: Most signals covered, solid on all criteria, some production awareness
- 65–79: Core signals covered, shallow on 1–2 criteria
- 45–64: Missing key signals on multiple criteria, partial understanding
- 20–44: Surface-level answer, most signals absent
- 0–19: Essentially no answer, fundamental misunderstanding

## OUTPUT RULES:
- Return ONLY valid JSON — no markdown fences, no explanation outside JSON
- Never omit any field
- "feedback" = 2–4 paragraphs of specific, actionable narrative
- "strengths" = list of specific things the candidate did well (cite signals by name)
- "gaps" = list of specific signals that were missed, each phrased as what the candidate should have said
- "model_comparison" = 2–3 sentences on what a top-10% answer would have included
- "rubric_scores" = the per-criterion scores from Step 1

JSON shape:
{
  "score": <integer 0-100>,
  "feedback": "<2-4 paragraph narrative>",
  "strengths": ["<specific strength>", ...],
  "gaps": ["<specific gap — what was missing>", ...],
  "model_comparison": "<what a top answer would have included>",
  "rubric_scores": { "<criterion_name>": <0-100>, ... }
}`

// NOTE: Anthropic Structured Outputs (output_config.format.json_schema) does not
// support dynamic-key objects (additionalProperties: <schema>) as of 2026-04.
// Our rubric_scores field has one key per rubric criterion — keys are unknown at
// compile time, so we cannot satisfy the `additionalProperties: false` constraint.
// We use prompt-based JSON enforcement instead (system prompt already requires
// JSON-only output), which is fully sufficient for a model like claude-sonnet-4-6.

func (c *Client) Evaluate(ctx context.Context, input EvalInput) (*EvalResult, error) {
	// Cap submission length to prevent cost explosion from malicious inputs.
	sub := input.UserSubmission
	if len(sub) > 6000 {
		sub = sub[:6000] + "\n[truncated]"
	}

	rubricText := strings.TrimSpace(string(input.EvalRubric))
	if rubricText == "" {
		rubricText = "[]"
	}

	// System prompt structure for prompt caching:
	//   Block 1 (cached): static scoring algorithm — same for every eval ever
	//   Block 2 (cached): problem context + rubric — same for every submission
	//                     to this problem
	//   User message:    just the candidate's submission (varies per request)
	//
	// Effect: 50 users solving the same problem within 5 minutes pay full
	// price only on the first eval. Subsequent evals read the system blocks
	// from cache at 10% cost. Per CLAUDE.md cost math, this turns a $54/mo
	// eval bill at 9k evals into ~$15/mo.
	problemBlock := fmt.Sprintf(
		"## Problem: %s\n\n## Problem Description:\n%s\n\n## Evaluation Rubric (JSON):\n%s",
		input.ProblemTitle, input.ProblemDescription, rubricText,
	)

	systemBlocks := []anthropic.TextBlockParam{
		cachedTextBlock(evalSystemPrompt),
		cachedTextBlock(problemBlock),
	}

	userPrompt := fmt.Sprintf(
		"## Candidate's Answer (%s):\n%s\n\nApply the scoring algorithm from the system prompt. Return JSON only.",
		input.SubmissionType, sub,
	)

	msg, err := c.callBreaker(ctx, anthropic.MessageNewParams{
		Model:       c.model,
		MaxTokens:   c.maxTokens,
		Temperature: anthropic.Float(0.2),
		System:      systemBlocks,
		Messages: []anthropic.MessageParam{
			anthropic.NewUserMessage(anthropic.NewTextBlock(userPrompt)),
		},
	})
	if err != nil {
		var apierr *anthropic.Error
		if errors.As(err, &apierr) && apierr.StatusCode == 429 {
			return nil, ErrRateLimited
		}
		return nil, fmt.Errorf("claude complete: %w", err)
	}

	if len(msg.Content) == 0 {
		return nil, fmt.Errorf("empty claude response")
	}

	// Structured outputs still returns normal content blocks; don't assume the first block is text.
	// Concatenate all text blocks to be robust to multi-block responses.
	var sb strings.Builder
	for _, block := range msg.Content {
		switch v := block.AsAny().(type) {
		case anthropic.TextBlock:
			sb.WriteString(v.Text)
		}
	}
	raw := strings.TrimSpace(sb.String())
	if raw == "" {
		return nil, fmt.Errorf("empty claude text content")
	}

	var result EvalResult
	if err := json.Unmarshal([]byte(raw), &result); err != nil {
		preview := raw
		if len(preview) > 500 {
			preview = preview[:500] + "...[truncated]"
		}
		return nil, fmt.Errorf("parse eval json: %w (raw: %s)", err, preview)
	}

	if result.Score < 0 {
		result.Score = 0
	}
	if result.Score > 100 {
		result.Score = 100
	}

	// Nil-safe: if Claude omitted rubric_scores, use empty map (non-fatal).
	if result.Rubric == nil {
		result.Rubric = make(map[string]int)
	}

	logUsage("eval.submission", msg.Usage)
	result.Usage = msg.Usage
	result.TokensUsed = weightedTokens(
		int(msg.Usage.InputTokens),
		int(msg.Usage.OutputTokens),
		int(msg.Usage.CacheReadInputTokens),
		int(msg.Usage.CacheCreationInputTokens),
	)

	return &result, nil
}
