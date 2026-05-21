-- AgentCode Platform — UX Improvements Schema
-- Migration: 002_ux_improvements
-- Run after 001_agentcode_schema.sql

-- ============================================================
-- SUBMISSIONS: eval lifecycle timestamps + error_code
-- Enables transparent eval phase UI (queued → evaluating → done)
-- and gives the worker/observability tooling exact latency breakdowns.
-- ============================================================

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS queued_at        TIMESTAMPTZ,   -- set by API on LPUSH
  ADD COLUMN IF NOT EXISTS eval_started_at  TIMESTAMPTZ,   -- set by worker before Claude call
  ADD COLUMN IF NOT EXISTS eval_completed_at TIMESTAMPTZ,  -- set by worker after UPDATE result
  ADD COLUMN IF NOT EXISTS error_code       TEXT;
  -- error_code values: 'claude_rate_limited' | 'claude_timeout' | 'claude_error'
  --                    | 'enqueue_failed' | 'problem_not_found' | 'unknown'
  -- Null means no error. Populated only when status = 'error'.

-- Backfill: treat submitted_at as queued_at for existing rows
UPDATE submissions SET queued_at = submitted_at WHERE queued_at IS NULL;

-- Index for observability queries: "show me stuck jobs (queued but no eval_started_at > 2min)"
CREATE INDEX IF NOT EXISTS idx_submissions_eval_lifecycle
  ON submissions(queued_at, eval_started_at, eval_completed_at)
  WHERE status IN ('pending', 'evaluating');

-- Index for error triage: "which error codes are most common this week?"
CREATE INDEX IF NOT EXISTS idx_submissions_error_code
  ON submissions(error_code, submitted_at DESC)
  WHERE error_code IS NOT NULL;

-- ============================================================
-- USER SETTINGS
-- Cross-device preferences. One row per user, upserted on change.
-- Keeps user_settings out of the users table (avoids wide-row churn).
-- shape: {
--   theme:        "dark" | "light" | null,   -- null = use OS default
--   font_size:    "sm" | "md" | "lg",
--   compact_mode: true | false,
--   email_digest: "daily" | "weekly" | "never"
-- }
-- ============================================================

CREATE TABLE IF NOT EXISTS user_settings (
  user_id    UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings   JSONB       NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- GIN index so we can query by specific setting value efficiently
-- e.g. find all users with email_digest='daily' for the mailer
CREATE INDEX IF NOT EXISTS idx_user_settings_gin ON user_settings USING GIN(settings);

CREATE TRIGGER trg_user_settings_updated_at
  BEFORE UPDATE ON user_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- USERS: activation milestones (JSONB — avoids a separate table
-- for the solo-dev MVP tradeoff cited in CLAUDE.md)
-- shape: {
--   first_submit:       "2025-01-01T00:00:00Z",
--   first_pass:         "2025-01-01T00:05:00Z",
--   first_pro_feature:  "2025-01-02T10:00:00Z",  -- sandbox / interview mode
--   first_streak_7:     "...",
--   first_leaderboard:  "...",
--   onboarded_at:       "..."                      -- completed first-run flow
-- }
-- Use COALESCE(milestones->>'key', '') IS NULL to test for missing milestones.
-- ============================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS milestones JSONB NOT NULL DEFAULT '{}';

-- Partial index: quickly find users who have not completed onboarding
CREATE INDEX IF NOT EXISTS idx_users_not_onboarded
  ON users((milestones->>'onboarded_at'))
  WHERE milestones->>'onboarded_at' IS NULL;

-- ============================================================
-- SUBMISSION ANALYTICS VIEW
-- Surfaces eval lifecycle latency + error rates for the
-- observability / admin console listed in the post-MVP roadmap.
-- ============================================================

CREATE OR REPLACE VIEW submission_eval_analytics AS
SELECT
  DATE_TRUNC('hour', queued_at)                         AS hour,
  COUNT(*)                                              AS total,
  COUNT(*) FILTER (WHERE status = 'pass')               AS passed,
  COUNT(*) FILTER (WHERE status = 'fail')               AS failed,
  COUNT(*) FILTER (WHERE status = 'error')              AS errored,
  COUNT(*) FILTER (WHERE status IN ('pending','evaluating')
                   AND queued_at < NOW() - INTERVAL '10 minutes') AS stuck,
  AVG(EXTRACT(EPOCH FROM (eval_started_at  - queued_at))  * 1000)
    FILTER (WHERE eval_started_at IS NOT NULL)          AS avg_queue_wait_ms,
  AVG(EXTRACT(EPOCH FROM (eval_completed_at - eval_started_at)) * 1000)
    FILTER (WHERE eval_completed_at IS NOT NULL)        AS avg_eval_duration_ms,
  AVG(EXTRACT(EPOCH FROM (eval_completed_at - queued_at))  * 1000)
    FILTER (WHERE eval_completed_at IS NOT NULL)        AS avg_total_latency_ms
FROM submissions
WHERE queued_at IS NOT NULL
GROUP BY 1
ORDER BY 1 DESC;
