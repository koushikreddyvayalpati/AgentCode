# CLAUDE.md — AgentCode Platform
> **Architecture & Project Intelligence File**
> **Role:** Lead Architect + Solo Developer
> **Last Updated:** 2026-04-09
> **Stack:** Go 1.23 + Next.js 14 | PostgreSQL 16 | Redis 7 | E2B | Claude API
> **Target:** Production-grade MVP in 4 weeks. Real product, not a demo.

---

## 🧠 What This Product Is

**AgentCode** is the first platform where AI engineers *practice* agentic AI interviews — not just read about them.

**The gap we fill:** Every resource that exists (DataCamp, GeeksforGeeks, Medium articles, GitHub repos) is passive content — question + answer to read. Nobody has built a *place to practice*. We are the gym, not another textbook.

**The core loop:**
1. User picks a problem (build / debug / optimize / design)
2. Writes answer in textarea or code editor
3. Runs code in sandbox (browser Pyodide free tier, E2B Pro tier)
4. Claude evaluates answer against expert rubric → streams score + feedback
5. Pro: Claude plays interviewer, asks follow-up questions, gives hire/no-hire verdict
6. Score saved → skill radar updated → global rank updated → streak incremented

**Why users pay over just using Claude chat:**
- Structured progress — score history, skill radar, streak tracking
- Curated problem ladder — 30 → 200 problems, easy → hard, company tracks
- Consistent rubric scoring — 74/100 means the same thing every time
- Community leaderboard — daily challenge, global rank, nearby rank view
- Interview simulation — Claude plays interviewer with real pressure, no hints, timed

---

## 🎯 Product Decisions (All Final)

| Decision | Choice | Reason |
|---|---|---|
| Backend | Go + chi | 50k+ concurrent connections at 30MB idle. Binary deploys. |
| Frontend | Next.js 14 App Router | Server components for SEO. Vercel zero-ops deploy. |
| Database | PostgreSQL 16, raw pgx | No ORM. Every query intentional and auditable. |
| Cache + Queue | Redis 7 | Sorted sets for leaderboard, BRPOP for job queue, cache. |
| Evaluation engine | Claude API (claude-sonnet-4-6) | Only LLM that can judge qualitative agent design answers. |
| Sandbox free tier | Pyodide in browser | Zero server cost. Python runs in WebAssembly client-side. |
| Sandbox Pro tier | E2B microVM | Real Python execution, Firecracker isolation, $0.08/hr. |
| Auth | GitHub OAuth + RS256 JWT | Developers have GitHub. RS256 = asymmetric, public key shareable. |
| Billing | Stripe webhooks | Webhooks are source of truth. Never trust client-side payment. |
| Submission eval | Async: Redis queue + SSE | Claude takes 3-8s. Never hold HTTP connection waiting. |
| Deployment | Fly.io + Vercel + Supabase + Upstash | Solo dev: zero DevOps at MVP scale. |

---

## 💰 Pricing & Tiers

| Tier | Price | Access |
|---|---|---|
| Free | $0 | 10 problems, 3 sandbox runs/day, 5 text submissions/day, Pyodide only, 1 hint/problem |
| Pro Monthly | $19/mo | All 30+ problems, unlimited submissions, E2B sandbox 30 runs/day, interview mode, all hints + model answers |
| Pro Annual | $99/yr (~$8/mo) | Everything Pro + 17% discount |

**Cost math at 300 Pro users (growth stage):**
- E2B sandbox: ~$480/mo
- Claude eval API: ~$400/mo
- Infra (Fly.io + Supabase + Upstash + Vercel): ~$75/mo
- Total cost: ~$955/mo
- Revenue: 300 × $19 = $5,700/mo
- **Gross margin: 83%**

---

## 📁 Project Structure

