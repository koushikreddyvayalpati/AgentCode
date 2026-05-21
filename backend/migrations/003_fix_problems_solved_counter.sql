-- Migration 003: fix users.problems_solved counter
--
-- Bug: the `after_submission_evaluated` trigger upserts user_problem_stats
-- FIRST (line 398 of 001), then updates users.problems_solved with a
-- NOT EXISTS check against user_problem_stats. By that point the upsert has
-- already set solved=true for the current (user, problem), so NOT EXISTS
-- always evaluates false and the counter never increments.
--
-- Symptom: a user solves a problem (score>=70), per-problem stats correctly
-- show solved=true, total_score gets bumped, but users.problems_solved stays
-- at 0. Visible on the profile page as "0 problems_solved" even after a pass.
--
-- Fix: recompute users.problems_solved from user_problem_stats in the same
-- way total_score is already computed (SUM-from-source). Idempotent, always
-- correct, immune to insert-order races. Slightly more expensive than the
-- original increment pattern but at MVP scale this is one tiny SELECT per
-- submission.

CREATE OR REPLACE FUNCTION after_submission_evaluated()
RETURNS TRIGGER AS $$
BEGIN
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

  -- Skill scores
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

  -- Problem aggregates
  UPDATE problems SET
    attempt_count = attempt_count + 1,
    solve_count   = solve_count + CASE WHEN NEW.score >= 70 THEN 1 ELSE 0 END,
    avg_score     = (avg_score * attempt_count + NEW.score) / (attempt_count + 1)
  WHERE id = NEW.problem_id;

  -- ── FIXED ───────────────────────────────────────────────────────────────
  -- problems_solved and total_score both recomputed from user_problem_stats
  -- as the canonical source. This is consistent (total_score already worked
  -- this way) and races-free (whatever state user_problem_stats is in after
  -- the upsert above, the COUNT/SUM accurately reflects it).
  UPDATE users SET
    problems_attempted = problems_attempted + 1,
    problems_solved    = (
                           SELECT COUNT(*)
                           FROM user_problem_stats
                           WHERE user_id = NEW.user_id AND solved = true
                         ),
    total_score        = (
                           SELECT COALESCE(SUM(best_score), 0)
                           FROM user_problem_stats
                           WHERE user_id = NEW.user_id
                         ),
    last_active_at     = NOW()
  WHERE id = NEW.user_id;

  -- Streaks
  INSERT INTO streaks (user_id, streak_date, problems_solved, score_earned)
  VALUES (NEW.user_id, CURRENT_DATE, 1, NEW.score)
  ON CONFLICT (user_id, streak_date) DO UPDATE SET
    problems_solved = streaks.problems_solved + 1,
    score_earned    = streaks.score_earned + NEW.score;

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

-- One-shot backfill: recompute problems_solved for ALL existing users so the
-- counter immediately matches reality. Without this, only NEW submissions
-- after the trigger update would count correctly.
UPDATE users u SET problems_solved = sub.solved_count
FROM (
  SELECT user_id, COUNT(*) AS solved_count
  FROM user_problem_stats
  WHERE solved = true
  GROUP BY user_id
) sub
WHERE u.id = sub.user_id;
