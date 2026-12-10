ALTER TABLE interview_sessions ADD COLUMN IF NOT EXISTS feedback JSONB;

-- Finding an unfinished session stays cheap as completed history grows.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_interview_unfinished_user_started
  ON interview_sessions (user_id, started_at DESC, id DESC) WHERE NOT completed;

-- Serves the rank refresh order across scored accounts. Rank lookups use the
-- existing users(global_rank) B-tree and the primary key for the viewer.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_rank_scored_order
  ON users (total_score DESC, problems_solved DESC, id) WHERE problems_attempted > 0;

CREATE OR REPLACE FUNCTION recalculate_global_ranks()
RETURNS VOID AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agentcode:recalculate-global-ranks', 0)) THEN
    RETURN;
  END IF;

  UPDATE users SET global_rank = 0
    WHERE problems_attempted = 0 AND global_rank > 0;

  UPDATE users u SET global_rank = r.rank
  FROM (
    SELECT id, ROW_NUMBER() OVER (ORDER BY total_score DESC, problems_solved DESC, id) AS rank
    FROM users WHERE problems_attempted > 0
  ) r
  WHERE u.id = r.id AND u.global_rank IS DISTINCT FROM r.rank;
END;
$$ LANGUAGE plpgsql;