```
agentcode/
├── CLAUDE.md                           # This file — read before every PR
│
├── backend/                            # Go — two binaries: api + worker
│   ├── cmd/
│   │   ├── api/main.go                 # Wires deps, starts HTTP server, graceful shutdown
│   │   └── worker/main.go             # BRPOP Redis queue, processes eval jobs
│   │
│   ├── internal/                       # Not importable outside — intentional
│   │   ├── auth/
│   │   │   ├── handler.go             # Parse/respond only. No business logic.
│   │   │   ├── service.go             # Business logic. No HTTP. Testable.
│   │   │   ├── jwt.go                 # RS256 sign/validate. Refresh = opaque Redis token.
│   │   │   ├── oauth.go               # GitHub OAuth flow
│   │   │   └── middleware.go          # RequireAuth, RequirePro, ClaimsFromCtx
│   │   │
│   │   ├── problems/
│   │   │   ├── handler.go
│   │   │   ├── service.go             # singleflight for cache stampede protection
│   │   │   ├── repository.go          # Dynamic filter builder. All SQL here.
│   │   │   └── types.go               # Problem, ProblemListItem, ListParams
│   │   │
│   │   ├── submissions/
│   │   │   ├── handler.go
│   │   │   ├── service.go             # Validate → save pending → enqueue → return ID
│   │   │   ├── repository.go
│   │   │   ├── queue.go               # LPUSH to Redis. Worker BRPOPs.
│   │   │   └── errors.go              # Domain errors → HTTP status mapped in handler
│   │   │
│   │   ├── sandbox/
│   │   │   ├── handler.go
│   │   │   ├── service.go             # Tier check → limit check → route to runtime
│   │   │   ├── e2b.go                 # E2B API client (Pro tier)
│   │   │   └── limiter.go             # Daily run counter via Redis
│   │   │
│   │   ├── interviews/
│   │   │   ├── handler.go
│   │   │   ├── service.go             # Start → stream responses → finalize verdict
│   │   │   └── repository.go          # Transcript append, session state
│   │   │
│   │   ├── leaderboard/
│   │   │   ├── handler.go
│   │   │   └── service.go             # Redis ZSET reads. SyncToRedis called by cron.
│   │   │
│   │   ├── users/
│   │   │   ├── handler.go
│   │   │   ├── service.go
│   │   │   └── repository.go          # user_profile VIEW for single-query profile page
│   │   │
│   │   └── billing/
│   │       ├── handler.go
│   │       ├── service.go
│   │       └── stripe.go              # Verify sig → upsert sub → DB trigger syncs tier
│   │
│   ├── pkg/                            # Shared across api + worker binaries
│   │   ├── config/config.go           # mustGetEnv panics on missing required vars
│   │   ├── db/
│   │   │   ├── postgres.go            # pgxpool with health check BeforeAcquire
│   │   │   └── redis.go               # redis.Client with startup Ping verification
│   │   ├── middleware/
│   │   │   ├── ratelimit.go           # Sliding window, IP-level + user-level, Redis-backed
│   │   │   ├── cors.go
│   │   │   ├── logger.go              # slog structured logging (JSON prod, text dev)
│   │   │   └── recover.go             # Panic recovery → 500, never crash
│   │   ├── respond/respond.go         # JSON(), Error() — handlers never call json.Encode
│   │   ├── validate/validate.go       # Input sanitization helpers
│   │   └── claude/
│   │       ├── client.go              # HTTP client with retry + cost tracking
│   │       ├── eval.go                # Evaluate() — structured JSON output, token cap
│   │       └── interview.go           # StreamInterviewResponse() — SSE token-by-token
│   │
│   ├── migrations/
│   │   └── 001_agentcode_schema.sql   # Single file. All tables, triggers, views, indexes.
│   │
│   ├── go.mod
│   ├── go.sum
│   └── Makefile                        # make dev | test | migrate | build | lint
│
├── frontend/                           # Next.js 14 App Router
│   ├── app/
│   │   ├── (marketing)/page.tsx        # Landing — SSR for SEO
│   │   ├── (auth)/login/page.tsx
│   │   └── (dashboard)/
│   │       ├── problems/
│   │       │   ├── page.tsx            # Problem list — server component
│   │       │   └── [slug]/page.tsx     # Detail + editor + sandbox + feedback
│   │       ├── interview/[slug]/page.tsx # Interview mode — client component, SSE
│   │       ├── leaderboard/page.tsx
│   │       └── profile/[username]/page.tsx
│   │
│   ├── components/
│   │   ├── editor/                     # Monaco editor (code + text modes)
│   │   ├── sandbox/
│   │   │   ├── PyodideRunner.tsx       # Free tier: WASM Python in browser
│   │   │   └── SandboxOutput.tsx       # Shared output panel
│   │   ├── feedback/
│   │   │   ├── ScoreCard.tsx           # Score 0-100 + rubric breakdown
│   │   │   ├── FeedbackStream.tsx      # SSE streaming feedback display
│   │   │   └── SkillRadar.tsx          # Recharts radar — 10 topic axes
│   │   ├── leaderboard/
│   │   │   ├── GlobalLeaderboard.tsx
│   │   │   ├── DailyChallenge.tsx
│   │   │   └── NearbyRank.tsx          # 2 above + 2 below current user
│   │   ├── interview/
│   │   │   ├── InterviewChat.tsx       # Conversational interview UI
│   │   │   ├── Timer.tsx               # 45-min countdown
│   │   │   └── VerdictCard.tsx         # Hire/no-hire verdict display
│   │   └── ui/                         # shadcn/ui base components
│   │
│   ├── lib/
│   │   ├── api.ts                      # Typed fetch client — all Go backend calls
│   │   ├── sse.ts                      # SSE connection helper with reconnect
│   │   └── auth.ts                     # NextAuth config (GitHub provider)
│   │
│   └── package.json
│
├── infra/
│   ├── docker/
│   │   ├── Dockerfile.api              # Multi-stage Go build. FROM scratch. ~15MB.
│   │   ├── Dockerfile.worker
│   │   └── docker-compose.yml          # Local dev: postgres + redis + api + worker
│   └── nginx/nginx.conf                # SSL termination + rate limit headers
│
└── docs/
    ├── api/                            # OpenAPI spec
    ├── adr/                            # Architecture Decision Records
    └── runbooks/                       # On-call incident playbooks
```

