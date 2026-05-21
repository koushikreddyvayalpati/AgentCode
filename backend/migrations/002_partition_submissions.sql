-- Migration 002: Partition submissions table by month for 10M-user scale.
--
-- At 10M users × avg 50 submissions = 500M rows.
-- Range partitioning by submitted_at:
--   - Queries filtered by date hit only the relevant partition (pruning)
--   - Old partitions can be detached and archived without affecting live data
--   - Indexes are per-partition → smaller, faster B-trees
--
-- Strategy: rename existing table, create partitioned replacement, copy data,
-- swap in. Run during a maintenance window or use pg_partman for zero-downtime.

BEGIN;

-- Step 1: Rename existing table to preserve data during migration
ALTER TABLE submissions RENAME TO submissions_legacy;

-- Step 2: Create the partitioned table with the same schema
CREATE TABLE submissions (
    id               UUID           DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id          UUID           NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    problem_id       UUID           NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
    submission_type  submission_type NOT NULL DEFAULT 'text',
    content          TEXT           NOT NULL,
    status           submission_status NOT NULL DEFAULT 'pending',
    score            SMALLINT       CHECK (score BETWEEN 0 AND 100),
    rubric_scores    JSONB,
    feedback         TEXT,
    strengths        TEXT[],
    gaps             TEXT[],
    model_comparison TEXT,
    tokens_used      INTEGER,
    eval_latency_ms  INTEGER,
    submitted_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW()
) PARTITION BY RANGE (submitted_at);

-- Step 3: Create partitions. Add new ones quarterly via automation or pg_partman.
-- Historical data (pre-2026)
CREATE TABLE submissions_2025_q4 PARTITION OF submissions
    FOR VALUES FROM ('2025-10-01') TO ('2026-01-01');

-- 2026 quarters
CREATE TABLE submissions_2026_q1 PARTITION OF submissions
    FOR VALUES FROM ('2026-01-01') TO ('2026-04-01');

CREATE TABLE submissions_2026_q2 PARTITION OF submissions
    FOR VALUES FROM ('2026-04-01') TO ('2026-07-01');

CREATE TABLE submissions_2026_q3 PARTITION OF submissions
    FOR VALUES FROM ('2026-07-01') TO ('2026-10-01');

CREATE TABLE submissions_2026_q4 PARTITION OF submissions
    FOR VALUES FROM ('2026-10-01') TO ('2027-01-01');

-- 2027 (add more as needed)
CREATE TABLE submissions_2027_q1 PARTITION OF submissions
    FOR VALUES FROM ('2027-01-01') TO ('2027-04-01');

CREATE TABLE submissions_2027_q2 PARTITION OF submissions
    FOR VALUES FROM ('2027-04-01') TO ('2027-07-01');

CREATE TABLE submissions_2027_q3 PARTITION OF submissions
    FOR VALUES FROM ('2027-07-01') TO ('2027-10-01');

CREATE TABLE submissions_2027_q4 PARTITION OF submissions
    FOR VALUES FROM ('2027-10-01') TO ('2028-01-01');

-- Default partition catches anything outside the defined ranges
-- (prevents errors for future dates not yet partitioned)
CREATE TABLE submissions_default PARTITION OF submissions DEFAULT;

-- Step 4: Recreate indexes on the partitioned table.
-- PostgreSQL automatically applies these to all partitions.
CREATE INDEX idx_submissions_user_id      ON submissions (user_id);
CREATE INDEX idx_submissions_problem_id   ON submissions (problem_id);
CREATE INDEX idx_submissions_status       ON submissions (status);
CREATE INDEX idx_submissions_score        ON submissions (score DESC) WHERE score IS NOT NULL;
CREATE INDEX idx_submissions_user_prob    ON submissions (user_id, problem_id);
CREATE INDEX idx_submissions_user_date    ON submissions (user_id, submitted_at DESC);
CREATE INDEX idx_submissions_user_day     ON submissions (user_id, DATE(submitted_at));

-- Step 5: Copy existing data into the partitioned table
INSERT INTO submissions SELECT * FROM submissions_legacy;

-- Step 6: Recreate the trigger that fires after evaluation completes.
-- The trigger must reference the partitioned table (done automatically if the
-- trigger function already exists from migration 001).
-- Re-attach the trigger to the new table:
DROP TRIGGER IF EXISTS trg_after_submission_evaluated ON submissions_legacy;

CREATE TRIGGER trg_after_submission_evaluated
    AFTER UPDATE OF status ON submissions
    FOR EACH ROW
    WHEN (NEW.status IN ('pass', 'fail'))
    EXECUTE FUNCTION fn_after_submission_evaluated();

-- Step 7: Preserve legacy table for rollback safety (drop after confirming data integrity)
-- To drop: DROP TABLE submissions_legacy;

COMMIT;

-- Post-migration: automate future partition creation using pg_partman
-- (install separately if needed):
-- SELECT partman.create_parent('public.submissions', 'submitted_at', 'native', 'quarterly');
-- UPDATE partman.part_config SET infinite_time_partitions = true WHERE parent_table = 'public.submissions';
