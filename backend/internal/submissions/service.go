package submissions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/agentcode/backend/pkg/cache"
	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/quota"
	"github.com/redis/go-redis/v9"
)

// Submission count limits now live in pkg/quota (tier-aware: free 5/day,
// pro 30/day, etc). The constant below is intentionally removed.

// Evaluator is the narrow seam this package depends on for Claude eval.
// Defined here (consumer side) rather than in pkg/claude so the production
// implementation stays unaware that submissions even has tests. The real
// *claude.Client satisfies it; tests inject a fake that returns canned
// EvalResults without touching the network.
//
// Method set intentionally minimal — only what ProcessEvalJob calls, plus
// the cap check used in Submit. Anything wider would be over-fitting the
// boundary to today's call graph and would break when claude.Client grows.
type Evaluator interface {
	CheckUserCap(ctx context.Context, userID, tier string) error
	Evaluate(ctx context.Context, input claude.EvalInput) (*claude.EvalResult, error)
	RecordUserTokens(ctx context.Context, userID string, tokens int)
}

type Service struct {
	repo      *Repository
	queue     *Queue
	rdb       *redis.Client
	claudeSvc Evaluator      // *claude.Client in prod, fake in e2e tests
	quota     *quota.Limiter // per-tier submission count limits (daily + monthly)
}

func NewService(repo *Repository, queue *Queue, rdb *redis.Client, claudeSvc Evaluator, q *quota.Limiter) *Service {
	return &Service{
		repo:      repo,
		queue:     queue,
		rdb:       rdb,
		claudeSvc: claudeSvc,
		quota:     q,
	}
}

func (s *Service) Submit(ctx context.Context, userID, problemID, content, subType, userTier string) (*Submission, error) {
	if content == "" {
		return nil, ErrEmptyContent
	}
	if len(content) > 8000 {
		return nil, ErrContentTooLong
	}

	// Tier gate — Pro-only problems are blocked for free users BEFORE the
	// daily rate-limit check (so a denied request doesn't count against
	// their quota). One small SQL hit per submission; if this becomes hot
	// we can move it to the same in-process cache as the problem context.
	if userTier == "free" {
		tier, err := s.repo.GetProblemTier(ctx, problemID)
		if err != nil {
			return nil, err
		}
		if tier == "pro" || tier == "team" || tier == "enterprise" {
			return nil, ErrTierRequired
		}
	}

	// Tier-aware submission quota (replaces the old free-only daily limit).
	// Free: 5/day, 50/month. Pro: 30/day, 300/month. Both checked atomically
	// via Redis. Quota is recorded ONLY on successful submission creation
	// below, so a denied request doesn't burn the user's count.
	if s.quota != nil {
		if err := s.quota.CheckSubmission(ctx, userID, userTier); err != nil {
			switch {
			case errors.Is(err, quota.ErrSubmissionMonthlyCapReached):
				return nil, ErrMonthlySubmissionLimitReached
			case errors.Is(err, quota.ErrSubmissionDailyCapReached):
				return nil, ErrDailyLimitReached
			default:
				return nil, fmt.Errorf("submission quota check: %w", err)
			}
		}
	}

	if subType == "" {
		subType = "text"
	}

	// Claude spend cap — defends against runaway costs. Daily AND monthly
	// caps are checked together; whichever is over fires first. Tier-aware:
	// Pro gets ~7× Free's monthly budget. The TokenCap is shared with the
	// interview service (wired on the Claude client in main.go), so a single
	// user's spend across submissions + interviews is unified.
	if err := s.claudeSvc.CheckUserCap(ctx, userID, userTier); err != nil {
		switch {
		case errors.Is(err, claude.ErrMonthlyTokenCapExceeded):
			return nil, ErrMonthlyClaudeBudgetExceeded
		case errors.Is(err, claude.ErrDailyTokenCapExceeded):
			return nil, ErrDailyClaudeBudgetExceeded
		default:
			return nil, fmt.Errorf("claude budget check: %w", err)
		}
	}

	sub, err := s.repo.Create(ctx, userID, problemID, content, subType)
	if err != nil {
		return nil, fmt.Errorf("create submission: %w", err)
	}

	// Record AFTER successful create — failed creates (DB error, duplicate
	// constraint) don't burn the user's quota.
	if s.quota != nil {
		s.quota.RecordSubmission(ctx, userID)
	}

	job := EvalJob{
		SubmissionID:   sub.ID,
		UserID:         userID,
		ProblemID:      problemID,
		Content:        content,
		SubmissionType: subType,
	}

	if err := s.queue.Enqueue(ctx, job); err != nil {
		// Enqueue failure means the job will never be processed — the submission
		// would sit as "pending" forever. Return an error so the handler can
		// surface it and the client knows to retry.
		slog.Error("failed to enqueue eval job", "submission_id", sub.ID, "err", err)
		// Best-effort: mark submission as error so it doesn't orphan in "pending"
		_ = s.repo.UpdateError(ctx, sub.ID, "enqueue_failed")
		return nil, fmt.Errorf("enqueue submission: %w", err)
	}

	return sub, nil
}