---

## 🏗️ System Architecture

```
                    ┌───────────────────────────────────┐
                    │          Cloudflare CDN             │
                    │  DDoS protection + edge caching     │
                    └──────────────┬────────────────────-┘
                                   │
                    ┌──────────────▼────────────────────-┐
                    │             Nginx                    │
                    │   SSL termination + rate limiting    │
                    └──────┬─────────────────┬────────────┘
                           │                 │
            ┌──────────────▼──┐    ┌─────────▼────────────┐
            │  Next.js (Vercel)│    │   Go API (Fly.io)     │
            │  SSR + RSC       │    │   chi + pgxpool       │
            └──────────────────┘    └─────────┬────────────┘
                                              │
              ┌───────────────────────────────┼─────────────────┐
              │                               │                  │
   ┌──────────▼──────────┐    ┌──────────────▼──────┐  ┌───────▼────────┐
   │ PostgreSQL (Supabase)│    │  Redis (Upstash)     │  │  Claude API    │
   │ Source of truth      │    │  Cache + Queue +     │  │  Eval +        │
   │ Triggers update stats│    │  Leaderboard ZSET    │  │  Interview     │
   └─────────────────────┘    └──────────────┬───────┘  └────────────────┘
                                              │
                               ┌──────────────▼─────────┐
                               │  Go Worker (Fly.io)      │
                               │  BRPOP → eval → SSE pub  │
                               └────────────────────────-┘

Sandbox routing:
  Free user  → signal browser to run Pyodide (WASM) → $0 server cost
  Pro user   → Go API → E2B microVM → real Python execution → $0.08/hr
```

---

## 🗄️ Database Schema

**Single migration file:** `migrations/001_agentcode_schema.sql`

### Tables

**`users`** — Identity + all competitive stats denormalised for leaderboard speed.
Key columns: `global_rank`, `total_score`, `streak_days`, `longest_streak`, `tier`.
`global_rank` updated by `recalculate_global_ranks()` cron every 10 min — not per-submission.

**`problems`** — Content table. `eval_rubric JSONB` drives Claude evaluation criteria and weights. `starter_code` / `broken_code` for sandbox problem types. `company_tags TEXT[]` for company tracks (GIN indexed). `tier_required` gates Pro-only problems.

**`submissions`** — Immutable after creation. Status transitions: `pending → evaluating → pass|fail|error`. `rubric_scores JSONB` stores per-criterion breakdown. `tokens_used` tracks Claude API cost per eval. DB trigger fires on status update.

**`user_problem_stats`** — One row per (user, problem). Tracks `best_score`, `attempts`, `solved` (score ≥ 70). Powers "solved" badge and progress dashboard. UNIQUE(user_id, problem_id).

**`skill_scores`** — One row per (user, topic). Rolling average score across 10 topic categories. Powers radar chart on profile. UNIQUE(user_id, topic).

**`interview_sessions`** — Full mock interview. `transcript JSONB` = append-only array of `{role, content, ts}`. `verdict ENUM`: `strong_hire | hire | borderline | no_hire`.

**`sandbox_runs`** — Every code execution logged. Daily limit enforcement + cost analytics + abuse detection. `runtime`: `pyodide | e2b`.

**`daily_challenges`** — One featured problem per day. Same for all users. Real-time `participants` + `avg_score` counters.

**`daily_challenge_entries`** — Links user submission to daily challenge. `rank` stored directly — leaderboard query is `ORDER BY rank` (never computed at query time). UNIQUE(user_id, challenge_id) = one attempt per day.

**`streaks`** — One row per (user, date) active. `streak_days` on users derived from consecutive date check.

**`subscriptions`** — Stripe billing state. Stripe webhook → update here → trigger syncs `users.tier`.

### Triggers (automatic — no application calls needed)

**`trg_after_submission_evaluated`** — fires on `submissions.status` change to `pass|fail`. One transaction updates: `user_problem_stats` → `skill_scores` → `problems` aggregates → `users` stats → `streaks`. Always consistent.

