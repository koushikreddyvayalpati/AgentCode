# AgentCode

**The first platform where AI engineers practice agentic AI interviews.**

Every other resource gives you answers to read. AgentCode is the gym.

---

## Stack

| Layer | Tech |
|-------|------|
| Backend | Go 1.23 + chi |
| Frontend | Next.js 14 App Router |
| Database | PostgreSQL 16 (raw pgx) |
| Cache + Queue | Redis 7 |
| Evaluation | Claude API (claude-sonnet-4-6) |
| Sandbox (Free) | Pyodide (browser WASM) |
| Sandbox (Pro) | E2B microVM |
| Auth | GitHub OAuth + RS256 JWT |
| Billing | Stripe webhooks |
| Deploy | Fly.io + Vercel + Supabase + Upstash |

---

## Project Structure

```
agentcode/
├── backend/                    # Go — two binaries: api + worker
│   ├── cmd/api/main.go         # HTTP server with chi router
│   ├── cmd/worker/main.go      # Redis queue consumer + cron
│   ├── internal/               # Domain packages
│   │   ├── auth/               # GitHub OAuth, JWT, middleware
│   │   ├── problems/           # Problem listing and retrieval
│   │   ├── submissions/        # Submit → enqueue → SSE result
│   │   ├── sandbox/            # E2B + Pyodide routing
│   │   ├── interviews/         # Interview session + streaming
│   │   ├── leaderboard/        # Global + daily rankings
│   │   ├── users/              # Profiles + skill breakdown
│   │   └── billing/            # Stripe checkout + webhooks
│   ├── pkg/                    # Shared packages
│   │   ├── claude/             # Evaluation + interview streaming
│   │   ├── config/             # mustGetEnv pattern
│   │   ├── db/                 # pgxpool + redis with health checks
│   │   ├── middleware/         # Rate limiting, CORS, logging, recovery
│   │   └── respond/            # Unified JSON response helpers
│   └── migrations/
│       ├── 001_agentcode_schema.sql  # Full schema with triggers + views
│       └── 002_seed_problems.sql     # All 30 problems seeded
│
├── frontend/                   # Next.js 14 App Router
│   ├── app/                    # Pages (SSR + RSC)
│   ├── components/             # React components
│   └── lib/                    # API client, SSE helper, auth config
│
├── infra/
│   ├── docker/                 # Multi-stage Dockerfiles + Compose
│   └── nginx/                  # SSL termination + rate limiting
│
├── 001_agentcode_schema.sql    # Original schema file
├── AGENT_PROBLEMS.md           # Problem bank (30 problems)
└── CLAUDE.md                   # Architecture decisions
```

---

## Quick Start

### 1. Prerequisites

```bash
# Install Go 1.23
brew install go

# Install Node.js 20+
brew install node

# Install Docker
brew install --cask docker
```

### 2. Generate RSA keys for JWT

```bash
openssl genrsa -out private.pem 2048
openssl rsa -in private.pem -pubout -out public.pem
```

### 3. Configure environment

```bash
cp backend/.env.example backend/.env
# Edit backend/.env with your keys

cp frontend/.env.example frontend/.env.local
# Edit frontend/.env.local
```

### 4. Start with Docker Compose

```bash
docker compose -f infra/docker/docker-compose.yml up --build
```

This starts PostgreSQL, Redis, the API server, and the worker. The migrations run automatically.

### 5. Seed problems

```bash
cd backend
DATABASE_URL=postgres://agentcode:secret@localhost:5432/agentcode make seed
```

### 6. Start frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:3000

---

## API Endpoints

```
Public
  GET  /health
  GET  /api/v1/problems          List problems (filters: difficulty, category, company, search)
  POST /api/v1/auth/github       GitHub OAuth → JWT + refresh cookie
  POST /api/v1/auth/refresh      Rotate refresh token
  POST /api/v1/webhooks/stripe   Stripe events

Authenticated (Bearer JWT)
  DELETE /api/v1/auth/logout
  GET    /api/v1/problems/:slug
  POST   /api/v1/submissions
  GET    /api/v1/submissions/:id
  GET    /api/v1/submissions/:id/events   SSE stream
  GET    /api/v1/users/me
  GET    /api/v1/users/:username
  GET    /api/v1/leaderboard
  GET    /api/v1/leaderboard/daily
  GET    /api/v1/leaderboard/me
  POST   /api/v1/billing/checkout
  POST   /api/v1/billing/portal

Pro Only (RequireAuth + RequirePro)
  POST   /api/v1/sandbox/run
  POST   /api/v1/interviews/start
  POST   /api/v1/interviews/:id/respond   SSE streaming
  POST   /api/v1/interviews/:id/end
  GET    /api/v1/interviews/:id
```

