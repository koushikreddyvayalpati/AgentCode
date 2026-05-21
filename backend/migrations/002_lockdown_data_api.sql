-- Migration 002: Lock down all public tables against the Supabase Data API.
--
-- Context: this project connects to Postgres exclusively via direct DATABASE_URL
-- using the `postgres` superuser role. We do NOT use supabase-js, PostgREST, or
-- the GraphQL endpoint. However, by default Supabase grants the `anon`,
-- `authenticated`, and `service_role` roles broad access to tables in `public`
-- schema — which means anyone with our project's anon key (which is, by design,
-- public) could read or write our data through the Data API.
--
-- Strategy:
--   1. REVOKE all Data-API role grants on every table — closes the surface
--      entirely. The `postgres` role (used by our backend) retains full access
--      because revokes only affect the listed roles, not the owner.
--   2. ENABLE RLS on every table as a defense-in-depth second layer. With RLS
--      on and no policies defined for a role, that role gets zero rows even if
--      grants were somehow re-added later.
--
-- Effect on our app: zero. Backend connects as `postgres` which (a) isn't in
-- the revoke list and (b) bypasses RLS as a superuser. Existing direct-pgx
-- queries continue to work identically.
--
-- Effect on Data API: anon / authenticated / service_role all get 0 rows.
-- An attacker holding the anon key can no longer enumerate users, read
-- submissions, view interview transcripts, etc.

BEGIN;

-- ── 1. Revoke ALL privileges on every public table from Data-API roles ─────
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated, service_role', t);
  END LOOP;
END $$;

-- Also revoke schema-level USAGE so the Data API can't even list tables.
REVOKE USAGE ON SCHEMA public FROM anon, authenticated, service_role;

-- ── 2. Enable RLS on every public table ────────────────────────────────────
-- Defense in depth: even if a future migration re-grants by mistake, RLS
-- with no policies returns zero rows for any non-bypassing role.
ALTER TABLE public.users                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.problems                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_problem_stats      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.skill_scores            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interview_sessions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sandbox_runs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_challenges        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_challenge_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.streaks                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions           ENABLE ROW LEVEL SECURITY;

-- ── 2b. Same revoke pass on VIEWS in public schema ─────────────────────────
-- pg_tables doesn't include views; without this, leaderboard / user_profile /
-- daily_leaderboard / submission_eval_analytics would still be readable via
-- the Data API even though their underlying tables are locked down.
DO $$
DECLARE
  v text;
BEGIN
  FOR v IN
    SELECT table_name FROM information_schema.views WHERE table_schema = 'public'
  LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated, service_role', v);
  END LOOP;
END $$;

-- ── 3. Default privileges for future tables in `public` ───────────────────
-- Without this, a CREATE TABLE in `public` later would silently grant access
-- back to anon/authenticated/service_role (Supabase's pre-May-30 default).
-- These ALTER DEFAULT PRIVILEGES statements ensure any NEW table created in
-- public is born locked-down too — matching the post-May-30 Supabase default
-- but applied today.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;

COMMIT;

-- ── Verification queries (run after) ───────────────────────────────────────
-- All tables should now show rowsecurity = t:
--   SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname='public';
--
-- Data API roles should have no grants on any table:
--   SELECT grantee, table_name, privilege_type
--     FROM information_schema.role_table_grants
--     WHERE table_schema='public' AND grantee IN ('anon','authenticated','service_role');