**`trg_sync_user_tier`** — fires on `subscriptions` insert/update. Syncs `users.tier` automatically. Stripe webhook just updates subscriptions — tier follows.

**`trg_*_updated_at`** — auto-maintain `updated_at` on users, problems, subscriptions.

### Views

**`leaderboard`** — pre-joined for `/api/v1/leaderboard`. Ordered by `global_rank ASC`.

**`daily_leaderboard`** — daily challenge rankings with username/avatar joined.

**`user_profile`** — single query returns full profile including `skill_breakdown` JSON array. Used by profile page — one query, zero N+1.

### Critical indexes for competitive features

```sql
idx_users_total_score          -- leaderboard sort (DESC)
idx_users_global_rank          -- rank pagination
idx_users_streak               -- streak leaderboard
idx_submissions_user_prob      -- (user_id, problem_id) composite
idx_dce_speed                  -- score DESC, time_used_secs ASC (daily tiebreaker)
idx_users_rank_paginate        -- nearby rank feature
idx_problems_company_tags      -- GIN on TEXT[] for company track filter
idx_problems_title_trgm        -- GIN trigram for search
idx_sandbox_abuse              -- (user_id, ran_at) daily limit + abuse detection
```

---

## 🔐 Security Architecture

### Authentication flow
```
GitHub OAuth → Go validates with GitHub → issues RS256 JWT (15min TTL)
             + opaque refresh token (random 32 bytes)
Refresh token SHA-256 hashed → stored in Redis key "session:{hash}" TTL 7d
JWT in Authorization: Bearer header for API calls
Refresh token in HttpOnly Secure SameSite=Strict cookie (never localStorage)
Token revocation = DEL Redis key → instant, no JWT blacklist complexity
```

### Rate limiting — 3 layers
```
Layer 1 Cloudflare:       1000 req/min per IP    (DDoS, scraping)
Layer 2 Nginx:             200 req/min per IP    (secondary gate)
Layer 3 Go middleware (sliding window, Redis-backed):
  IP unauthenticated:       20 req/min
  Free tier user:           60 req/min
  Pro tier user:           300 req/min
  Claude eval calls:        10 req/min per user  (cost protection)
  Sandbox runs:        3/day free, 30/day Pro    (Redis daily counter)
```

### Input security
- All user inputs validated and length-capped before processing
- Submission content max: 8,000 chars (prompt injection + cost protection)
- Code submissions: static pattern check blocks `subprocess`, `os.system`, socket imports before E2B call — UX gate, not security boundary (E2B microVM is the real boundary)
- SQL: 100% parameterized queries via pgx. Zero string concatenation. Ever.
- Stripe webhooks: `webhook.ConstructEvent()` signature verification before any processing. 64KB body limit.
- Claude inputs truncated to 6,000 chars to prevent cost explosion from malicious large inputs

### Tier enforcement (router level — not per handler)
```go
r.Group(func(r chi.Router) {
    r.Use(authSvc.RequireAuth)   // JWT validation → inject claims
    // free + auth routes

    r.Group(func(r chi.Router) {
        r.Use(authSvc.RequirePro) // tier check on claims.Tier
        // sandbox, interview mode, hints, solutions
    })
})
```

---

## ⚙️ Go Backend Patterns

### Handler → Service → Repository (hard rule, no exceptions)
```
Handler:     Parse HTTP → call service → write HTTP response. No SQL. No business logic.
Service:     Business logic. No HTTP types. No pgx types. Fully unit testable.
Repository:  All SQL lives here. Returns domain types. No business logic.
```
If a handler imports `pgx` → bug. If a repository returns `http.Response` → bug.

### Error handling pattern
```go
// Domain errors per package (errors.go)
var (
    ErrEmptyContent      = errors.New("submission content is required")
    ErrContentTooLong    = errors.New("submission exceeds maximum length")
    ErrTierRequired      = errors.New("pro subscription required")
    ErrDailyLimitReached = errors.New("daily limit reached")
    ErrNotFound          = errors.New("not found")
    ErrForbidden         = errors.New("access denied")
)

// Handler maps domain errors → HTTP status (one place, not scattered)
switch {
case errors.Is(err, ErrContentTooLong):  respond.Error(w, 400, err.Error())
case errors.Is(err, ErrTierRequired):    respond.Error(w, 402, err.Error())
case errors.Is(err, ErrDailyLimitReached): respond.Error(w, 429, err.Error())
default:
    slog.Error("unexpected error", "err", err)
    respond.Error(w, 500, "internal error") // never leak internal details
}
```

