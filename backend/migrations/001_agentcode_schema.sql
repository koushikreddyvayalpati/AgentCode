-- AgentCode Platform — Full Database Schema
-- Migration: 001_agentcode_schema
-- Run: golang-migrate or psql -f this file

-- ============================================================
-- EXTENSIONS
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm"; -- fuzzy search on problem titles

-- ============================================================
-- ENUMS
-- ============================================================
CREATE TYPE user_tier        AS ENUM ('free', 'pro', 'team');
CREATE TYPE difficulty_level AS ENUM ('easy', 'medium', 'hard');
CREATE TYPE problem_category AS ENUM (
  'react_agent', 'tool_use', 'prompt_engineering',
  'memory_systems', 'multi_agent', 'evaluation',
  'safety_guardrails', 'production_scaling', 'rag', 'workflow_design'
);
CREATE TYPE problem_type     AS ENUM ('build', 'debug', 'optimize', 'design');
CREATE TYPE submission_type  AS ENUM ('text', 'code', 'pseudocode');
CREATE TYPE submission_status AS ENUM ('pending', 'evaluating', 'pass', 'fail', 'error');
CREATE TYPE interview_mode   AS ENUM ('practice', 'timed', 'mock');
CREATE TYPE interview_verdict AS ENUM ('strong_hire', 'hire', 'borderline', 'no_hire');
CREATE TYPE sandbox_runtime  AS ENUM ('pyodide', 'e2b');
CREATE TYPE sub_status       AS ENUM ('active', 'canceled', 'past_due', 'trialing');

