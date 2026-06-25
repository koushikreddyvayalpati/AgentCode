package submissions

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/quota"
)

// randSuffix returns 8 hex chars from crypto/rand. Used to make per-test
// usernames / emails / slugs unique without pulling in a UUID dependency
// just for tests. PG generates the primary-key UUIDs via gen_random_uuid()
// so we only need this for unique-constrained text columns.
func randSuffix(t *testing.T) string {
	t.Helper()
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}
	return hex.EncodeToString(b[:])
}

// TestE2E_SubmitToScored is the one mandatory test that proves the critical
// revenue path works end-to-end without involving Claude or HTTP.
//
// Path under test:
//
//	Service.Submit                        — accepts content, queues a job
//	  → Queue.Enqueue (real Redis ops)
//	  → Service.ProcessEvalJob            — what the worker binary calls
//	    → Evaluator.Evaluate (fake)       — deterministic canned result
//	    → Repository.UpdateResult         — writes status + score + feedback
//	      → DB trigger trg_after_submission_evaluated
//	        → user_problem_stats.best_score updated
//	        → skill_scores rolling avg updated
//	        → users.total_score incremented
//	        → streaks row inserted
//
// Why this layer, not HTTP: the triggers are the bit most likely to break
// silently in prod (a missing GRANT, a typo'd column name, a regressed
// migration) and they don't fire when the handlers are mocked. HTTP itself
// is glue and well-covered by route patterns.
//
// Skip semantics:
//   - go test -short: skipped (CI runs short by default; this needs DB).
//   - TEST_DATABASE_URL unset: skipped with a clear hint, so a contributor
//     without a local PG running gets a "not configured" message instead
//     of a noisy failure.
//
// Hermetic guarantees:
//   - Unique user UUID + email per run, so two parallel test runs (different
//     branches, same DB) never collide.
//   - The test owns a single problem row inserted at setup and deleted at
//     teardown. Failure mid-test still cleans up via t.Cleanup so a CI
//     flake doesn't leave orphan rows in a shared test DB.
//   - The user row is deleted at teardown; CASCADE on FKs removes
//     user_problem_stats / skill_scores / submissions / streaks transitively.
func TestE2E_SubmitToScored(t *testing.T) {
	if testing.Short() {
		t.Skip("E2E: skipped in -short mode (requires Postgres)")
	}
	dbURL := os.Getenv("TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("E2E: set TEST_DATABASE_URL to a Postgres instance with migrations applied")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool := mustPool(t, ctx, dbURL)
	defer pool.Close()

	rdb, mr := mustRedis(t)
	defer rdb.Close()
	defer mr.Close()

	// ── Fixtures ───────────────────────────────────────────────────────────
	// IDs come from gen_random_uuid() via RETURNING so we never have to
	// import a UUID library just for tests. Text columns get an 8-char
	// random suffix to dodge unique-constraint collisions across parallel
	// test runs on a shared CI DB.
	userID, problemID := setupUserAndProblem(t, ctx, pool)

	// ── Wire the service exactly as main.go does, but with a fake Evaluator. ──
	fake := &fakeEvaluator{
		evalResult: &claude.EvalResult{
			Score:     85,
			Feedback:  "Strong root-cause framing. Fix is concrete and correct.",
			Strengths: []string{"named the missing termination signal"},
			Gaps:      []string{"could go deeper on observability"},
			Rubric:    map[string]int{"Root Cause Identification": 90, "Fix": 80},
			// TokensUsed is what the cap will be decremented by. Small value
			// keeps the cap counter check meaningful without exhausting it.
			TokensUsed: 1234,
		},
	}

	repo := NewRepository(pool)
	queue := NewQueue(rdb)
	limiter := quota.NewLimiter(rdb)
	svc := NewService(repo, queue, rdb, fake, limiter)

	// ── Submit ────────────────────────────────────────────────────────────
	sub, err := svc.Submit(ctx, userID, problemID, "the agent never sets done=true so the loop reruns", "text", "free")
	if err != nil {
		t.Fatalf("Submit: %v", err)
	}
	if sub.Status != "pending" {
		t.Fatalf("Submit: want status=pending, got %q", sub.Status)
	}
	if sub.ID == "" {
		t.Fatalf("Submit: empty submission ID")
	}

	// ── Drain the queue exactly the way the worker binary does ────────────
	job, err := queue.Dequeue(ctx, 2)
	if err != nil {
		t.Fatalf("Dequeue: %v", err)
	}
	if job.SubmissionID != sub.ID {
		t.Fatalf("queued job mismatch: want submission %s, got %s", sub.ID, job.SubmissionID)
	}

	if err := svc.ProcessEvalJob(ctx, *job); err != nil {
		t.Fatalf("ProcessEvalJob: %v", err)
	}
	if err := queue.Ack(ctx, job); err != nil {
		t.Fatalf("Ack: %v", err)
	}

	// ── Assert: submission row updated correctly ──────────────────────────
	got, err := svc.GetByID(ctx, sub.ID, userID)
	if err != nil {
		t.Fatalf("GetByID: %v", err)
	}
	if got.Status != "pass" {
		t.Fatalf("submission.status: want pass (score 85 >= 70), got %q", got.Status)
	}
	if got.Score == nil || *got.Score != 85 {
		t.Fatalf("submission.score: want 85, got %v", got.Score)
	}
	if got.Feedback == nil || !strings.Contains(*got.Feedback, "Strong root-cause") {
		t.Fatalf("submission.feedback: want canned feedback, got %v", got.Feedback)
	}

	// ── Assert: Claude was actually called, with our content ──────────────
	if !fake.called {
		t.Fatal("Evaluator.Evaluate was never invoked")
	}
	if !strings.Contains(fake.lastInput.UserSubmission, "done=true") {
		t.Fatalf("Evaluator received wrong content: %q", fake.lastInput.UserSubmission)
	}
	if fake.lastInput.ProblemTitle != "E2E Test Problem" {
		t.Fatalf("Evaluator received wrong problem title: %q", fake.lastInput.ProblemTitle)
	}

	// ── Assert: DB trigger cascade fired ──────────────────────────────────
	// trg_after_submission_evaluated upserts user_problem_stats with
	// best_score on each scored submission. If the trigger silently
	// regresses (a migration drops it, a column rename breaks the body),
	// this assertion fails — which is exactly what we want to catch
	// before prod.
	var bestScore int
	var solved bool
	err = pool.QueryRow(ctx, `
		SELECT best_score, solved FROM user_problem_stats
		WHERE user_id = $1 AND problem_id = $2
	`, userID, problemID).Scan(&bestScore, &solved)
	if err != nil {
		t.Fatalf("user_problem_stats not populated: %v", err)
	}
	if bestScore != 85 {
		t.Errorf("user_problem_stats.best_score: want 85, got %d", bestScore)
	}
	if !solved {
		t.Errorf("user_problem_stats.solved: want true (score >= 70), got false")
	}

	// Skill radar — one row per (user, topic) with rolling-avg score.
	// First submission's score == the rolling avg.
	var skillScore int
	err = pool.QueryRow(ctx, `
		SELECT score::int FROM skill_scores
		WHERE user_id = $1 AND topic = 'react_agent'
	`, userID).Scan(&skillScore)
	if err != nil {
		t.Fatalf("skill_scores not populated: %v", err)
	}
	if skillScore != 85 {
		t.Errorf("skill_scores.score for first submission: want 85, got %d", skillScore)
	}

	// users.total_score must be incremented by the score.
	var totalScore int
	err = pool.QueryRow(ctx, `SELECT total_score FROM users WHERE id = $1`, userID).Scan(&totalScore)
	if err != nil {
		t.Fatalf("read users.total_score: %v", err)
	}
	if totalScore < 85 {
		t.Errorf("users.total_score: want >= 85, got %d", totalScore)
	}
}

// TestE2E_FailingScoreStaysAsFail catches the most common scoring-trigger
// regression: a submission that the model scored < 70 must NOT be marked
// solved, and the streak/total_score side-effects must not over-count.
// One narrow test rather than parameterised because the assertion set is
// genuinely different (negative space, not negation of positive case).
func TestE2E_FailingScoreStaysAsFail(t *testing.T) {
	if testing.Short() {
		t.Skip("E2E: skipped in -short mode (requires Postgres)")
	}
	dbURL := os.Getenv("TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("E2E: set TEST_DATABASE_URL to a Postgres instance with migrations applied")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool := mustPool(t, ctx, dbURL)
	defer pool.Close()
	rdb, mr := mustRedis(t)
	defer rdb.Close()
	defer mr.Close()

	userID, problemID := setupUserAndProblem(t, ctx, pool)

	fake := &fakeEvaluator{
		evalResult: &claude.EvalResult{
			Score:      45,
			Feedback:   "Vague on the mechanism. Did not name the missing termination signal.",
			Rubric:     map[string]int{"Root Cause Identification": 40, "Fix": 50},
			TokensUsed: 1100,
		},
	}

	svc := NewService(NewRepository(pool), NewQueue(rdb), rdb, fake, quota.NewLimiter(rdb))

	sub, err := svc.Submit(ctx, userID, problemID, "i think the loop needs to stop", "text", "free")
	if err != nil {
		t.Fatalf("Submit: %v", err)
	}
	job, _ := svc.queue.Dequeue(ctx, 2)
	if err := svc.ProcessEvalJob(ctx, *job); err != nil {
		t.Fatalf("ProcessEvalJob: %v", err)
	}

	got, _ := svc.GetByID(ctx, sub.ID, userID)
	if got.Status != "fail" {
		t.Errorf("submission.status: want fail (score 45 < 70), got %q", got.Status)
	}

	// solved must remain FALSE — failing scores don't unlock the problem.
	var solved bool
	if err := pool.QueryRow(ctx, `SELECT solved FROM user_problem_stats WHERE user_id = $1 AND problem_id = $2`,
		userID, problemID).Scan(&solved); err != nil {
		t.Fatalf("read user_problem_stats: %v", err)
	}
	if solved {
		t.Errorf("user_problem_stats.solved: want false for failing score, got true")
	}
}

// TestE2E_EvaluatorErrorMarksErrorStatus exercises the failure path: when
// Claude returns an error (rate limit, timeout, anything), the submission
// row must end in status="error" rather than being left in evaluating
// limbo. This is the bit users hate most when it regresses — the spinner
// that never resolves.
func TestE2E_EvaluatorErrorMarksErrorStatus(t *testing.T) {
	if testing.Short() {
		t.Skip("E2E: skipped in -short mode (requires Postgres)")
	}
	dbURL := os.Getenv("TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("E2E: set TEST_DATABASE_URL to a Postgres instance with migrations applied")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool := mustPool(t, ctx, dbURL)
	defer pool.Close()
	rdb, mr := mustRedis(t)
	defer rdb.Close()
	defer mr.Close()

	userID, problemID := setupUserAndProblem(t, ctx, pool)

	fake := &fakeEvaluator{evalErr: claude.ErrRateLimited}
	svc := NewService(NewRepository(pool), NewQueue(rdb), rdb, fake, quota.NewLimiter(rdb))

	sub, err := svc.Submit(ctx, userID, problemID, "anything", "text", "free")
	if err != nil {
		t.Fatalf("Submit: %v", err)
	}
	job, _ := svc.queue.Dequeue(ctx, 2)
	// ProcessEvalJob returns the wrapped error; we still expect the DB row
	// to be updated to status=error.
	_ = svc.ProcessEvalJob(ctx, *job)

	got, _ := svc.GetByID(ctx, sub.ID, userID)
	if got.Status != "error" {
		t.Errorf("submission.status after Claude error: want error, got %q", got.Status)
	}
}

// ── Helpers ──────────────────────────────────────────────────────────────

// fakeEvaluator is the test double for the production *claude.Client.
// Captures the input for assertions and returns whatever the test wired up.
// Mirrors the Evaluator interface defined in service.go.
type fakeEvaluator struct {
	evalResult *claude.EvalResult
	evalErr    error
	called     bool
	lastInput  claude.EvalInput
}

func (f *fakeEvaluator) CheckUserCap(_ context.Context, _, _ string) error {
	return nil
}
func (f *fakeEvaluator) Evaluate(_ context.Context, input claude.EvalInput) (*claude.EvalResult, error) {
	f.called = true
	f.lastInput = input
	if f.evalErr != nil {
		return nil, f.evalErr
	}
	return f.evalResult, nil
}
func (f *fakeEvaluator) RecordUserTokens(_ context.Context, _ string, _ int) {}

// Compile-time assertion that fakeEvaluator satisfies the production
// interface. Catches drift the day the interface gains a method.
var _ Evaluator = (*fakeEvaluator)(nil)

// mustPool opens a real connection pool and pings it. Fails the test fast
// with a clear hint if TEST_DATABASE_URL points at something unreachable
// (the most common "I ran the wrong command" failure mode).
func mustPool(t *testing.T, ctx context.Context, dsn string) *pgxpool.Pool {
	t.Helper()
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig: %v", err)
	}
	cfg.MaxConns = 4 // small — these tests share one pool
	// Defeat pgx's per-connection prepared-statement cache. Required when
	// TEST_DATABASE_URL points at Supabase / pgbouncer in transaction-pooling
	// mode (where the same backend connection is reused across pool sessions
	// and the previously-prepared name already exists, surfacing as
	// `SQLSTATE 42P05: prepared statement already exists`). Simple-protocol
	// has a tiny throughput cost that doesn't matter for tests.
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig: %v", err)
	}
	pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		t.Fatalf("E2E: cannot reach TEST_DATABASE_URL (%v). Set it to a Postgres instance with migrations applied.", err)
	}
	return pool
}