### Cache stampede protection (singleflight)
```go
// Collapses concurrent cache misses into one DB call
result, err, _ := s.sfGroup.Do(slug, func() (any, error) {
    p, err := s.repo.GetBySlug(ctx, slug)
    if err != nil { return nil, err }
    b, _ := json.Marshal(p)
    s.redis.Set(ctx, "cache:problem:"+slug, b, time.Hour)
    return p, nil
})
```

### Redis key naming conventions
```
session:{token_hash}                    refresh token             TTL: 7d
cache:problem:{slug}                    problem content cache     TTL: 1h
cache:leaderboard:global:v{V}:{n}:{offset}  paginated leaderboard TTL: 5min
cache:leaderboard:ver                   page-cache version counter (INCR = O(1) invalidation; never KEYS-scan)
cache:submissions:{uid}:v{V}:...        submission history pages  TTL: 30s
cache:submissions:ver:{uid}             per-user version counter  TTL: 7d
cache:daily:{date}                      daily challenge           TTL: 24h
rl:ip:{ip}                              IP rate limit counter     TTL: 1min
rl:user:{user_id}                       user rate limit           TTL: 1min
rl:eval:{user_id}                       Claude eval rate limit    TTL: 1min
rl:runs:{user_id}:{date}               sandbox daily run counter  TTL: 24h
queue:submissions                       eval job queue            (list, LPUSH/BRPOP)
leaderboard:global                      sorted set score→userID   TTL: 24h
submission:{id}                         SSE pub/sub channel       (ephemeral)
```

### Async eval flow (critical path)
```
POST /submissions
  1. Validate input (length, tier, daily limit check)
  2. INSERT submission status=pending → get ID
  3. LPUSH queue:submissions {JSON job}
  4. Return {submission_id, status:"pending"} — HTTP done in <10ms

Worker (separate binary, scales independently):
  1. BRPOP queue:submissions (blocks 5s, no busy loop)
  2. UPDATE submissions SET status=evaluating
  3. Call Claude API (retry 3x with backoff on 429)
  4. UPDATE submissions SET status=pass|fail, score=X, feedback=Y, tokens_used=Z
  5. DB trigger cascades: user_problem_stats → skill_scores → users → streaks
  6. PUBLISH submission:{id} {result JSON}

Client SSE (GET /submissions/{id}/events):
  1. Handler registers with the pod-wide ResultBus (ONE PSUBSCRIBE submission:*
     per pod — never one Redis pub/sub connection per SSE client)
  2. Blocks until result arrives; heartbeat tick re-polls DB as fallback
     (pub/sub is fire-and-forget — a publish lost during reconnect must not
     strand the client until timeout)
  3. Writes SSE event → client renders score + feedback instantly
```

### Claude API cost controls
```
Max input per eval:    ~2,000 tokens (enforced by prompt truncation at 6,000 chars)
Max output per eval:   800 tokens (set in API call body)
Per-user rate limit:   10 Claude calls/min (Redis counter rl:eval:{user_id})
Worker retry:          3 attempts, 5s/10s/15s exponential backoff on ErrRateLimited
Token tracking:        submissions.tokens_used logged every eval
Cost alert:            if daily Claude spend > $50 → alert (Fly.io metrics)
```

### Structured logging — slog everywhere
```go
// Configured once in main.go (JSON prod / text dev). Never use fmt.Println.
slog.Info("evaluation complete",
    "submission_id", sub.ID,
    "score", result.Score,
    "tokens", result.TokensUsed,
    "latency_ms", elapsed.Milliseconds(),
)
slog.Error("create submission failed", "err", err, "user_id", claims.UserID)
```

---

## 🧪 Sandbox Architecture

### Free tier — Pyodide ($0 server cost)
- Go API returns `{runtime: "pyodide"}` for free users
- Frontend `PyodideRunner.tsx` loads Python WASM, executes client-side
- Mock tools injected: `web_search`, `call_llm`, `execute_sql` return realistic fake data
- Users learn agent patterns correctly — real tool responses are the Pro upsell
- Cost: exactly $0 per run, no server involved

### Pro tier — E2B microVM
- Go API → E2B API → Firecracker microVM → real Python execution
- Hard limits enforced before every call (fail fast):
  - Daily runs: 30/day via Redis counter `rl:runs:{user_id}:{date}`
  - Max runtime: 600 seconds per session
  - Code size: 10KB max
  - Static pattern block: `subprocess`, `os.system`, `__import__('os')`, socket, `/etc`
- E2B microVM is the real security boundary. Static check is UX-only.
- Cost: ~$0.011 per run average (8 min avg session × $0.08/hr)

### Problem types using sandbox
- **Build:** `starter_code` in problems table, user completes and runs
- **Debug:** `broken_code` in problems table with intentional bugs, user fixes and runs
- **Optimize:** working code provided, user reduces cost/latency, sees improvement

