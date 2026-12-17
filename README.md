# AgentCode

AgentCode is a full-stack interview practice project for applied AI engineers. It lets candidates practice debugging, building, and designing agents, then get rubric-based feedback or take a timed mock interview. The codebase demonstrates asynchronous job processing, streaming responses, and database-backed concurrency control.

**Stack** · Go and chi · Next.js and React · PostgreSQL · Redis · Claude API · Pyodide

[Browse the problem bank](AGENT_PROBLEMS.md) · [Read the submission tests](backend/internal/submissions/e2e_test.go) · [Explore the architecture decision](docs/adr/001-kubernetes-data-consistency.md)

## What a candidate does

1. Pick a problem such as an agent that loops indefinitely or loses important context.
2. Write a fix or explain the design. Browser Python exercises can run with simulated tools.
3. Submit the answer and receive a score, feedback by criterion, and suggestions for improvement.
4. In a mock interview, answer follow-up questions and resume an existing session after refreshing the page.

## How an evaluation gets back to the browser

```mermaid
flowchart LR
    UI["Next.js practice workspace"] -->|"Submit answer"| API["Go API"]
    API -->|"Create pending submission"| DB[("PostgreSQL")]
    API -->|"Enqueue evaluation"| Redis[("Redis")]
    Redis -->|"Move job to processing"| Worker["Go evaluation worker"]
    Worker -->|"Grade answer against rubric"| Model["Claude API"]
    Worker -->|"Commit score and feedback"| DB
    Worker -->|"Publish completion"| Redis
    Redis -->|"Notify result listener"| API
    DB -->|"Read committed result"| API
    API -->|"Stream result via SSE"| UI
```

## Engineering decisions worth reviewing

| Decision | What the implementation does |
|---|---|
| Make submission results recoverable | Persists each submission before evaluation. Redis wakes the SSE listener, and the listener checks PostgreSQL if it misses the notification. [Service](backend/internal/submissions/service.go) · [SSE handler](backend/internal/submissions/handler.go) |
| Recover interrupted queue work | Uses Redis `BLMOVE` to move a job into a per-worker processing list. The worker acknowledges it after processing, and a worker with the same identity can recover entries left on restart. [Queue](backend/internal/submissions/queue.go) · [Queue tests](backend/internal/submissions/queue_test.go) |
| Keep interview state consistent across requests | Uses an expiring PostgreSQL lease for each interview operation. The commit checks the lease token and expiry, so a stale request cannot append a turn after a newer operation takes over. [Interview repository](backend/internal/interviews/repository.go) |
| Verify score propagation through the real database | Integration tests use PostgreSQL, an in-process Redis test server, and a stub evaluator to check that scoring updates the submission and related progress records. [Integration tests](backend/internal/submissions/e2e_test.go) |

## Run the tests without API credentials

With the Go version in [go.mod](backend/go.mod) installed, run this from the repo root:

```sh
cd backend
go test -count=1 -short ./internal/submissions
```

The suite covers queue movement, acknowledgment, retry, recovery, and result notification. It starts an in-process Redis test server on loopback. For the PostgreSQL integration suite, use a disposable PostgreSQL 16 database with the app schema applied:

```sh
TEST_DATABASE_URL='postgres://USER:PASSWORD@localhost:5432/agentcode_test?sslmode=disable' \
  go test -count=1 -run '^TestE2E' -v ./internal/submissions
```

For frontend type checking, use Node.js 22 and run these commands from the repo root:

```sh
cd frontend
npm ci
npx tsc --noEmit
```

GitHub Actions defines backend build, vet, and race checks alongside frontend type checking and a production build. [CI workflow](.github/workflows/ci.yml)

## Scope and trade-offs

- **Scoring.** Claude grades the submitted answer against the problem rubric. Browser execution is a separate practice tool. Treat scores and interview verdicts as coaching feedback.
- **Queue durability.** PostgreSQL and Redis commit separately. A process failure between the database insert and queue write can leave a pending submission. A transactional outbox is one way to close that gap.
- **Local databases.** The migration directory includes a Supabase-specific lockdown script and an experimental partition migration. A fresh standalone PostgreSQL setup needs a reviewed migration sequence. [Architecture notes](docs/adr/001-kubernetes-data-consistency.md)

## Repository map

- [Frontend](frontend/) contains the practice workspace, interview flow, and profile UI.
- [Go API](backend/cmd/api/) exposes the app endpoints and streams results.
- [Evaluation worker](backend/cmd/worker/) processes submissions and runs scheduled jobs.
- [PostgreSQL migrations](backend/migrations/) define the schema, scoring triggers, and problem catalog.
