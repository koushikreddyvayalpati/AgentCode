-- Additive migration. Existing transcripts, timestamps, and verdicts are retained.
ALTER TABLE interview_sessions
  ADD COLUMN IF NOT EXISTS operation_id UUID,
  ADD COLUMN IF NOT EXISTS operation_until TIMESTAMPTZ;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_interview_user_problem_started
  ON interview_sessions (user_id, problem_id, started_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_interview_user_started
  ON interview_sessions (user_id, started_at DESC);
