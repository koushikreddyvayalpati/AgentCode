# Production Setup Guide

## Services

| Service | Provider | Notes |
|---|---|---|
| API | Fly.io (iad) | `agentcode-api` |
| Worker | Fly.io (iad) | `agentcode-worker` |
| Database | Supabase | PostgreSQL 16 with connection pooler |
| Cache + Queue | Upstash | Redis cluster, TLS |
| Frontend | Vercel | Next.js 14, auto-deploy from main |
| DNS + CDN | Cloudflare | Orange-cloud, WAF, rate limiting |

---

## 1. Supabase (PostgreSQL)

1. Create project at supabase.com, choose us-east-1 region
2. Run migrations: `psql $DATABASE_URL -f backend/migrations/001_agentcode_schema.sql`
3. Enable **Connection Pooling** → Transaction mode (Supabase Pro)
   - Use the pooler URL as `DATABASE_URL` (port 6543)
   - Use the direct URL as `READ_DATABASE_URL` if read replicas are enabled
4. Enable **Point-in-time Recovery** (PITR) — Settings → Database → PITR
5. Enable **Read Replicas** (Supabase Pro) for leaderboard reads

---

## 2. Upstash Redis

1. Create a Redis database at console.upstash.com
2. Enable **Global Replication** for multi-region redundancy
3. Set **Eviction Policy**: `volatile-lru` (only evict keys with TTL)
4. Copy the TLS URL: `rediss://default:xxx@xxx.upstash.io:6379`
5. Use this URL as `REDIS_URL` in Fly.io secrets

---

## 3. Deploy API

```bash
# First time setup
flyctl apps create agentcode-api --org personal

# Set secrets (one-time, stored encrypted in Fly)
flyctl secrets set \
  DATABASE_URL="postgres://..." \
  REDIS_URL="rediss://..." \
  JWT_PRIVATE_KEY="$(cat private.pem | tr '\n' '\\n')" \
  JWT_PUBLIC_KEY="$(cat public.pem | tr '\n' '\\n')" \
  GITHUB_CLIENT_ID="..." \
  GITHUB_CLIENT_SECRET="..." \
  CLAUDE_API_KEY="..." \
  E2B_API_KEY="..." \
  STRIPE_SECRET_KEY="..." \
  STRIPE_WEBHOOK_SECRET="..." \
  STRIPE_PRO_MONTHLY_PRICE_ID="..." \
  STRIPE_PRO_ANNUAL_PRICE_ID="..." \
  FRONTEND_URL="https://agentcode.io" \
  ALLOWED_ORIGINS="https://agentcode.io" \
  --app agentcode-api

# Deploy
flyctl deploy --config infra/fly/fly.api.toml --dockerfile infra/docker/Dockerfile.api
```

---

## 4. Deploy Worker

```bash
flyctl apps create agentcode-worker --org personal

# Inherit same secrets as API (set them again or use Fly secret sharing)
flyctl secrets set DATABASE_URL="postgres://..." REDIS_URL="rediss://..." ... --app agentcode-worker

flyctl deploy --config infra/fly/fly.worker.toml --dockerfile infra/docker/Dockerfile.worker

# Scale workers during high load:
flyctl scale count 3 --app agentcode-worker
```

---

## 5. Vercel (Frontend)

1. Connect GitHub repo at vercel.com
2. Set environment variables:
   ```
   NEXT_PUBLIC_API_URL=https://agentcode-api.fly.dev
   NEXTAUTH_URL=https://agentcode.io
   NEXTAUTH_SECRET=<random 32+ char string>
   GITHUB_CLIENT_ID=<same as backend>
   GITHUB_CLIENT_SECRET=<same as backend>
   ```
3. Configure build: Framework = Next.js, Root Directory = `frontend`

---

## 6. Cloudflare

1. Add domain agentcode.io → orange-cloud (proxy enabled)
2. **Page Rules / Cache Rules**:
   - `agentcode.io/api/v1/problems?*` → Cache TTL: 60s
   - `agentcode.io/api/v1/leaderboard*` → Cache TTL: 30s (short; sensitive to staleness)
   - `agentcode.io/api/v1/*/events` → Cache: Bypass (SSE streams)
3. **Rate Limiting** (WAF → Rate Limiting):
   - Rule: Any request → 1000 req/min per IP → Block for 10 min
   - Rule: `/api/v1/auth/*` → 20 req/min per IP → Block for 1 hour (auth brute force)
4. **Bot Fight Mode**: On
5. **DDoS Protection**: On (automatic)

---

## 7. Scaling Runbook

| Metric | Threshold | Action |
|---|---|---|
| API p99 > 100ms | Sustained 5 min | `flyctl scale count +2 --app agentcode-api` |
| Redis eval queue > 100 pending | Any | `flyctl scale count +2 --app agentcode-worker` |
| DB connections > 80% | Any | Review PgBouncer pool size, check for connection leaks |
| Claude API errors > 5% | Sustained | Check status.anthropic.com; worker retries handle transient failures |
| E2B errors | Sustained | Set fallback: return `{runtime: "pyodide"}` for all tiers temporarily |

---

## 8. Generate JWT Keys

```bash
# Generate RSA key pair for RS256 JWT signing
openssl genrsa -out private.pem 2048
openssl rsa -in private.pem -pubout -out public.pem

# Format for env vars (replace actual newlines with \n literal)
JWT_PRIVATE_KEY=$(cat private.pem | tr '\n' '\\n')
JWT_PUBLIC_KEY=$(cat public.pem | tr '\n' '\\n')
```
