-- Add selected_track to users.
-- Stores the learning path the user has chosen (one of the 10 problem categories
-- or a company track). NULL means "no roadmap selected yet".
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS selected_track TEXT DEFAULT NULL;

-- Index: used by analytics queries grouping users by track.
CREATE INDEX IF NOT EXISTS idx_users_selected_track ON users(selected_track)
  WHERE selected_track IS NOT NULL;

-- Rebuild user_profile view to include selected_track.
-- DROP + CREATE because Postgres does not support ALTER VIEW for column additions.
DROP VIEW IF EXISTS user_profile;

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
  ) AS skill_breakdown,
  u.selected_track
FROM users u
LEFT JOIN skill_scores ss ON ss.user_id = u.id
GROUP BY u.id;