func (s *Service) GetByID(ctx context.Context, id, userID string) (*Submission, error) {
	return s.repo.GetByID(ctx, id, userID)
}

// getProblemCached returns problem eval data from Redis, falling back to DB.
// Problems change rarely — cache for 1 hour to eliminate DB round-trips at eval time.
// At 1000 evals/hr all hitting the same 30 problems, this avoids ~990 unnecessary DB queries.
func (s *Service) getProblemCached(ctx context.Context, problemID string) (*ProblemForEval, error) {
	cacheKey := "cache:eval-problem:" + problemID

	if val, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var p ProblemForEval
		if err := json.Unmarshal(val, &p); err == nil {
			return &p, nil
		}
	}

	p, err := s.repo.GetProblemForEval(ctx, problemID)
	if err != nil {
		return nil, err
	}

	if b, err := json.Marshal(p); err == nil {
		s.rdb.Set(ctx, cacheKey, b, time.Hour)
	}
	return p, nil
}

// ProcessEvalJob is called by the worker binary.
func (s *Service) ProcessEvalJob(ctx context.Context, job EvalJob) error {
	start := time.Now()

	if err := s.repo.UpdateEvaluating(ctx, job.SubmissionID); err != nil {
		return fmt.Errorf("mark evaluating: %w", err)
	}

	prob, err := s.getProblemCached(ctx, job.ProblemID)
	if err != nil {
		if err := s.repo.UpdateError(ctx, job.SubmissionID, "problem_not_found"); err == nil {
			s.invalidateHistory(ctx, job.UserID)
		}
		return fmt.Errorf("get problem for eval: %w", err)
	}

	input := claude.EvalInput{
		ProblemTitle:       prob.Title,
		ProblemDescription: prob.Description,
		EvalRubric:         prob.EvalRubric,
		UserSubmission:     job.Content,
		SubmissionType:     job.SubmissionType,
	}

	result, err := s.claudeSvc.Evaluate(ctx, input)
	if err != nil {
		slog.Error("claude eval failed", "submission_id", job.SubmissionID, "err", err)
		errCode := "claude_error"
		if errors.Is(err, claude.ErrRateLimited) {
			errCode = "claude_rate_limited"
		} else if errors.Is(err, claude.ErrTimeout) {
			errCode = "claude_timeout"
		}
		if err := s.repo.UpdateError(ctx, job.SubmissionID, errCode); err == nil {
			s.invalidateHistory(ctx, job.UserID)
		}
		return fmt.Errorf("evaluate: %w", err)
	}

	// Bill the user's Claude budget — only on successful eval. Failed evals
	// don't draw down. result.TokensUsed already sums input+output+cache_*
	// in eval.go so the bill matches what we actually paid Anthropic.
	s.claudeSvc.RecordUserTokens(ctx, job.UserID, result.TokensUsed)

	status := "fail"
	if result.Score >= 70 {
		status = "pass"
	}

	latencyMs := int(time.Since(start).Milliseconds())

	rubricJSON, _ := json.Marshal(result.Rubric)

	if err := s.repo.UpdateResult(
		ctx,
		job.SubmissionID,
		result.Score,
		result.Feedback,
		status,
		rubricJSON,
		result.Strengths,
		result.Gaps,
		result.Comparison,
		result.TokensUsed,
		latencyMs,
	); err != nil {
		return fmt.Errorf("update result: %w", err)
	}

	s.invalidateHistory(ctx, job.UserID)

	// Invalidate cached leaderboard pages so the next /api/v1/leaderboard
	// read returns the user's fresh total_score immediately. global_rank
	// still lags up to one rank-cron tick, but the score itself is visible
	// right away — which is what the user expects after submitting.
	// O(1) version bump; orphaned pages age out via their own TTL. The
	// previous KEYS scan blocked Redis for the whole keyspace sweep — at
	// production keyspace sizes that stalls every other command in flight.
	if err := cache.BumpLeaderboardVersion(ctx, s.rdb); err != nil {
		slog.Warn("leaderboard cache invalidation failed", "err", err)
	}

	// Invalidate this user's per-problem stats cache so the freshly-solved
	// problem shows the green check on the very next /problems load.
	// Direct DEL on the per-user key — O(1), no SCAN needed.
	if err := s.rdb.Del(ctx, "cache:user_stats:"+job.UserID).Err(); err != nil {
		slog.Warn("user stats cache invalidation failed", "user_id", job.UserID, "err", err)
	}

	// Publish result for SSE subscribers
	if err := s.rdb.Publish(ctx, "submission:"+job.SubmissionID, "done").Err(); err != nil {
		slog.Warn("failed to publish submission result", "id", job.SubmissionID, "err", err)
	}

	slog.Info("evaluation complete",
		"submission_id", job.SubmissionID,
		"score", result.Score,
		"status", status,
		"tokens", result.TokensUsed,
		"latency_ms", latencyMs,
	)

	return nil
}

func (s *Service) invalidateHistory(ctx context.Context, userID string) {
	if err := cache.BumpUserSubmissionsVersion(ctx, s.rdb, userID); err != nil {
		slog.Warn("submission history cache invalidation failed", "user_id", userID, "err", err)
	}
}