---

## Key Architectural Decisions

**Async eval**: Submissions enqueue to Redis, return ID in <10ms. Worker BRPOP + Claude eval + SSE push.

**No ORM**: Every SQL query is intentional, auditable, and optimized. pgx/v5 with struct scanning.

**Tier enforcement at router level**: `RequirePro` middleware on the Pro group — never inside handlers.

**Pyodide for free tier**: Zero server cost. Browser runs Python WASM. E2B is the Pro upsell.

**DB triggers for stat propagation**: One transaction after submission updates `user_problem_stats`, `skill_scores`, `users`, `streaks`. Always consistent.

**Singleflight for cache stampede**: Problem cache misses collapse to one DB call regardless of concurrent readers.

---

## Pricing

| Tier | Price | Limits |
|------|-------|--------|
| Free | $0 | 10 problems, 5 submissions/day, 3 sandbox runs/day, Pyodide |
| Pro Monthly | $19/mo | All 30+ problems, unlimited submissions, E2B sandbox, interview mode |
| Pro Annual | $99/yr | Everything Pro + 56% savings |

---

## 30 Problems Across 10 Topics

| # | Difficulty | Topic | Problem |
|---|------------|-------|---------|
| E1.1 | Easy | ReAct Agent | The Infinite Loop Debug |
| E1.2 | Medium | ReAct Agent | The Confidence Calibration Problem |
| E1.3 | Hard | ReAct Agent | ReAct at Scale: The Context Window Bleed |
| T2.1 | Easy | Tool Use | The Ambiguous Tool Selection |
| T2.2 | Medium | Tool Use | Tool Chaining Gone Wrong |
| T2.3 | Hard | Tool Use | Designing a Tool Permission & Audit System |
| P3.1 | Easy | Prompt Eng. | The Persona Drift Problem |
| P3.2 | Medium | Prompt Eng. | The Instruction Conflict Resolution Engine |
| P3.3 | Hard | Prompt Eng. | System Prompt for Autonomous Financial Agent |
| M4.1 | Easy | Memory | The Memory Poisoning Bug |
| M4.2 | Medium | Memory | Designing a Three-Tier Memory Architecture |
| M4.3 | Hard | Memory | Memory Consistency in a Multi-Agent System |
| O5.1 | Easy | Multi-Agent | The Orchestrator Bottleneck |
| O5.2 | Medium | Multi-Agent | The Delegator-Specialist Coordination Problem |
| O5.3 | Hard | Multi-Agent | Designing a Self-Healing Multi-Agent Pipeline |
| EV6.1 | Easy | Evaluation | Building Your First Eval Suite |
| EV6.2 | Medium | Evaluation | The Regression You Didn't See Coming |
| EV6.3 | Hard | Evaluation | Observability Architecture for 10M Calls/Day |
| S7.1 | Easy | Safety | Prompt Injection in the Wild |
| S7.2 | Medium | Safety | Designing Graduated Response to Harmful Requests |
| S7.3 | Hard | Safety | Agentic Safety for a Fully Autonomous Agent |
| R8.1 | Easy | Scaling | The Thundering Herd on Agent Startup |
| R8.2 | Medium | Scaling | Cost Explosion: When an Agent Goes Rogue |
| R8.3 | Hard | Scaling | Designing for 99.99% Uptime |
| K9.1 | Easy | RAG | The Chunking Strategy That Killed Retrieval |
| K9.2 | Medium | RAG | RAG Hallucination: When the Agent Lies |
| K9.3 | Hard | RAG | Multi-Modal RAG for Manufacturing QC |
| W10.1 | Easy | Workflow | Choosing the Right Agent Pattern |
| W10.2 | Medium | Workflow | The Human-in-the-Loop That Nobody Uses |
| W10.3 | Hard | Workflow | Designing an Agent That Designs Agents |
