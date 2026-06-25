.PHONY: dev dev-db dev-db-stop test migrate seed build lint worker run-api run-worker setup precommit

# ── Full local setup (first time) ─────────────────────────────────────────────
setup:
	@echo "→ Starting Postgres + Redis via Docker Compose..."
	docker compose -f ../infra/docker/docker-compose.yml up -d postgres redis
	@echo "→ Waiting for Postgres to be healthy..."
	@until docker compose -f ../infra/docker/docker-compose.yml exec -T postgres pg_isready -U agentcode; do sleep 1; done
	@echo "→ Postgres is ready. Schema and seed are applied automatically via docker-entrypoint-initdb.d"
	@echo "✓ Database setup complete!"
	@echo ""
	@echo "Next steps:"
	@echo "  1. Fill in your API keys in backend/.env (Claude, GitHub OAuth)"
	@echo "  2. Run: make run-api   (in one terminal)"
	@echo "  3. Run: make run-worker (in another terminal)"
	@echo "  4. Run: cd ../frontend && npm run dev (in a third terminal)"

# ── Start only DB services (postgres + redis) ─────────────────────────────────
dev-db:
	docker compose -f ../infra/docker/docker-compose.yml up -d postgres redis

dev-db-stop:
	docker compose -f ../infra/docker/docker-compose.yml stop postgres redis

# ── Full stack via docker compose ─────────────────────────────────────────────
dev:
	docker compose -f ../infra/docker/docker-compose.yml up --build

# ── Database migrations (for existing DB, not fresh) ──────────────────────────
migrate:
	@set -a; source .env; set +a; psql $${DATABASE_URL} -f migrations/001_agentcode_schema.sql

# ── Production migration runner ───────────────────────────────────────────────
# Apply ALL .sql files in migrations/ in lexical order. The bash glob expands
# to nothing if migrations/ is empty, in which case psql is never invoked.
# Idempotent if the schema files use IF NOT EXISTS / ON CONFLICT (which our
# 001 schema does for tables, indexes, and inserts).
#
# Usage in deploy pipeline:
#   make migrate-prod DATABASE_URL=$$PROD_DATABASE_URL
migrate-prod:
	@if [ -z "$${DATABASE_URL}" ]; then echo "DATABASE_URL is required"; exit 1; fi
	@for f in migrations/*.sql; do \
		echo "→ applying $$f"; \
		psql "$${DATABASE_URL}" -v ON_ERROR_STOP=1 -f "$$f" || exit 1; \
	done
	@echo "✓ all migrations applied"

seed:
	@set -a; source .env; set +a; psql $${DATABASE_URL} -f migrations/002_seed_problems.sql

# ── Manual DB reset (drops all and re-applies) ────────────────────────────────
db-reset:
	docker compose -f ../infra/docker/docker-compose.yml stop postgres
	docker compose -f ../infra/docker/docker-compose.yml rm -f postgres
	docker volume rm $$(docker volume ls -q | grep postgres_data) 2>/dev/null || true
	docker compose -f ../infra/docker/docker-compose.yml up -d postgres redis
	@until docker compose -f ../infra/docker/docker-compose.yml exec -T postgres pg_isready -U agentcode; do sleep 1; done
	@echo "✓ DB reset complete — fresh schema + seed applied"

# ── Build binaries ─────────────────────────────────────────────────────────────
build:
	@mkdir -p bin
	CGO_ENABLED=0 GOOS=linux go build -ldflags="-w -s" -o bin/api ./cmd/api
	CGO_ENABLED=0 GOOS=linux go build -ldflags="-w -s" -o bin/worker ./cmd/worker

# ── Build for current OS (mac) ────────────────────────────────────────────────
build-local:
	@mkdir -p bin
	go build -o bin/api ./cmd/api
	go build -o bin/worker ./cmd/worker

# ── Tests ──────────────────────────────────────────────────────────────────────
# Default test target stays "fast" — it does NOT touch Postgres or any
# external service. Used by `make precommit` and CI on every push. The
# E2E suite is gated by TEST_DATABASE_URL so this target safely skips it
# when unset (the `-short` flag also forces the skip explicitly).
test:
	go test ./... -race -timeout 60s -short

test-verbose:
	go test ./... -race -timeout 60s -v -short

# E2E (integration) suite — exercises the full critical path against a real
# Postgres so the trigger cascade (user_problem_stats / skill_scores /
# users.total_score / streaks) is actually verified, not mocked.
#
# Required env:
#   TEST_DATABASE_URL=postgres://...   a DB with migrations 001..NNN applied.
#                                     SAFE on dev DB: tests insert + DELETE
#                                     their own rows via t.Cleanup. Use a
#                                     dedicated test DB in CI to be safe.
#
# Why a separate target instead of folding into `test`:
#   - Needs a real PG, which not every dev / contributor has running.
#   - Slower (~3-5s vs ~2s for the fast tests); we keep precommit snappy.
#   - Failures here are usually a "DB schema regressed" signal, which
#     deserves a distinct CI job for clearer ownership.
test-e2e:
	@if [ -z "$$TEST_DATABASE_URL" ]; then \
		echo "ERROR: TEST_DATABASE_URL is not set. Point it at a Postgres with migrations applied."; \
		exit 1; \
	fi
	go test ./internal/submissions/... -race -timeout 120s -run 'TestE2E' -v

# ── Lint ───────────────────────────────────────────────────────────────────────
lint:
	golangci-lint run ./...

# ── Run locally (reads from .env, DB must be running) ─────────────────────────
run-api:
	@set -a; source .env; set +a; go run ./cmd/api

run-worker:
	@set -a; source .env; set +a; go run ./cmd/worker

# ── precommit: same checks as CI, in the same order, fast ────────────────────
# Runs locally before pushing so CI failures don't waste a minute of
# round-trip. Targets ≤30s on a warm cache. Hooked into git via
# scripts/install-hooks.sh which sets core.hooksPath=.githooks.
precommit:
	@echo "→ go vet ./..."
	@go vet ./...
	@echo "→ go build ./..."
	@go build ./...
	@echo "→ go test -short -race ./..."
	@go test -short -race -count=1 -timeout 60s ./...
	@echo "✓ precommit checks passed"