---

## 🏆 Competitive Features

### Daily challenge
- One `daily_challenges` row per day (same problem all users)
- `daily_challenge_entries.rank` stored on write — never computed at query time
- Leaderboard resets midnight UTC
- "87% of users missed the blast radius problem" shown after submission
- UNIQUE(user_id, challenge_id) — one attempt per day

### Global leaderboard
- `leaderboard:global` Redis ZSET, score = `users.total_score`
- Synced from DB every 10 min via `recalculate_global_ranks()` cron in worker
- Paginated results cached 5 min each in Redis
- Nearby rank: 2 users above + 2 below (most motivating feature)

### Skill radar
- 10 axes matching `problem_category` enum
- `skill_scores` table: rolling average per (user, topic)
- Trigger updates on every scored submission — always current
- Radar chart on profile — gap between axes = what to grind next

### Streaks
- `streaks` table: one row per (user, date) active
- `streak_days` recomputed from consecutive date gap check after each submission
- Displayed on leaderboard — social proof + habit formation

---

## 🚀 API Endpoints

```
Public (no auth required)
GET    /health
GET    /api/v1/problems                  List with difficulty/category/company filters
POST   /api/v1/auth/github               OAuth flow → JWT + refresh cookie
POST   /api/v1/auth/refresh              Refresh access token
POST   /api/v1/webhooks/stripe           Stripe events (Stripe sig auth, not JWT)

Protected (RequireAuth)
DELETE /api/v1/auth/logout               Revoke refresh token (DEL Redis key)
GET    /api/v1/problems/:slug            Problem detail (hints gated by tier in SQL)
POST   /api/v1/submissions               Submit → enqueue → return ID in <10ms
GET    /api/v1/submissions/:id           Poll submission result
GET    /api/v1/submissions/:id/events    SSE stream — push when eval done
GET    /api/v1/users/me                  Current user profile + all skill scores
GET    /api/v1/users/:username           Public profile
GET    /api/v1/leaderboard               Global top 100 (cached 5min)
GET    /api/v1/leaderboard/daily         Today's daily challenge board
GET    /api/v1/leaderboard/me            Current user rank + 2 above + 2 below
GET    /api/v1/daily                     Today's daily challenge problem

Pro only (RequireAuth + RequirePro)
POST   /api/v1/sandbox/run               Execute code (E2B Pro, Pyodide signal Free)
POST   /api/v1/interviews/start          Begin interview session
POST   /api/v1/interviews/:id/respond    Send answer → stream Claude follow-up SSE
POST   /api/v1/interviews/:id/end        Finalize → hire/no-hire verdict
GET    /api/v1/interviews/:id            Session detail + full transcript

Billing (Protected)
POST   /api/v1/billing/checkout          Create Stripe checkout session
POST   /api/v1/billing/portal            Customer billing portal URL
```

---

## ⚡ Performance Targets

| Metric | Target | Strategy |
|---|---|---|
| API p99 latency | < 50ms | pgxpool + Redis cache + singleflight |
| Problem list | < 20ms | Redis cache 1hr TTL |
| Submission enqueue | < 10ms | LPUSH only, no Claude wait |
| Eval result delivery | < 8s | Worker Claude call + SSE push |
| Sandbox run start (E2B) | < 3s | Firecracker 150ms cold start |
| Leaderboard read | < 10ms | Redis ZSET |
| Concurrent users | 100,000 | Horizontal Go pod scaling on Fly.io |
| DB active connections | < 50 | pgxpool min=5, max=25 |
| Docker image size | < 15MB | FROM scratch multi-stage build |
| Worker throughput | 500 evals/hr | Scale worker replicas independently |

---

## 📋 Environment Variables

```bash
# backend/.env.example — copy to .env, NEVER commit .env

# Server
PORT=8080
ENV=development                          # development | production

# Database
DATABASE_URL=postgres://user:pass@host:5432/agentcode
DB_MAX_CONNS=25
DB_MIN_CONNS=5
DB_MAX_CONN_IDLE_SECS=300

# Redis
REDIS_URL=redis://localhost:6379

# Auth — generate: openssl genrsa -out private.pem 2048
JWT_PRIVATE_KEY=<RS256 PEM — full string, \n for newlines>
JWT_PUBLIC_KEY=<RS256 PEM>

# OAuth
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=

# Claude API
CLAUDE_API_KEY=                          # Never hardcode. Rotate monthly.
CLAUDE_MODEL=claude-sonnet-4-6
CLAUDE_MAX_TOKENS_EVAL=800
CLAUDE_RATE_PER_USER=10                  # per minute

# E2B Sandbox
E2B_API_KEY=
E2B_MAX_RUNTIME_SECS=600                # 10 min Pro tier
E2B_FREE_RUNTIME_SECS=120               # 2 min (Pyodide signal only — not enforced server-side)

# Stripe
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
STRIPE_PRO_MONTHLY_PRICE_ID=
STRIPE_PRO_ANNUAL_PRICE_ID=

# CORS
FRONTEND_URL=http://localhost:3000
ALLOWED_ORIGINS=http://localhost:3000,https://agentcode.io
```

