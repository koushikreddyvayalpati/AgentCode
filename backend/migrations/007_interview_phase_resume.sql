-- 007_interview_phase_resume.sql
-- Make mid-interview phase state durable so a browser refresh resumes the
-- timer/phase exactly instead of desyncing to the time-based fallback.
--
-- Two columns:
--   current_phase    — which phase the interviewer has advanced the session
--                      to. The repository already SELECTs/RETURNs this column
--                      and UpdatePhase writes it, but it lived only in the
--                      live DB (added out-of-band) and in NO migration file.
--                      This statement makes the schema canonical so a fresh
--                      DB (CI's e2e Postgres, a new contributor's local) has
--                      it too. IF NOT EXISTS keeps it a no-op where it already
--                      exists.
--   phase_entered_at — wall-clock timestamp of when the current phase began.
--                      Lets the client compute exact phase-elapsed across a
--                      refresh (now − phase_entered_at) rather than guessing
--                      from the time-ladder. Backfilled to started_at for any
--                      in-flight sessions so existing rows are consistent.
--
-- Both are idempotent so this migration is safe to re-run.

ALTER TABLE interview_sessions
  ADD COLUMN IF NOT EXISTS current_phase TEXT NOT NULL DEFAULT 'clarification';

ALTER TABLE interview_sessions
  ADD COLUMN IF NOT EXISTS phase_entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Backfill: any session created before this column existed should treat its
-- phase as having begun at session start, not at migration time. Only touches
-- rows where the two differ by more than a second (i.e. legacy rows whose
-- phase_entered_at defaulted to migration NOW()), so re-runs are cheap.
UPDATE interview_sessions
SET phase_entered_at = started_at
WHERE completed = false
  AND phase_entered_at > started_at + INTERVAL '1 second';

COMMENT ON COLUMN interview_sessions.current_phase IS
  'Interviewer-driven phase: clarification|answering|deep_dive|wrap_up. Source of truth for the client phase indicator (advances via Claude advance_phase tool, not on a timer).';
COMMENT ON COLUMN interview_sessions.phase_entered_at IS
  'When current_phase began. Client computes exact phase-elapsed = now - phase_entered_at so a refresh resumes the phase clock precisely.';
