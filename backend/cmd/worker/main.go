package main

import (
	"context"
	"log/slog"
	"net/http"
	_ "net/http/pprof" // registers /debug/pprof/* on http.DefaultServeMux
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/agentcode/backend/internal/leaderboard"
	"github.com/agentcode/backend/internal/submissions"
	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/config"
	"github.com/agentcode/backend/pkg/db"
	"github.com/agentcode/backend/pkg/metrics"
	"github.com/agentcode/backend/pkg/quota"
	sentryapp "github.com/agentcode/backend/pkg/sentry"
)

func main() {
	cfg := config.Load()

	// Sentry — worker errors (eval failures, queue panics) ship to the same
	// project as API errors but with environment="worker" tag for filtering.
	flushSentry := sentryapp.Init(cfg.SentryDSN, cfg.Env+"-worker", "")
	defer flushSentry()

	logLevel := slog.LevelInfo
	var handler slog.Handler
	if cfg.Env == "production" {
		handler = slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel})
	} else {
		handler = slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel})
	}
	if cfg.SentryDSN != "" {
		handler = sentryapp.SlogHandler(handler)
	}
	slog.SetDefault(slog.New(handler))

	pool, err := db.NewPostgres(cfg)
	if err != nil {
		slog.Error("postgres failed", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	rdb, err := db.NewRedis(cfg)
	if err != nil {
		slog.Error("redis failed", "err", err)
		os.Exit(1)
	}
	defer rdb.Close()

	claudeClient := claude.NewClient(cfg)

	submissionsRepo := submissions.NewRepository(pool)
	submissionsQueue := submissions.NewQueue(rdb)

	// Reliable-queue recovery: if a previous process with this worker ID died
	// between BLMOVE and Ack/Retry, the jobs are still parked in the processing
	// list. Requeue them before consuming, or those submissions stay "pending"
	// forever. Non-fatal on error — the entries survive for the next attempt.
	drainCtx, drainCancel := context.WithTimeout(context.Background(), 15*time.Second)
	if recovered, err := submissionsQueue.DrainProcessing(drainCtx); err != nil {
		slog.Error("draining processing list failed", "err", err, "recovered_before_error", recovered)
	} else if recovered > 0 {
		slog.Warn("requeued jobs orphaned by previous worker crash",
			"count", recovered,
			"worker_id", submissions.WorkerIDFromEnv(),
		)
	}
	drainCancel()
	// Worker doesn't need quota enforcement (eval is post-creation), but
	// pass a real instance so the same code path works as in the API.
	submissionsSvc := submissions.NewService(submissionsRepo, submissionsQueue, rdb, claudeClient, quota.NewLimiter(rdb))

	leaderboardSvc := leaderboard.NewService(pool, rdb)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// Internal diagnostic server — pprof on localhost:6061 (worker uses 6061,
	// api uses 6060 to avoid conflict when both run on the same host in dev).
	// Reachable in production via `fly ssh console` or Fly.io private network.
	go func() {
		diagSrv := &http.Server{
			Addr:              "localhost:6061",
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       30 * time.Second,
			WriteTimeout:      30 * time.Second,
		}
		slog.Info("pprof diagnostic server starting", "addr", "localhost:6061")
		if err := diagSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Warn("pprof server stopped", "err", err)
		}
	}()

	// Cron: refresh streak_calendar_mat every hour.
	// defer cancel() immediately after WithTimeout — runs even on panic.
	go func() {
		ticker := time.NewTicker(60 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				calCtx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
				defer cancel() // safe inside loop: cancel releases resources on panic too
				_, calErr := pool.Exec(calCtx, "REFRESH MATERIALIZED VIEW CONCURRENTLY streak_calendar_mat")
				cancel() // explicit call so resources free before next tick, not at goroutine exit
				if calErr != nil {
					slog.Error("streak calendar refresh failed", "err", calErr)
				} else {
					slog.Info("streak calendar refreshed")
				}
			}
		}
	}()

	// Cron: recalculate ranks + sync leaderboard scores to Redis ZSET every 10 minutes.
	go func() {
		// Kick once immediately on startup — recovers from past missed runs
		// (ranks stuck at 0) without waiting up to 10 min for the first tick.
		bootCtx, bootCancel := context.WithTimeout(context.Background(), 60*time.Second)
		if err := leaderboardSvc.RecalculateRanks(bootCtx); err != nil {
			slog.Error("startup rank recalculation failed", "err", err)
		}
		if err := leaderboardSvc.SyncToRedis(bootCtx); err != nil {
			slog.Error("startup leaderboard sync failed", "err", err)
		} else {
			slog.Info("leaderboard initialized on startup")
		}
		bootCancel()

		// 10-minute cadence. At MVP scale with few users, 60s was burning
		// ~7,200 Redis commands/day (ZADD + HSET + EXPIRE per user per tick)
		// against the Upstash 500k/day free limit for zero gain.
		// Switch to event-driven (after each submission) when traffic justifies it.
		ticker := time.NewTicker(10 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				rankCtx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
				// Order matters: ranks are updated in Postgres FIRST so that the
				// users.global_rank column is fresh when SyncToRedis writes ZSETs
				// and the leaderboard query reads ranks. Reverse order = stale ranks.
				if err := leaderboardSvc.RecalculateRanks(rankCtx); err != nil {
					slog.Error("leaderboard rank recalculation failed", "err", err)
				}
				if err := leaderboardSvc.SyncToRedis(rankCtx); err != nil {
					slog.Error("leaderboard sync failed", "err", err)
				} else {
					slog.Info("leaderboard ranks recalculated + synced to Redis")
				}
				cancel()
			}
		}
	}()

	// Cron: ensure today's daily challenge exists. Runs every hour — cheap
	// (one SELECT + INSERT ON CONFLICT) and self-heals if the previous
	// midnight tick was missed (worker restart, deploy, etc). The first run
	// on startup also seeds a challenge if none exists for today.
	go func() {
		seedCtx, seedCancel := context.WithTimeout(context.Background(), 30*time.Second)
		if err := leaderboardSvc.EnsureTodaysDailyChallenge(seedCtx); err != nil {
			slog.Error("startup daily challenge seed failed", "err", err)
		} else {
			slog.Info("daily challenge ensured on startup")
		}
		seedCancel()

		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				c, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				if err := leaderboardSvc.EnsureTodaysDailyChallenge(c); err != nil {
					slog.Error("daily challenge ensure failed", "err", err)
				}
				cancel()
			}
		}
	}()

	// Queue depth gauge — emitted every 10s. Fuels the "queue backing up"
	// alert. Cheap (one Redis LLEN per queue per tick) so we don't bother
	// debouncing or coalescing.
	go func() {
		t := time.NewTicker(10 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				gctx, gcancel := context.WithTimeout(context.Background(), 2*time.Second)
				if depth, err := submissionsQueue.MainDepth(gctx); err == nil {
					metrics.QueueDepth.WithLabelValues("main").Set(float64(depth))
				}
				if depth, err := submissionsQueue.DeadLetterDepth(gctx); err == nil {
					metrics.QueueDepth.WithLabelValues("dead_letter").Set(float64(depth))
				}
				if depth, err := submissionsQueue.ProcessingDepth(gctx); err == nil {
					metrics.QueueDepth.WithLabelValues("processing").Set(float64(depth))
				}
				gcancel()
			}
		}
	}()

	concurrency := cfg.WorkerConcurrency
	if concurrency <= 0 {
		concurrency = 10
	}

	// WaitGroup tracks in-flight eval goroutines. Using WaitGroup instead of
	// the previous semaphore-fill drain pattern because:
	//   1. wg.Wait() cannot deadlock — it only returns when all Done() calls happen.
	//   2. The semaphore-fill approach had a window where a goroutine waiting to
	//      acquire sem during shutdown could exit without releasing, blocking drain.
	// (go.dev/blog/pipelines: "use sync.WaitGroup to coordinate")
	var wg sync.WaitGroup

	// Semaphore still limits concurrency during normal operation.
	sem := make(chan struct{}, concurrency)

	slog.Info("worker started", "concurrency", concurrency, "worker_id", submissions.WorkerIDFromEnv())

	for {
		select {
		case <-ctx.Done():
			slog.Info("worker shutting down — waiting for in-flight jobs")
			wg.Wait()
			slog.Info("worker stopped")
			return
		default:
		}

		// Dequeue uses context.Background() intentionally — BLMOVE must not be
		// cancelled by the shutdown context or we'd miss jobs dequeued just before
		// the signal. Shutdown is handled via the select above.
		//
		// Block timeout = 30s. BLMOVE returns instantly on push, so latency is
		// unaffected; idle wakeups drop 6× vs. the old 5s value (Upstash bills
		// every blocking-command wake as 1 command, ~17K/day → ~2.9K/day).
		job, err := submissionsQueue.Dequeue(context.Background(), 30)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			// redis.Nil (30s timeout) or transient error — loop back
			continue
		}

		// Acquire concurrency slot — blocks if all slots are busy.
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			slog.Info("worker shutting down during acquire")
			wg.Wait()
			return
		}

		wg.Add(1)
		slog.Info("processing eval job",
			"submission_id", job.SubmissionID,
			"problem_id", job.ProblemID,
		)

		go func(j *submissions.EvalJob) {
			defer wg.Done()
			defer func() { <-sem }()

			var processErr error
			for attempt := 1; attempt <= 3; attempt++ {
				evalCtx, evalCancel := context.WithTimeout(ctx, 150*time.Second)
				processErr = submissionsSvc.ProcessEvalJob(evalCtx, submissions.EvalJob{
					SubmissionID:   j.SubmissionID,
					UserID:         j.UserID,
					ProblemID:      j.ProblemID,
					Content:        j.Content,
					SubmissionType: j.SubmissionType,
				})
				evalCancel()

				if processErr == nil {
					// Result is committed — release the processing-list entry.
					// If this LREM fails the job is re-run after the next
					// restart: duplicate eval, never a lost one.
					ackCtx, ackCancel := context.WithTimeout(context.Background(), 5*time.Second)
					if ackErr := submissionsQueue.Ack(ackCtx, j); ackErr != nil {
						slog.Error("failed to ack processed job", "submission_id", j.SubmissionID, "err", ackErr)
					}
					ackCancel()
					return
				}

				slog.Warn("eval attempt failed",
					"submission_id", j.SubmissionID,
					"attempt", attempt,
					"err", processErr,
				)

				if attempt < 3 {
					backoff := time.Duration(attempt*5) * time.Second
					select {
					case <-ctx.Done():
						// Deliberately no Ack: the job stays parked in the
						// processing list and DrainProcessing redelivers it
						// on the next boot.
						return
					case <-time.After(backoff):
					}
				}
			}

			if processErr != nil {
				slog.Error("eval failed after in-process retries — sending to DLQ",
					"submission_id", j.SubmissionID,
					"err", processErr,
				)
				// Ship to dead-letter queue so operators can inspect / replay,
				// rather than dropping the job silently. Retry also clears the
				// processing-list entry in the same transaction. The DLQ uses
				// the same hash-tagged Redis slot as the main queue.
				dlqCtx, dlqCancel := context.WithTimeout(context.Background(), 5*time.Second)
				if _, err := submissionsQueue.Retry(dlqCtx, *j, processErr); err != nil {
					slog.Error("failed to write job to DLQ", "submission_id", j.SubmissionID, "err", err)
				}
				dlqCancel()
				// Mark the submission as errored in the DB so the user's SSE
				// stream finalises instead of timing out — avoid users waiting
				// 5 minutes for a verdict that will never come.
				markCtx, markCancel := context.WithTimeout(context.Background(), 5*time.Second)
				if mErr := submissionsRepo.UpdateError(markCtx, j.SubmissionID, processErr.Error()); mErr != nil {
					slog.Error("failed to mark submission errored", "submission_id", j.SubmissionID, "err", mErr)
				}
				markCancel()
			}
		}(job)
	}
}
