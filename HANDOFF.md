# AgentCode — Handoff Brief

## Stack
- **Backend:** Go 1.23, chi, pgxpool, Redis, Claude API (`claude-sonnet-4-6`), Fly.io
- **Frontend:** Next.js 14 App Router, TypeScript, Tailwind CSS vars, NextAuth (GitHub OAuth)
- **Infra:** Supabase (Postgres), Upstash (Redis), Vercel (frontend), Fly.io (api + worker)

---

## What Was Built (Complete)

### P0 — Production Readiness
- Custom 404 / 500 pages (`app/not-found.tsx`, `app/error.tsx`)
- CSRF protection on `/auth/refresh` (Origin/Referer header check)
- GDPR: `DELETE /api/v1/users/me` (cascade) + `GET /api/v1/users/me/export` (full JSON dump)
- Sentry scaffold (`lib/sentry.ts`) — optional, no build error when package absent
- GitHub Actions CI (`.github/workflows/ci.yml`) — go test/vet + tsc + next build
- Backup runbook (`docs/runbooks/db-backup-restore.md`)
- Production secrets enforcement in `pkg/config/config.go` (panics if missing in prod)
- Mail service scaffold (`pkg/mail/mail.go`) — `Mailer` interface + `noopMailer`
- `npm audit fix` — `next-auth` pinned back to `^4.24.11`, Excalidraw at `0.17.6`

### P2 — Growth Features
- Settings page (`app/settings/page.tsx`) — account info, data export, delete account with typed-username confirm
- Status page (`app/status/page.tsx`) — browser-side probes, auto-refresh 30s
- Feature flags (`lib/flags.ts`) — typed keys, env-var override `NEXT_PUBLIC_FF_*`, `useFlag()` hook
- Onboarding checklist (`components/onboarding/OnboardingChecklist.tsx`) — localStorage, 5 steps, dismissable
- Share verdict (`components/interview/ShareVerdict.tsx`) — X, LinkedIn, copy-link; flag-gated `referral-share`

### Interview Mode — Phase 1
- Stuck/Nudge button (practice mode only)
- Practice ↔ Interview mode toggle
- Live rubric coverage chips (keyword heuristic)
- Question depth indicator (Q1, Q2 of ~3…)
- End-confirm modal with nudge-count disclosure
- Excalidraw scratchpad overlay (`components/interview/Scratchpad.tsx`)

### Backend Nudge Wiring
- `TranscriptEntry.IsNudge bool` — recorded on transcript turns
- `StreamInterviewResponse(isNudge bool)` — mentor-mode system prompt when nudge
- `GenerateVerdict(nudgeCount int)` — -2pts/nudge, capped at -8, noted in verdict_reason
- `pkg/claude/client.go` — circuit breaker (`gobreaker`), `callBreaker` helper
- `pkg/middleware/idempotency.go` — X-Idempotency-Key replay cache (Redis, 24h TTL)
- `pkg/middleware/ratelimit.go` — sliding window (Lua script, atomic, no phantom slots)
- `pkg/metrics/metrics.go` — Prometheus counters/histograms, `/metrics` on port 6060

### Bug Fixed (This Session)
- **Interview SSE returning 500** — `statusRecorder` in `pkg/metrics/metrics.go` didn't
  implement `http.Flusher`. Added `Flush()` forwarding method. Backend rebuilt and running.

---

## Pending / Not Done

### P1 — Should Do Before Real Traffic
| Item | Notes |
|------|-------|
| Wire Resend into `pkg/mail` | Need `RESEND_API_KEY`. Currently noop. |
| Sentry actually installed | `npm install @sentry/nextjs` + DSN env var. Scaffold is ready, just not wired. |
| Dead-letter queue | Worker: failed jobs after 3 retries go to `queue:submissions:dead`. Needs DLQ handler + alert. |
| Stripe idempotency on webhook | Webhook handler should store processed event IDs (Redis) to survive Stripe replays. |

### Legal (Skipped Deliberately)
- Privacy Policy page
- Terms of Service page
- Cookie consent banner (GDPR)

### Nice-to-Have
- Excalidraw upgrade back to `^0.18.1` (was downgraded by `npm audit fix --force`)
- Separate `/api/v1/interviews/{id}/respond` from Pro-only gate into a per-user rate limit of its own (currently inherits the 300/min Pro group limit — fine for now)
- `Hijack()` compile-time assertion: `var _ http.Hijacker = (*headerObserver)(nil)` in a `_test.go`

---

## Key File Map

```
backend/
  cmd/api/main.go                     # entry point, wiring, routes
  internal/auth/handler.go            # GitHub OAuth, refresh, CSRF, DevLogin
  internal/interviews/handler.go      # Start / Respond (SSE) / End / Get
  internal/interviews/service.go      # business logic, nudge counting
  internal/interviews/repository.go   # TranscriptEntry.IsNudge, GetProblemContext
  internal/users/handler.go           # Me, ExportMe, DeleteMe
  internal/billing/handler.go         # Stripe webhook
  pkg/claude/interview.go             # StreamInterviewResponse, GenerateVerdict
  pkg/claude/client.go                # circuit breaker, callBreaker
  pkg/metrics/metrics.go              # ← Flush() fix was here
  pkg/middleware/recover.go           # headerObserver (Flusher, Hijacker)
  pkg/middleware/logger.go            # responseWriter (Flusher, Hijacker)
  pkg/middleware/idempotency.go       # recordingWriter (no Flusher — SSE routes must not use idem)
  pkg/middleware/ratelimit.go         # SlidingWindowRateLimit (Lua, fail-open/closed)

frontend/
  app/interview/[slug]/page.tsx       # full interview UI — nudge, mode toggle, scratchpad, rubric chips
  app/settings/page.tsx               # account settings, export, delete
  app/status/page.tsx                 # public health page
  lib/sse.ts                          # fetchSSE (try/finally cancel), connectSSE (throws)
  lib/flags.ts                        # useFlag(), flag() — feature flags
  lib/api.ts                          # typed fetch client
  components/interview/Scratchpad.tsx # Excalidraw dynamic import, ssr:false
  components/interview/VerdictCard.tsx
  components/interview/ShareVerdict.tsx
  components/onboarding/OnboardingChecklist.tsx
  components/ui/NavBar.tsx            # Settings link for authed users
```

---

## Running Locally

```bash
# Backend (already running, PID on :8080)
cd backend && go build -o /tmp/agentcode-api ./cmd/api
set -a && source .env && set +a && /tmp/agentcode-api

# Frontend
cd frontend && npm run dev   # :3000

# Health check
curl http://localhost:8080/health   # {"status":"ok"}
```

---

## Known Gotchas
- `idem` middleware uses `recordingWriter` which **has no `Flush()`** — never apply it to SSE routes (`/interviews/{id}/respond`, `/submissions/{id}/events`). Currently correct in `main.go` — keep it that way.
- Excalidraw `0.17.6` doesn't need a CSS import (bundled inline). Don't add `import '@excalidraw/excalidraw/index.css'`.
- `connectSSE` throws intentionally — always use `fetchSSE` for JWT-protected streams.
- Interview routes are **Pro-only** (`RequirePro` middleware). Free users get 402.
- `DevLogin` route only registers when `ENV=development` (double-fenced: route + handler check).