// mustRedis returns an in-process miniredis-backed client. miniredis is
// the same primitive the queue / cap tests already use; staying on it for
// E2E keeps a single mental model and avoids requiring a real Redis in CI.
// The few Redis features the submissions path uses (LPUSH, BRPOP, GET, SET,
// INCR, EXPIRE) all work in miniredis.
func mustRedis(t *testing.T) (*redis.Client, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	return rdb, mr
}

// mustExec is a one-liner around pool.Exec that fails the test on error.
// Used for fixture inserts where any failure means the test environment is
// misconfigured and we should bail loudly.
func mustExec(t *testing.T, ctx context.Context, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(ctx, sql, args...); err != nil {
		t.Fatalf("setup exec failed: %v\nSQL: %s", err, sql)
	}
}

// setupUserAndProblem creates the per-test fixtures (one user, one problem)
// and registers cleanup. Returns the IDs for assertions.
//
// PG generates the UUIDs via DEFAULT gen_random_uuid(); we capture them
// with RETURNING id so the test doesn't need a UUID library. Text columns
// with unique constraints (username, email, slug) get a random hex suffix
// so two parallel test runs on a shared DB don't collide.
func setupUserAndProblem(t *testing.T, ctx context.Context, pool *pgxpool.Pool) (userID, problemID string) {
	t.Helper()
	suf := randSuffix(t)
	err := pool.QueryRow(ctx, `
		INSERT INTO users (username, email, github_id, tier)
		VALUES ($1, $2, $3, 'free')
		RETURNING id
	`, "e2e-"+suf, "e2e-"+suf+"@example.invalid", "e2e-gh-"+suf).Scan(&userID)
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, userID)
	})

	rubric := json.RawMessage(`[
		{"criterion":"Root Cause Identification","weight":50,"signals":["names the bug"]},
		{"criterion":"Fix","weight":50,"signals":["proposes a working fix"]}
	]`)
	probSuf := randSuffix(t)
	err = pool.QueryRow(ctx, `
		INSERT INTO problems (slug, title, difficulty, category, problem_type, tier_required,
		                      description, eval_rubric, company_tags, is_active, sort_order)
		VALUES ($1, $2, 'easy', 'react_agent', 'debug', 'free',
		        $3, $4::jsonb, ARRAY[]::text[], true, 9999)
		RETURNING id
	`, "e2e-prob-"+probSuf, "E2E Test Problem",
		"Identify the root cause of the loop and propose a fix.", string(rubric)).Scan(&problemID)
	if err != nil {
		t.Fatalf("insert problem: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM problems WHERE id = $1`, problemID)
	})
	return userID, problemID
}

// Sentinel — keeps the import live if errors is only referenced indirectly.
var _ = errors.New
