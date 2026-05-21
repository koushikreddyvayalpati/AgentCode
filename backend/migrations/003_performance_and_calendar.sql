-- AgentCode Platform — Performance indexes + streak calendar
-- Migration: 003_performance_and_calendar
-- Run after 002_ux_improvements.sql

-- ============================================================
-- MISSING COMPOSITE INDEX: user_problem_stats
-- Authenticated problem list does a LEFT JOIN on (user_id, problem_id).
-- The existing UNIQUE constraint creates an index, but it is on
-- (user_id, problem_id) which IS the right order. Confirm it exists.
-- We also need (problem_id, user_id) for the JOIN from the problems side.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_ups_problem_user
  ON user_problem_stats(problem_id, user_id);

-- ============================================================
-- DAILY CHALLENGE LEADERBOARD: date + rank index
-- daily_leaderboard VIEW joins daily_challenge_entries → daily_challenges.
-- Filtering WHERE challenge_date = CURRENT_DATE needs this index on the
-- entries side so Postgres can prune using the join key.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_dce_date_rank
  ON daily_challenge_entries(challenge_id, rank ASC);

-- Already have idx_dce_challenge_id(challenge_id, score DESC).
-- Add: quickly look up a user's entry for today's challenge.
CREATE INDEX IF NOT EXISTS idx_dce_user_challenge
  ON daily_challenge_entries(user_id, challenge_id);

-- ============================================================
-- SUBMISSIONS: tighten the daily-count index
-- The query in repository.go uses:
--   WHERE user_id = $1 AND submitted_at >= $2::timestamptz
-- The existing idx_submissions_user_date(user_id, submitted_at DESC)
-- covers this perfectly. Drop the DATE()-based index from 002 if it exists
-- (it was never applied to Supabase but document the intent here).
-- ============================================================
DROP INDEX IF EXISTS idx_submissions_user_day;

-- Partial index: only non-terminal submissions — used by stuck-job detection.
CREATE INDEX IF NOT EXISTS idx_submissions_inflight
  ON submissions(queued_at, status)
  WHERE status IN ('pending', 'evaluating');

-- ============================================================
-- LEADERBOARD: users rank + score pagination
-- The leaderboard VIEW is backed by users ORDER BY global_rank.
-- This covering index eliminates a sort step and enables index-only scans
-- for the rank-range query used by GetNearby's DB fallback.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_users_rank_cover
  ON users(global_rank ASC, total_score DESC, id, username, avatar_url, tier, problems_solved, streak_days);

-- ============================================================
-- STREAK CALENDAR
-- The existing `streaks` table (one row per user per active day) is the
-- source of truth. We don't add a new table — we add supporting structure.
--
-- Materialized view: pre-aggregates last 365 days per user so the
-- calendar endpoint is an index scan not a GROUP BY over millions of rows.
-- Refreshed by the worker cron after each leaderboard sync (cheap: only
-- changes for users who submitted today, ~0.01% of rows each run).
-- ============================================================
CREATE MATERIALIZED VIEW IF NOT EXISTS streak_calendar_mat AS
SELECT
  user_id,
  streak_date,
  problems_solved,
  score_earned,
  -- level 0-4 mirrors GitHub contribution graph intensity
  CASE
    WHEN problems_solved = 0 THEN 0
    WHEN problems_solved = 1 THEN 1
    WHEN problems_solved <= 3 THEN 2
    WHEN problems_solved <= 5 THEN 3
    ELSE 4
  END AS level
FROM streaks
WHERE streak_date >= CURRENT_DATE - INTERVAL '365 days';

-- Unique index on (user_id, streak_date) allows REFRESH CONCURRENTLY
-- without locking readers.
CREATE UNIQUE INDEX IF NOT EXISTS idx_scm_user_date
  ON streak_calendar_mat(user_id, streak_date);

-- Date-first index: list all users active on a given day (admin analytics)
CREATE INDEX IF NOT EXISTS idx_scm_date_user
  ON streak_calendar_mat(streak_date DESC, user_id);

-- ============================================================
-- USER PROFILE CACHE INVALIDATION HELPER
-- Function called by application layer after profile-mutating writes.
-- Not a trigger (avoids Redis coupling in DB layer).
-- Included here as documentation of the cache key contract.
--
-- Cache keys to DEL on user update:
--   user:profile:{user_id}          — leaderboard CachedProfile
--   user:fullprofile:{user_id}      — users service full Profile
--   user:fullprofile:u:{username}   — username-keyed variant
-- ============================================================
COMMENT ON MATERIALIZED VIEW streak_calendar_mat IS
  'Pre-aggregated 365-day activity window per user. '
  'Refresh after leaderboard sync: REFRESH MATERIALIZED VIEW CONCURRENTLY streak_calendar_mat.';

-- ============================================================
-- REFRESH streak_calendar_mat immediately so it is queryable after migration
-- ============================================================
REFRESH MATERIALIZED VIEW streak_calendar_mat;