---

## 🐳 Docker Setup

```yaml
# infra/docker/docker-compose.yml
services:
  api:
    build:
      context: ../../backend
      dockerfile: ../infra/docker/Dockerfile.api
    ports: ["8080:8080"]
    env_file: ../../backend/.env
    depends_on: [postgres, redis]
    restart: unless-stopped

  worker:
    build:
      context: ../../backend
      dockerfile: ../infra/docker/Dockerfile.worker
    env_file: ../../backend/.env
    depends_on: [postgres, redis]
    restart: unless-stopped

  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: agentcode
      POSTGRES_USER: agentcode
      POSTGRES_PASSWORD: secret
    volumes: ["postgres_data:/var/lib/postgresql/data"]
    ports: ["5432:5432"]

  redis:
    image: redis:7-alpine
    command: redis-server --maxmemory 256mb --maxmemory-policy allkeys-lru
    ports: ["6379:6379"]

volumes:
  postgres_data:
```

```dockerfile
# infra/docker/Dockerfile.api
FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-w -s" -o /api ./cmd/api

FROM scratch
COPY --from=builder /api /api
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
EXPOSE 8080
ENTRYPOINT ["/api"]
```

---

## 🛣️ 4-Week MVP Build Plan

### Week 1 — Go backend core
- [ ] Project layout, go.mod, Makefile, Docker Compose working locally
- [ ] Config package (mustGetEnv panics on missing required vars)
- [ ] pgxpool + Redis client with startup health checks
- [ ] Run 001_agentcode_schema.sql migration
- [ ] Seed 15 problems from AGENT_PROBLEMS.md as JSON → SQL
- [ ] GitHub OAuth + RS256 JWT + RequireAuth middleware
- [ ] Problems endpoints (list with dynamic filters, get by slug with tier gating)
- [ ] Submissions endpoint: validate → save pending → LPUSH queue → return ID
- [ ] claude/eval.go: structured JSON output, 800 token cap, retry on 429
- [ ] Worker binary: BRPOP → Claude eval → UPDATE result → PUBLISH to channel

### Week 2 — Next.js frontend
- [ ] Landing page (SSR, meta tags for SEO)
- [ ] Problem list (server component, filter query params)
- [ ] Problem detail: description panel + Monaco editor (text + code modes)
- [ ] SSE hook (lib/sse.ts) connecting to /submissions/{id}/events
- [ ] ScoreCard + FeedbackStream components
- [ ] GitHub OAuth login flow via NextAuth
- [ ] Profile page using user_profile view single query

### Week 3 — Sandbox + interview mode
- [ ] PyodideRunner.tsx: load WASM, inject mock tools, run user code
- [ ] Go sandbox handler: tier → daily limit → E2B or Pyodide signal
- [ ] E2B client (internal/sandbox/e2b.go)
- [ ] Redis daily run counter (rl:runs:{uid}:{date} with 24hr TTL)
- [ ] Interview session: StartSession → stream SSE → FinalizeSession verdict
- [ ] InterviewChat.tsx with Timer.tsx (45-min countdown)
- [ ] VerdictCard.tsx (strong_hire / hire / borderline / no_hire display)
- [ ] SkillRadar.tsx (Recharts, 10 topic axes from skill_scores)

### Week 4 — Revenue + competitive + launch
- [ ] Stripe checkout session + webhook handler + billing portal
- [ ] RequirePro middleware on sandbox + interview routes
- [ ] Global leaderboard (Redis ZSET + 5-min cache, paginated)
- [ ] DailyChallenge.tsx + daily_challenge_entries write + rank calculation
- [ ] NearbyRank.tsx component (2 above + 2 below)
- [ ] Streak display on profile + leaderboard
- [ ] Deploy: Fly.io (api + worker) + Vercel (frontend) + Supabase + Upstash
- [ ] 30 problems seeded and active in production
- [ ] Post launch: HN "Show HN", Reddit r/MachineLearning, Twitter/X

---

## 📐 Architecture Decision Records

### ADR-001: Go over Node.js
Go. 50k+ concurrent connections at 30MB idle vs Node's 300MB+. Goroutines handle BRPOP worker trivially. Binary deploys. Race detector catches concurrency bugs before production.

