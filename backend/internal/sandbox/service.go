package sandbox

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/agentcode/backend/pkg/metrics"
)

const (
	freeRunLimit = 3
	proRunLimit  = 30
)

type Service struct {
	e2b     *E2BClient
	limiter *Limiter
	db      *pgxpool.Pool
}

func NewService(e2b *E2BClient, limiter *Limiter, db *pgxpool.Pool) *Service {
	return &Service{e2b: e2b, limiter: limiter, db: db}
}

type RunRequest struct {
	UserID    string
	UserTier  string
	ProblemID string
	Code      string
	Language  string
}

type RunResponse struct {
	Runtime        string `json:"runtime"`
	RuntimeVersion string `json:"runtime_version,omitempty"` // e.g. "Go 1.21"
	Output         string `json:"output,omitempty"`
	Error          string `json:"error,omitempty"`
	ExitCode       *int   `json:"exit_code,omitempty"`
	Duration       int    `json:"duration_ms,omitempty"`
}

func (s *Service) Run(ctx context.Context, req RunRequest) (*RunResponse, error) {
	if len(req.Code) > 10_000 {
		return nil, ErrCodeTooLarge
	}

	limit := freeRunLimit
	if req.UserTier == "pro" || req.UserTier == "team" {
		limit = proRunLimit
	}

	// Monthly cost cap (Pro only) — defends against runaway spend from automated
	// abuse. Checked BEFORE the daily counter so we don't waste a quota slot
	// on a request that's about to be 429'd anyway.
	if req.UserTier == "pro" || req.UserTier == "team" {
		if err := s.limiter.CheckMonthlyCostCap(ctx, req.UserID); err != nil {
			return nil, err
		}
	}

	if err := s.limiter.CheckAndIncrement(ctx, req.UserID, limit); err != nil {
		if errors.Is(err, ErrDailyRunLimitReached) {
			return nil, ErrDailyRunLimitReached
		}
		return nil, fmt.Errorf("check run limit: %w", err)
	}

	// Free tier: signal browser to use Pyodide (zero server cost)
	if req.UserTier == "free" {
		s.logRun(ctx, req, "pyodide", "", "", 0, 0)
		return &RunResponse{Runtime: "pyodide"}, nil
	}

	// Pro tier: E2B microVM
	start := time.Now()
	result, err := s.e2b.RunCode(ctx, req.Code, req.Language)
	if err != nil {
		if errors.Is(err, ErrCodeTooLarge) || errors.Is(err, ErrDangerousCode) {
			// User error (bad code) — counter charge is correct, do not decrement.
			return nil, err
		}
		// Server-side E2B failure — undo the counter increment so the user is not
		// penalized for infrastructure errors against their daily quota.
		s.limiter.Decrement(ctx, req.UserID)
		slog.Error("e2b run failed", "user_id", req.UserID, "err", err)
		metrics.SandboxRuns.WithLabelValues("e2b", "error").Inc()
		return nil, fmt.Errorf("sandbox execution failed: %w", err)
	}

	duration := int(time.Since(start).Milliseconds())
	s.logRun(ctx, req, "e2b", result.Output, result.Error, result.ExitCode, duration)
	if result.ExitCode == 0 {
		metrics.SandboxRuns.WithLabelValues("e2b", "ok").Inc()
	} else {
		metrics.SandboxRuns.WithLabelValues("e2b", "exit_nonzero").Inc()
	}

	// Record cost so the monthly cap stays accurate. Average run is ~1.1¢
	// (E2B billing: $0.08/hr → ~$0.011 / 8-min session). Round up to 2¢ to
	// stay conservative on the cap.
	s.limiter.RecordCost(ctx, req.UserID, 2)

	exitCode := result.ExitCode
	return &RunResponse{
		Runtime:        "e2b",
		RuntimeVersion: result.RuntimeVersion,
		Output:         result.Output,
		Error:          result.Error,
		ExitCode:       &exitCode,
		Duration:       duration,
	}, nil
}

func (s *Service) logRun(ctx context.Context, req RunRequest, runtime, output, errStr string, exitCode, durationMs int) {
	_, err := s.db.Exec(ctx, `
		INSERT INTO sandbox_runs (user_id, problem_id, code, language, runtime, output, error, exit_code, duration_ms)
		VALUES ($1, $2, $3, $4, $5::sandbox_runtime, $6, $7, $8, $9)
	`, req.UserID, nullStr(req.ProblemID), req.Code, req.Language, runtime,
		nullStr(output), nullStr(errStr), exitCode, durationMs)
	if err != nil {
		slog.Warn("failed to log sandbox run", "err", err)
	}
}

func nullStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
