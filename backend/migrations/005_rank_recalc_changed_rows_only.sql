-- 005_rank_recalc_changed_rows_only.sql
--
-- recalculate_global_ranks() runs every 10 minutes from the worker cron.
-- The original version updated EVERY users row on every run, even when the
-- rank was unchanged. Each UPDATE writes a dead tuple, so at N users this
-- produced N dead tuples per tick (6N/hour) — table and index bloat,
-- autovacuum churn, WAL/replication pressure, and a long row-lock pass.
--
-- Fix: only write rows whose rank actually changed. Between two ticks the
-- overwhelming majority of users have no new submissions, so the steady-state
-- write set drops from O(N) to O(users who scored since the last tick).
-- IS DISTINCT FROM (not <>) also catches the NULL -> rank transition for
-- freshly created users.

CREATE OR REPLACE FUNCTION recalculate_global_ranks()
RETURNS VOID AS $$
BEGIN
  UPDATE users u SET global_rank = r.rank
  FROM (
    SELECT id, RANK() OVER (ORDER BY total_score DESC, problems_solved DESC) AS rank
    FROM users
  ) r
  WHERE u.id = r.id
    AND u.global_rank IS DISTINCT FROM r.rank;
END;
$$ LANGUAGE plpgsql;