### ADR-002: No ORM — raw pgx
Raw SQL with pgx/v5. Query patterns are known and stable. ORMs generate opaque SQL and often produce N+1. Every query is intentional and auditable. `pgx.CollectRows` with struct tags gives type safety without abstraction.

### ADR-003: Async submission evaluation
Redis LPUSH + separate worker binary BRPOP + SSE push. Claude takes 3–8s. Holding HTTP connections wastes goroutines. Decouple immediately — worker scales independently of API server.

### ADR-004: Pyodide for free tier sandbox
Signal browser to run Pyodide — zero server cost. E2B at free tier = $150/mo fixed before first paying user. Users learn agent patterns correctly with mock tools. Real execution is the Pro feature worth paying for.

### ADR-005: DB triggers for stat propagation
Triggers cascade submission result → all derived stats in one transaction. Never have inconsistent state between submissions, user_problem_stats, skill_scores, streaks. No application-layer orchestration needed.

### ADR-006: Global rank via cron, not trigger
`recalculate_global_ranks()` runs every 10 min in worker. Full table rerank per submission = O(N) write with table lock. At 100k users = unacceptable latency. 10-minute rank staleness is acceptable — cache leaderboard 5 min.

### ADR-007: Freemium pricing
Free / Pro Monthly $19 / Pro Annual $99. Annual at $99 = $8.25/mo. Claude API cost ~$3/mo/Pro user = 64% gross margin on eval alone. Annual locks in MRR. Free tier drives SEO + word of mouth.

### ADR-008: Interview mode is Pro-only
Most expensive feature per session (multiple Claude calls + longer conversations). Most valuable feature — the thing people upgrade for. Never give away your best feature on the free tier.

### ADR-009: Single migration file
All schema in `001_agentcode_schema.sql`. Solo dev advantage — no migration management complexity at MVP. When schema changes are needed, new numbered files are added. golang-migrate handles ordering.

---

## 🧪 Testing Strategy

```
Unit tests:     All service layer (go test ./internal/...)
                Zero HTTP, zero DB — mock interfaces injected
Integration:    DB + Redis with testcontainers-go
                Test trigger cascade: submit → stats updated correctly
                Test rate limit enforcement across requests
E2E:            signup → submit problem → eval received via SSE
                upgrade to Pro → sandbox runs → interview session → verdict
Load:           k6: 1000 concurrent users submitting simultaneously
                Verify queue handles backpressure, no dropped jobs
Security:       Test prompt injection in submission content field
                Test tier bypass on Pro endpoints with free token
                Test Stripe webhook rejection without valid signature
                Test code submission with dangerous import patterns
```

---

## 📞 On-Call Runbooks

**Submission queue backing up (> 100 pending jobs):**
Scale worker replicas on Fly.io (`flyctl scale count 3 --app agentcode-worker`). Check Claude API status at `status.anthropic.com`. Check Redis `rl:eval:*` keys for rate limit saturation.

**DB connections exhausted:**
Check pgxpool config (max=25). Look for goroutines not calling `rows.Close()`. Query: `SELECT count(*) FROM pg_stat_activity WHERE state != 'idle'`.

**Claude API errors / timeout:**
Worker has 3-retry with exponential backoff. Submissions marked `error` status. Users see "evaluation failed, re-submit". No data lost. Check `status.anthropic.com`.

**E2B sandbox failures:**
Check E2B status. Temporary mitigation: return Pyodide signal for all tiers until E2B recovers. User-facing message: "Sandbox temporarily unavailable, using browser runtime."

**Stripe webhook failures:**
Replay from Stripe dashboard (Webhooks → last 72hr). Handler is idempotent — safe to replay. Verify `STRIPE_WEBHOOK_SECRET` matches dashboard endpoint secret.

**Leaderboard stale (> 15 min since last update):**
Check worker cron job logs. Run manually: `psql $DATABASE_URL -c "SELECT recalculate_global_ranks();"`. Clear Redis: `redis-cli DEL "leaderboard:global"`.

---

## 🔮 Post-MVP Roadmap (build only when users ask)

- Company-specific tracks (Anthropic, OpenAI, Google DeepMind, Cohere)
- Discussion threads per problem — "how did others solve this?"
- Crowdsourced real interview reports — Glassdoor for agent interviews
- Team/Enterprise tier with admin dashboard
- Fine-tuned evaluator model — after 5k+ submissions, reduce Claude dependency
- Multi-provider LLM failover — after revenue justifies standby cost
- Self-hosted Firecracker on AWS spot — after 1k Pro users to cut E2B cost 3x

---

*This file is the source of truth for every architectural decision made during product design. Every decision from the full conversation is recorded here. If code contradicts this file — the code is wrong unless this file is updated first. Update before merging any significant architectural change.*