-- ============================================================
-- USERS
-- Core identity + competitive stats all in one row per user.
-- global_rank + total_score updated by trigger after each submission.
-- ============================================================
CREATE TABLE users (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  username         TEXT        UNIQUE NOT NULL,
  email            TEXT        UNIQUE,
  github_id        TEXT        UNIQUE,
  google_id        TEXT        UNIQUE,   -- reserved for Google OAuth (post-MVP)
  avatar_url       TEXT,
  tier             user_tier   NOT NULL DEFAULT 'free',

  -- Competitive stats (denormalised for leaderboard query speed)
  global_rank      INT         NOT NULL DEFAULT 0,
  total_score      INT         NOT NULL DEFAULT 0,   -- sum of best scores across problems
  problems_solved  INT         NOT NULL DEFAULT 0,
  problems_attempted INT       NOT NULL DEFAULT 0,

  -- Streaks
  streak_days      INT         NOT NULL DEFAULT 0,   -- current streak
  longest_streak   INT         NOT NULL DEFAULT 0,
  last_active_at   TIMESTAMPTZ,

  -- Metadata
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_global_rank   ON users(global_rank);
CREATE INDEX idx_users_total_score   ON users(total_score DESC);
CREATE INDEX idx_users_tier          ON users(tier);
CREATE INDEX idx_users_streak        ON users(streak_days DESC);

-- ============================================================
-- PROBLEMS
-- Content table. eval_rubric drives Claude evaluation.
-- solve_count + avg_score updated by trigger — powers
-- "most attempted" and "hardest" problem filters.
-- ============================================================
CREATE TABLE problems (
  id             UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           TEXT             UNIQUE NOT NULL,  -- e.g. 'debug-react-loop'
  title          TEXT             NOT NULL,
  difficulty     difficulty_level NOT NULL,
  category       problem_category NOT NULL,
  problem_type   problem_type     NOT NULL DEFAULT 'design',
  tier_required  user_tier        NOT NULL DEFAULT 'free',

  -- Content
  description    TEXT             NOT NULL,          -- full markdown
  starter_code   TEXT,                               -- for build/debug problems
  broken_code    TEXT,                               -- for debug problems
  expected_behaviour TEXT,                           -- what correct solution does

  -- Evaluation
  eval_rubric    JSONB            NOT NULL,
  -- shape: [{ criterion: "error handling", weight: 0.3, signals: [".."] }]

  hints          JSONB,
  -- shape: [{ level: 1, text: "Consider what happens when..." }]

  solution       TEXT,                               -- Pro-only model answer
  solution_code  TEXT,                               -- Pro-only solution code

  -- Company tracks
  company_tags   TEXT[]           DEFAULT '{}',      -- ['anthropic','openai','google']

  -- Aggregates (updated by trigger)
  solve_count    INT              NOT NULL DEFAULT 0,
  attempt_count  INT              NOT NULL DEFAULT 0,
  avg_score      NUMERIC(5,2)     NOT NULL DEFAULT 0,

  -- Ordering
  sort_order     INT              NOT NULL DEFAULT 0,
  is_active      BOOLEAN          NOT NULL DEFAULT true,
  is_daily_eligible BOOLEAN       NOT NULL DEFAULT true,

  created_at     TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ      NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_problems_difficulty   ON problems(difficulty);
CREATE INDEX idx_problems_category     ON problems(category);
CREATE INDEX idx_problems_tier         ON problems(tier_required);
CREATE INDEX idx_problems_company_tags ON problems USING GIN(company_tags);
CREATE INDEX idx_problems_title_trgm   ON problems USING GIN(title gin_trgm_ops);
CREATE INDEX idx_problems_active       ON problems(is_active) WHERE is_active = true;

-- ============================================================
-- SUBMISSIONS
-- Every answer a user submits. Immutable after creation.
-- rubric_scores is the per-criterion breakdown Claude returns.
-- This is the raw data feeding skill_scores aggregation.
-- ============================================================
CREATE TABLE submissions (
  id               UUID              PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID              NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id       UUID              NOT NULL REFERENCES problems(id),

  -- What they submitted
  content          TEXT              NOT NULL,   -- text answer or code
  submission_type  submission_type   NOT NULL DEFAULT 'text',

  -- Evaluation result
  status           submission_status NOT NULL DEFAULT 'pending',
  score            SMALLINT          CHECK (score BETWEEN 0 AND 100),

  -- Detailed Claude feedback
  rubric_scores    JSONB,
  -- shape: { "error_handling": 85, "architecture": 60, "scalability": 72 }

  feedback         TEXT,             -- full feedback narrative
  strengths        JSONB,            -- ["handled tool failure well", ...]
  gaps             JSONB,            -- ["missed blast radius concept", ...]
  model_comparison TEXT,             -- "A strong answer would have..."

  -- Cost tracking
  tokens_used      INT,
  eval_latency_ms  INT,

  submitted_at     TIMESTAMPTZ       NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_submissions_user_id    ON submissions(user_id);
CREATE INDEX idx_submissions_problem_id ON submissions(problem_id);
CREATE INDEX idx_submissions_status     ON submissions(status);
CREATE INDEX idx_submissions_score      ON submissions(score DESC);
CREATE INDEX idx_submissions_user_prob  ON submissions(user_id, problem_id);
CREATE INDEX idx_submissions_submitted  ON submissions(submitted_at DESC);

-- ============================================================
-- USER PROBLEM STATS
-- One row per (user, problem) — tracks best score, attempts,
-- solved status. Powers the problem list "solved" badge and
-- the progress dashboard. Updated by trigger on submission.
-- ============================================================
CREATE TABLE user_problem_stats (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id        UUID        NOT NULL REFERENCES problems(id),

  attempts          INT         NOT NULL DEFAULT 0,
  best_score        SMALLINT    DEFAULT 0,
  latest_score      SMALLINT    DEFAULT 0,
  solved            BOOLEAN     NOT NULL DEFAULT false,  -- score >= 70

  first_solved_at   TIMESTAMPTZ,
  last_attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE(user_id, problem_id)
);

CREATE INDEX idx_ups_user_id    ON user_problem_stats(user_id);
CREATE INDEX idx_ups_problem_id ON user_problem_stats(problem_id);
CREATE INDEX idx_ups_solved     ON user_problem_stats(user_id, solved);

-- ============================================================
-- SKILL SCORES
-- Per-topic score per user. This is what powers the radar chart
-- on the profile page. One row per (user, topic).
-- Recalculated after every submission in that topic.
-- ============================================================
CREATE TABLE skill_scores (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic              problem_category NOT NULL,

  score              SMALLINT    NOT NULL DEFAULT 0,   -- 0-100 rolling average
  problems_attempted INT         NOT NULL DEFAULT 0,
  problems_solved    INT         NOT NULL DEFAULT 0,
  best_submission_id UUID        REFERENCES submissions(id),

  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE(user_id, topic)
);

CREATE INDEX idx_skill_scores_user_id ON skill_scores(user_id);
CREATE INDEX idx_skill_scores_topic   ON skill_scores(topic);
CREATE INDEX idx_skill_scores_score   ON skill_scores(score DESC);

-- ============================================================
-- INTERVIEW SESSIONS
-- A full mock interview. Transcript is the full back-and-forth
-- between user and Claude. Verdict is the final hire decision.
-- ============================================================
CREATE TABLE interview_sessions (
  id               UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id       UUID             NOT NULL REFERENCES problems(id),

  mode             interview_mode   NOT NULL DEFAULT 'practice',
  time_limit_secs  INT              NOT NULL DEFAULT 2700,  -- 45 min default
  time_used_secs   INT,

  -- Full conversation
  transcript       JSONB,
  -- shape: [{ role: "interviewer"|"user", content: "...", ts: "..." }]

  -- Final evaluation
  final_score      SMALLINT         CHECK (final_score BETWEEN 0 AND 100),
  verdict          interview_verdict,
  verdict_reason   TEXT,            -- Claude's one-paragraph hire reasoning

  -- Per-dimension scores
  dimension_scores JSONB,
  -- shape: { "technical_depth": 80, "communication": 75, "tradeoffs": 60 }

  completed        BOOLEAN          NOT NULL DEFAULT false,
  started_at       TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  ended_at         TIMESTAMPTZ
);

CREATE INDEX idx_interview_user_id    ON interview_sessions(user_id);
CREATE INDEX idx_interview_problem_id ON interview_sessions(problem_id);
CREATE INDEX idx_interview_verdict    ON interview_sessions(verdict);
CREATE INDEX idx_interview_score      ON interview_sessions(final_score DESC);
CREATE INDEX idx_interview_completed  ON interview_sessions(user_id, completed);

-- ============================================================
-- SANDBOX RUNS
-- Every code execution. Tracks output, errors, cost.
-- Used for: debugging history, cost analytics, abuse detection.
-- ============================================================
CREATE TABLE sandbox_runs (
  id           UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID            NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id   UUID            REFERENCES problems(id),

  code         TEXT            NOT NULL,
  language     TEXT            NOT NULL DEFAULT 'python',
  runtime      sandbox_runtime NOT NULL DEFAULT 'pyodide',

  output       TEXT,
  error        TEXT,
  exit_code    SMALLINT,

  duration_ms  INT,
  cost_tokens  INT,            -- Claude API tokens used inside sandbox

  ran_at       TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sandbox_user_id    ON sandbox_runs(user_id);
CREATE INDEX idx_sandbox_problem_id ON sandbox_runs(problem_id);
CREATE INDEX idx_sandbox_ran_at     ON sandbox_runs(ran_at DESC);
-- Abuse detection: count runs per user per hour
CREATE INDEX idx_sandbox_abuse      ON sandbox_runs(user_id, ran_at);

-- ============================================================
-- DAILY CHALLENGES
-- One featured problem per day. All users compete on the same
-- problem — the competitive spirit driver.
-- ============================================================
CREATE TABLE daily_challenges (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  problem_id       UUID        NOT NULL REFERENCES problems(id),
  challenge_date   DATE        NOT NULL UNIQUE,

  -- Updated in real-time as submissions come in
  participants     INT         NOT NULL DEFAULT 0,
  avg_score        NUMERIC(5,2) NOT NULL DEFAULT 0,
  top_score        SMALLINT    NOT NULL DEFAULT 0,

  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_daily_challenge_date ON daily_challenges(challenge_date DESC);

-- ============================================================
-- DAILY CHALLENGE ENTRIES
-- Links a user's submission to a daily challenge.
-- rank is computed + stored after each new submission
-- so the leaderboard query is just ORDER BY rank.
-- ============================================================
CREATE TABLE daily_challenge_entries (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge_id   UUID        NOT NULL REFERENCES daily_challenges(id),
  submission_id  UUID        NOT NULL REFERENCES submissions(id),

  score          SMALLINT    NOT NULL,
  rank           INT,                    -- 1 = top score that day
  time_used_secs INT,                    -- tiebreaker

  submitted_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE(user_id, challenge_id)           -- one entry per user per day
);

CREATE INDEX idx_dce_challenge_id ON daily_challenge_entries(challenge_id, score DESC);
CREATE INDEX idx_dce_user_id      ON daily_challenge_entries(user_id);
CREATE INDEX idx_dce_rank         ON daily_challenge_entries(challenge_id, rank);

-- ============================================================
-- STREAKS
-- One row per (user, date) they were active.
-- streak_days on users table is derived from this.
-- ============================================================
CREATE TABLE streaks (
  id              UUID    PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  streak_date     DATE    NOT NULL,
  problems_solved INT     NOT NULL DEFAULT 0,
  score_earned    INT     NOT NULL DEFAULT 0,

  UNIQUE(user_id, streak_date)
);

CREATE INDEX idx_streaks_user_id    ON streaks(user_id);
CREATE INDEX idx_streaks_date       ON streaks(streak_date DESC);

-- ============================================================
-- SUBSCRIPTIONS
-- Stripe billing state. Single source of truth for tier.
-- Webhook updates this table → trigger updates users.tier.
-- ============================================================
CREATE TABLE subscriptions (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID        NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  stripe_customer_id   TEXT        UNIQUE NOT NULL,
  stripe_sub_id        TEXT        UNIQUE,

  tier                 user_tier   NOT NULL DEFAULT 'free',
  status               sub_status  NOT NULL DEFAULT 'active',

  current_period_start TIMESTAMPTZ,
  current_period_end   TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN     NOT NULL DEFAULT false,

  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_subscriptions_stripe_customer ON subscriptions(stripe_customer_id);
CREATE INDEX idx_subscriptions_tier            ON subscriptions(tier);
CREATE INDEX idx_subscriptions_status          ON subscriptions(status);

-- ============================================================
-- TRIGGERS
-- ============================================================

-- 1. Update updated_at automatically
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_problems_updated_at
  BEFORE UPDATE ON problems FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_subscriptions_updated_at
  BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. After submission evaluated → update user_problem_stats + skill_scores + users aggregate
CREATE OR REPLACE FUNCTION after_submission_evaluated()
RETURNS TRIGGER AS $$
BEGIN
  -- Only process terminal states with a valid score
  -- 'error' status has no score — skip cascade entirely
  IF NEW.status NOT IN ('pass', 'fail') THEN RETURN NEW; END IF;
  IF NEW.score IS NULL THEN RETURN NEW; END IF;

  -- Upsert user_problem_stats
  INSERT INTO user_problem_stats (user_id, problem_id, attempts, best_score, latest_score, solved, first_solved_at, last_attempted_at)
  VALUES (
    NEW.user_id, NEW.problem_id, 1, NEW.score, NEW.score,
    NEW.score >= 70, CASE WHEN NEW.score >= 70 THEN NOW() END, NOW()
  )
  ON CONFLICT (user_id, problem_id) DO UPDATE SET
    attempts          = user_problem_stats.attempts + 1,
    latest_score      = NEW.score,
    best_score        = GREATEST(user_problem_stats.best_score, NEW.score),
    solved            = user_problem_stats.solved OR NEW.score >= 70,
    first_solved_at   = CASE
                          WHEN user_problem_stats.first_solved_at IS NULL AND NEW.score >= 70
                          THEN NOW()
                          ELSE user_problem_stats.first_solved_at
                        END,
    last_attempted_at = NOW();

  -- Update skill_scores for this topic
  WITH prob AS (SELECT category FROM problems WHERE id = NEW.problem_id)
  INSERT INTO skill_scores (user_id, topic, score, problems_attempted, problems_solved, updated_at)
  SELECT NEW.user_id, prob.category, NEW.score, 1, CASE WHEN NEW.score >= 70 THEN 1 ELSE 0 END, NOW()
  FROM prob
  ON CONFLICT (user_id, topic) DO UPDATE SET
    score              = ROUND((skill_scores.score * skill_scores.problems_attempted + NEW.score)
                               / (skill_scores.problems_attempted + 1)),
    problems_attempted = skill_scores.problems_attempted + 1,
    problems_solved    = skill_scores.problems_solved + CASE WHEN NEW.score >= 70 THEN 1 ELSE 0 END,
    updated_at         = NOW();

  -- Update problems aggregate stats
  UPDATE problems SET
    attempt_count = attempt_count + 1,
    solve_count   = solve_count + CASE WHEN NEW.score >= 70 THEN 1 ELSE 0 END,
    avg_score     = (avg_score * attempt_count + NEW.score) / (attempt_count + 1)
  WHERE id = NEW.problem_id;

  -- Update users aggregate stats + streak
  UPDATE users SET
    problems_attempted = problems_attempted + 1,
    problems_solved    = problems_solved + CASE
                           WHEN NEW.score >= 70 AND NOT EXISTS (
                             SELECT 1 FROM user_problem_stats
                             WHERE user_id = NEW.user_id AND problem_id = NEW.problem_id AND solved = true
                           ) THEN 1 ELSE 0 END,
    total_score        = (
                           SELECT COALESCE(SUM(best_score), 0)
                           FROM user_problem_stats
                           WHERE user_id = NEW.user_id
                         ),
    last_active_at     = NOW()
  WHERE id = NEW.user_id;

  -- Upsert today's streak entry
  INSERT INTO streaks (user_id, streak_date, problems_solved, score_earned)
  VALUES (NEW.user_id, CURRENT_DATE, 1, NEW.score)
  ON CONFLICT (user_id, streak_date) DO UPDATE SET
    problems_solved = streaks.problems_solved + 1,
    score_earned    = streaks.score_earned + NEW.score;

  -- Recalculate streak_days
  UPDATE users SET
    streak_days = (
      SELECT COUNT(*) FROM (
        SELECT streak_date,
               ROW_NUMBER() OVER (ORDER BY streak_date DESC) AS rn
        FROM streaks WHERE user_id = NEW.user_id
      ) s
      WHERE streak_date = CURRENT_DATE - CAST(rn - 1 AS integer)
    ),
    longest_streak = GREATEST(
      longest_streak,
      (SELECT COUNT(*) FROM (
        SELECT streak_date,
               ROW_NUMBER() OVER (ORDER BY streak_date DESC) AS rn
        FROM streaks WHERE user_id = NEW.user_id
      ) s
      WHERE streak_date = CURRENT_DATE - CAST(rn - 1 AS integer))
    )
  WHERE id = NEW.user_id;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_after_submission_evaluated
  AFTER UPDATE OF status ON submissions
  FOR EACH ROW
  WHEN (NEW.status IN ('pass', 'fail'))
  EXECUTE FUNCTION after_submission_evaluated();

-- 3. After subscription changes → sync users.tier
CREATE OR REPLACE FUNCTION sync_user_tier()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE users SET tier = CASE
    WHEN NEW.status = 'active' THEN NEW.tier
    ELSE 'free'
  END
  WHERE id = NEW.user_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_sync_user_tier
  AFTER INSERT OR UPDATE OF status, tier ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION sync_user_tier();

-- 4. Recalculate global_rank after total_score changes
-- Run as scheduled job (not trigger — full table rerank is expensive)
-- Call this via a cron job every 10 minutes:
CREATE OR REPLACE FUNCTION recalculate_global_ranks()
RETURNS VOID AS $$
BEGIN
  UPDATE users u SET global_rank = r.rank
  FROM (
    SELECT id, RANK() OVER (ORDER BY total_score DESC, problems_solved DESC) AS rank
    FROM users
  ) r
  WHERE u.id = r.id;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- VIEWS
-- ============================================================

-- Leaderboard view — used by /api/v1/leaderboard
CREATE VIEW leaderboard AS
SELECT
  u.id,
  u.username,
  u.avatar_url,
  u.tier,
  u.global_rank,
  u.total_score,
  u.problems_solved,
  u.streak_days,
  u.longest_streak,
  u.last_active_at
FROM users u
ORDER BY global_rank ASC;

-- Daily challenge leaderboard
CREATE VIEW daily_leaderboard AS
SELECT
  dce.rank,
  dce.score,
  dce.submitted_at,
  u.username,
  u.avatar_url,
  u.tier,
  dc.challenge_date
FROM daily_challenge_entries dce
JOIN users u ON u.id = dce.user_id
JOIN daily_challenges dc ON dc.id = dce.challenge_id
ORDER BY dc.challenge_date DESC, dce.rank ASC;

-- User profile summary — single query for profile page
CREATE VIEW user_profile AS
SELECT
  u.id,
  u.username,
  u.avatar_url,
  u.tier,
  u.global_rank,
  u.total_score,
  u.problems_solved,
  u.problems_attempted,
  u.streak_days,
  u.longest_streak,
  u.last_active_at,
  u.created_at,
  COALESCE(
    JSON_AGG(
      JSON_BUILD_OBJECT('topic', ss.topic, 'score', ss.score, 'solved', ss.problems_solved)
      ORDER BY ss.score DESC
    ) FILTER (WHERE ss.id IS NOT NULL),
    '[]'
  ) AS skill_breakdown
FROM users u
LEFT JOIN skill_scores ss ON ss.user_id = u.id
GROUP BY u.id;

-- ============================================================
-- SEED: PROBLEM CATEGORIES REFERENCE
-- ============================================================
COMMENT ON TYPE problem_category IS
  'react_agent | tool_use | prompt_engineering | memory_systems |
   multi_agent | evaluation | safety_guardrails | production_scaling |
   rag | workflow_design — matches AGENT_PROBLEMS.md topic index';

-- ============================================================
-- INDEXES FOR COMPETITIVE QUERIES
-- ============================================================

-- "Who solved this problem fastest today?" (daily challenge tiebreaker)
CREATE INDEX idx_dce_speed ON daily_challenge_entries(challenge_id, score DESC, time_used_secs ASC);

-- "Show me users close to my rank" (rank pagination)
CREATE INDEX idx_users_rank_paginate ON users(global_rank ASC, total_score DESC);

-- "Top users this week" (weekly leaderboard)
CREATE INDEX idx_streaks_week ON streaks(streak_date, score_earned DESC);

-- "Which problems have I never attempted?" (problem list filter)
CREATE INDEX idx_ups_not_attempted ON user_problem_stats(user_id) WHERE solved = false;

-- Submission history per user ordered by date (profile + history page)
CREATE INDEX idx_submissions_user_date ON submissions(user_id, submitted_at DESC);

-- Daily submission count check (free tier limit: 5/day)
-- No partial index with CURRENT_DATE (not immutable) — full index on (user_id, submitted_at)
-- Repository uses: WHERE user_id = $1 AND submitted_at >= CURRENT_DATE
CREATE INDEX idx_submissions_user_day ON submissions(user_id, submitted_at DESC);
