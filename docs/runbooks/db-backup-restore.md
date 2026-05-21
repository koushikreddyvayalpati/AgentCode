# Runbook — Database Backup & Restore

**Last verified:** *(pending — fill in after first drill)*
**Owner:** solo dev
**Provider:** Supabase Postgres

## What's automatic

| Backup type     | Cadence | Retention | Where |
|-----------------|---------|-----------|-------|
| Daily snapshot  | 24 h    | 7 days (Free), 30 days (Pro)  | Supabase Storage (S3-backed) |
| Point-in-time   | continuous WAL | 7 days (Free), 30 days (Pro) | Supabase managed |

You don't have to do anything for Supabase to take backups — they happen automatically.

## What needs verification (drill, not theory)

Take a backup is not "have a backup." Run this drill **before launch** and then quarterly.

### Drill 1 — Restore to a fresh project

1. Pick the most recent daily snapshot in Supabase dashboard → Database → Backups.
2. Click **Restore to new project**. Supabase spins up `agentcode-restore-DRILL` in ~5 min.
3. Connect with `psql $RESTORE_DATABASE_URL`.
4. Verify:
   ```sql
   SELECT count(*) FROM users;
   SELECT count(*) FROM submissions WHERE created_at > NOW() - INTERVAL '7 days';
   SELECT max(created_at) FROM users;
   ```
   All three should match what production had at the snapshot timestamp.
5. Tear down the restore project to avoid double billing.

**Pass criteria:** restore succeeds, row counts ≥ 99% of production at snapshot time.

### Drill 2 — PITR to a specific timestamp

For "recover from a bad migration that ran at 14:32" scenarios.

1. Supabase dashboard → Database → Backups → **Point in Time**.
2. Pick a timestamp **5 min before** the simulated bad write.
3. Restore to a new project.
4. Verify the table state matches the chosen timestamp:
   ```sql
   SELECT pg_xact_commit_timestamp(xmin) FROM users ORDER BY xmin DESC LIMIT 1;
   ```
   Should be ≤ the requested PITR timestamp.

**Pass criteria:** restore lands within ±60 seconds of the requested timestamp.

## Recovery scenarios

### Scenario A — accidental DROP TABLE / DELETE

1. **Stop the bleeding:** put the API in maintenance mode or scale workers to 0 (`flyctl scale count 0 --app agentcode-worker`).
2. PITR to **30 seconds before** the destructive query (Supabase dashboard).
3. Wait for restore to finish (5–10 min).
4. Update `DATABASE_URL` env vars on Fly + worker to point at the restore.
5. Bring services back up.
6. **Open a post-mortem** — destructive queries should have required confirmation; figure out how this happened.

### Scenario B — ransomware / credential compromise

1. Rotate all secrets immediately (see `secrets-rotation.md` runbook — *to be written*).
2. Spin up restore from snapshot **before** the compromise window.
3. Validate user data integrity — do the row counts in `users` and `submissions` match the expected values?
4. Communicate with affected users within 72 h (GDPR Article 33).

## Off-site backup (P1 — not yet automated)

Supabase backups are useful but live in the same control plane. For pure paranoia, dump weekly to S3:

```bash
# Run from a small Fly machine (cron) or GitHub Action weekly
pg_dump $DATABASE_URL --format=custom --no-owner | \
  aws s3 cp - s3://agentcode-backups/$(date +%Y-%m-%d).dump
```

Retention: keep 12 weeks. ~$1/month at current size.

## Drill log

| Date | Drill | Result | Notes |
|------|-------|--------|-------|
|      |       |        |       |
