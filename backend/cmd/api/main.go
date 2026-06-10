package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	_ "net/http/pprof" // registers /debug/pprof/* on http.DefaultServeMux
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"
	"github.com/stripe/stripe-go/v76"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/internal/billing"
	"github.com/agentcode/backend/internal/interviews"
	"github.com/agentcode/backend/internal/leaderboard"
	"github.com/agentcode/backend/internal/problems"
	"github.com/agentcode/backend/internal/sandbox"
	"github.com/agentcode/backend/internal/submissions"
	"github.com/agentcode/backend/pkg/metrics"
	"github.com/agentcode/backend/internal/users"
	"github.com/agentcode/backend/pkg/claude"
	"github.com/agentcode/backend/pkg/config"
	"github.com/agentcode/backend/pkg/mail"
	"github.com/agentcode/backend/pkg/quota"
	sentryapp "github.com/agentcode/backend/pkg/sentry"
	"github.com/agentcode/backend/pkg/db"
	"github.com/agentcode/backend/pkg/middleware"
)

func main() {
	// Structured logging: JSON in production, text in development
	cfg := config.Load()

	// Configure Stripe SDK once at startup (stripe.Key is a package-level global).
	stripe.Key = cfg.StripeSecretKey

	// Sentry init runs BEFORE slog.SetDefault so the bridge can wrap the
	// final handler. Disabled in dev (no DSN) → no-op flush.
	flushSentry := sentryapp.Init(cfg.SentryDSN, cfg.Env, "")
	defer flushSentry()

	logLevel := slog.LevelInfo
	var handler slog.Handler
	if cfg.Env == "production" {
		handler = slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel})
	} else {
		handler = slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel})
	}
	// Wrap with Sentry bridge so slog.Error → Sentry without rewriting call
	// sites. No-op when Sentry isn't configured.
	if cfg.SentryDSN != "" {
		handler = sentryapp.SlogHandler(handler)
	}
	slog.SetDefault(slog.New(handler))

	// Database connections
	pool, err := db.NewPostgres(cfg)
	if err != nil {
		slog.Error("postgres connection failed", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	// Pre-warm the pgxpool by acquiring and releasing one connection.
	// Without this, the first real request pays a ~900ms cold-start penalty
	// (TCP handshake + TLS + auth to Supabase). Warmup runs synchronously so
	// the server is fully ready before accepting traffic.
	{
		warmCtx, warmCancel := context.WithTimeout(context.Background(), 10*time.Second)
		if pingErr := pool.Ping(warmCtx); pingErr != nil {
			slog.Warn("postgres pool warmup failed", "err", pingErr)
		} else {
			slog.Info("postgres pool warmed")
		}
		warmCancel()
	}

	rdb, err := db.NewRedis(cfg)
	if err != nil {
		slog.Error("redis connection failed", "err", err)
		os.Exit(1)
	}
	defer rdb.Close()

	// JWT manager. The previous-key registration is a no-op when the env var
	// is empty, so this safely supports both first-deploy and mid-rotation
	// states without conditional logic at the call site.
	jwtMgr, err := auth.NewJWTManager(cfg.JWTPrivateKey, cfg.JWTPublicKey)
	if err != nil {
		slog.Error("jwt manager init failed", "err", err)
		os.Exit(1)
	}
	if _, err := jwtMgr.WithPreviousKey(cfg.JWTPreviousPrivateKey, cfg.JWTPreviousPublicKey); err != nil {
		slog.Error("jwt previous key init failed", "err", err)
		os.Exit(1)
	}

	// Claude client
	// Per-user daily AND monthly token cap protects against runaway cost.
	// Same instance is exposed to the users handler so /users/me/usage can
	// report the current budget back to the UI for the "X of Y" meter.
	tokenCap := claude.NewTokenCap(rdb)

	// Transactional mail (welcome, verdict-ready, payment receipt). When
	// RESEND_API_KEY isn't set we fall back to a no-op mailer that logs the
	// would-have-been email at Info level — keeps dev environments quiet
	// and never blocks signup on missing third-party config.
	mailer := mail.NewResend(cfg.ResendAPIKey, cfg.ResendFrom)
	claudeClient := claude.NewClient(cfg).WithTokenCap(tokenCap)

	// Wire up auth
	oauthClient := auth.NewOAuthClient(cfg.GitHubClientID, cfg.GitHubClientSecret)
	googleClient := auth.NewGoogleOAuthClient()
	authSvc := auth.NewService(pool, rdb, jwtMgr, oauthClient, googleClient, cfg.ProEmails).WithMailer(mailer)
	authHandler := auth.NewHandler(cfg, authSvc)

	// Wire up problems
	problemsRepo := problems.NewRepository(pool)
	problemsSvc := problems.NewService(problemsRepo, rdb)
	problemsHandler := problems.NewHandler(problemsSvc)

	// quotaLimiter is the SINGLE source of truth for tier-aware usage counts
	// (interviews/month, submissions/day, submissions/month). Shared across
	// submissions, interviews, and users handlers so every consumer sees the
	// same Redis-backed counters. Declared early so dependent services pick
	// it up at init.
	quotaLimiter := quota.NewLimiter(rdb)

	// Wire up submissions
	submissionsRepo := submissions.NewRepository(pool)
	submissionsQueue := submissions.NewQueue(rdb)
	submissionsSvc := submissions.NewService(submissionsRepo, submissionsQueue, rdb, claudeClient, quotaLimiter)
	// resultBus holds the pod's single PSUBSCRIBE for submission results.
	// Every concurrent /events SSE client registers with it in-process instead
	// of opening its own Redis pub/sub connection. Started below alongside the
	// profile invalidation listener (shares listenerCtx for clean shutdown).
	resultBus := submissions.NewResultBus(rdb)
	submissionsHandler := submissions.NewHandler(submissionsSvc, rdb, resultBus)

	// Wire up sandbox
	e2bClient := sandbox.NewE2BClient(cfg)
	sandboxLimiter := sandbox.NewLimiter(rdb)
	sandboxSvc := sandbox.NewService(e2bClient, sandboxLimiter, pool)
	sandboxHandler := sandbox.NewHandler(sandboxSvc)

	// Wire up interviews
	interviewsRepo := interviews.NewRepository(pool)
	interviewsSvc := interviews.NewService(interviewsRepo, claudeClient, quotaLimiter).WithMailer(mailer)
	interviewsHandler := interviews.NewHandler(interviewsSvc)

	// Wire up leaderboard
	leaderboardSvc := leaderboard.NewService(pool, rdb)
	leaderboardHandler := leaderboard.NewHandler(leaderboardSvc)

	// Warm the leaderboard ZSET at startup so the first request hits Redis, not Postgres.
	// Runs in background — does not block server start.
	go func() {
		warmCtx, warmCancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer warmCancel()
		if err := leaderboardSvc.SyncToRedis(warmCtx); err != nil {
			slog.Warn("startup leaderboard warm failed", "err", err)
		}
	}()

	// Wire up users
	usersRepo := users.NewRepository(pool)
	usersSvc := users.NewService(usersRepo, rdb)
	usersHandler := users.NewHandler(usersSvc).WithTokenCap(tokenCap).WithQuota(quotaLimiter)

	// Cross-pod L1 cache invalidation listener.
	// Subscribes to Redis pub/sub and evicts stale profile entries from this
	// pod's in-process memProf cache whenever another pod calls InvalidateMe.
	// listenerCtx is cancelled on SIGINT/SIGTERM so the goroutine exits cleanly.
	listenerCtx, cancelListener := context.WithCancel(context.Background())
	go usersSvc.StartInvalidationListener(listenerCtx)
	go resultBus.Start(listenerCtx)

	// Wire up billing
	billingSvc := billing.NewService(pool)
	billingHandler := billing.NewHandler(cfg, billingSvc)

	// Router
	r := chi.NewRouter()
	r.Use(middleware.Recover)
	r.Use(middleware.Logger)
	r.Use(chimiddleware.RequestID)
	r.Use(middleware.CORS(cfg.AllowedOrigins))
	// Global body size cap — defense against memory exhaustion via large
	// uploads. Specific endpoints (Stripe webhook, sandbox/run, interview
	// /respond) apply tighter per-route caps below.
	r.Use(middleware.MaxBodySize(1 << 20)) // 1 MB
	// Prometheus middleware — runs after chi populates RouteContext so we
	// can read the matched pattern. Records request count + latency labelled
	// by route template, keeping label cardinality bounded.
	r.Use(metrics.HTTPMiddleware(func(req *http.Request) string {
		if rc := chi.RouteContext(req.Context()); rc != nil {
			return rc.RoutePattern()
		}
		return ""
	}))

	// Health endpoints intentionally bypass the Redis-backed rate limiter so
	// load-balancer / uptime-monitor probes never touch Redis. Probing /health
	// at 1 Hz against the limiter was costing ~86 K commands/day.
	// They are mounted via chi.Mux.Handle (not r.Get) so chi's "middleware
	// before routes" rule is preserved — Use() below still applies to all
	// chi-registered routes (/api/v1/*) but not to these direct Handles.
	healthOK := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	// Readiness probe — distinct from liveness. Returns 503 if a downstream
	// dependency the API can't function without is unreachable. Used by load
	// balancers / orchestrators (Fly.io, k8s) to decide whether to send
	// traffic. Liveness (/health, /livez) stays "process is alive" so we
	// don't get restart-looped during a transient Postgres blip.
	//
	// Short, independent timeouts: a slow check shouldn't make the probe
	// itself time out and trigger a false-negative cascade.
	readyz := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")

		type check struct {
			OK    bool   `json:"ok"`
			Error string `json:"error,omitempty"`
		}
		out := struct {
			Postgres check `json:"postgres"`
			Redis    check `json:"redis"`
		}{}

		pgCtx, pgCancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer pgCancel()
		if err := pool.Ping(pgCtx); err != nil {
			out.Postgres = check{OK: false, Error: err.Error()}
		} else {
			out.Postgres = check{OK: true}
		}

		rCtx, rCancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer rCancel()
		if err := rdb.Ping(rCtx).Err(); err != nil {
			out.Redis = check{OK: false, Error: err.Error()}
		} else {
			out.Redis = check{OK: true}
		}

		status := http.StatusOK
		if !out.Postgres.OK || !out.Redis.OK {
			status = http.StatusServiceUnavailable
		}
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(out)
	})

	// IP rate-limit applies to everything routed through chi below.
	r.Use(middleware.SlidingWindowRateLimit(rdb, middleware.IPKeyFn, 200, time.Minute))

	// Per-user key functions — defined here so they can close over authSvc without
	// creating a circular dependency between pkg/middleware and internal/auth.
	userKeyFn := func(r *http.Request) string {
		claims := auth.ClaimsFromCtx(r.Context())
		if claims == nil {
			return "anon:" + middleware.IPKeyFn(r)
		}
		return "user:" + claims.UserID
	}
	evalKeyFn := func(r *http.Request) string {
		claims := auth.ClaimsFromCtx(r.Context())
		if claims == nil {
			return "anon-eval:" + middleware.IPKeyFn(r)
		}
		return "eval:" + claims.UserID
	}

	// (Health endpoints registered above, before rate-limit middleware.)

	// Public routes
	r.Route("/api/v1", func(r chi.Router) {
		// Auth
		r.Post("/auth/github", authHandler.GitHubCallback)
		r.Post("/auth/github/token", authHandler.GitHubTokenCallback) // NextAuth server-side flow
		r.Post("/auth/google/token", authHandler.GoogleTokenCallback) // NextAuth Google provider
		r.Post("/auth/refresh", authHandler.Refresh)
		// DevLogin: route is NOT registered in production — double-fenced.
		// The handler also checks cfg.Env, but not registering the route means
		// it cannot be reached even if ENV is misconfigured on a production binary.
		if cfg.Env == "development" {
			r.Post("/auth/dev-login", authHandler.DevLogin)
		}

		// Stripe webhook — uses its own auth (signature verification)
		r.Post("/webhooks/stripe", billingHandler.Webhook)

		// Problems — public but optionally authenticated so Pro users get hints/solution
		r.With(authSvc.OptionalAuth).Get("/problems", problemsHandler.List)
		r.With(authSvc.OptionalAuth).Get("/problems/{slug}", problemsHandler.Get)

		// Public profiles — the username profile + its activity calendar are
		// both publicly viewable (matches /profile/[username] in the UI which
		// works for any user). Auth-required versions for "me" remain below.
		r.Get("/users/{username}", usersHandler.GetByUsername)
		r.Get("/users/{username}/calendar", usersHandler.GetCalendarByUsername)

		// Protected routes
		r.Group(func(r chi.Router) {
			r.Use(authSvc.RequireAuth)
			// Per-user rate limit (60/min free, we apply the same globally and rely on eval-specific limit)
			r.Use(middleware.SlidingWindowRateLimit(rdb, userKeyFn, 60, time.Minute))

			r.Delete("/auth/logout", authHandler.Logout)

			// Idempotency middleware — applied to expensive write routes so
			// network retries don't double-spend tokens / charges.
			// Scoped per-user via userKeyFn so one user can't replay another's key.
			idem := middleware.Idempotency(rdb, userKeyFn)

			// fail-closed=true: Redis outage must not bypass eval rate limiting.
			r.Post("/submissions",
				idem(middleware.SlidingWindowRateLimit(rdb, evalKeyFn, cfg.ClaudeRatePerUser, time.Minute, true)(
					http.HandlerFunc(submissionsHandler.Submit),
				)).ServeHTTP,
			)
			r.Get("/submissions/{id}", submissionsHandler.Get)
			r.Get("/submissions/{id}/events", submissionsHandler.Events)

			r.Get("/users/me", usersHandler.Me)
			r.Get("/users/me/usage", usersHandler.MyUsage)
			r.Get("/users/me/submissions", usersHandler.MySubmissions)
			r.Patch("/users/me/track", usersHandler.UpdateTrack)
			r.Get("/users/me/calendar", usersHandler.GetMyCalendar)
			// GDPR right to data portability — user downloads everything.
			r.Get("/users/me/export", usersHandler.ExportMe)
			// GDPR right to erasure: hard-deletes the account and all
			// cascading data. Idempotent.
			r.Delete("/users/me", usersHandler.DeleteMe)

			r.Get("/leaderboard", leaderboardHandler.Global)
			r.Get("/leaderboard/daily", leaderboardHandler.Daily)
			r.Get("/leaderboard/me", leaderboardHandler.Nearby)

			// Today's daily challenge problem (not the leaderboard)
			r.Get("/daily", leaderboardHandler.DailyChallenge)
			r.Get("/daily/leaderboard", leaderboardHandler.Daily)

			// Idempotent: client retries must not create duplicate Stripe sessions.
			r.With(idem).Post("/billing/checkout", billingHandler.Checkout)
			r.Post("/billing/portal", billingHandler.Portal)

			// Pro-only routes
			r.Group(func(r chi.Router) {
				r.Use(authSvc.RequirePro)
				// fail-closed=true: sandbox/interview are expensive — Redis outage
				// must not disable their per-user rate protection.
				r.Use(middleware.SlidingWindowRateLimit(rdb, userKeyFn, 300, time.Minute, true))

				r.Post("/sandbox/run", sandboxHandler.Run)

				// Idempotent: prevents creating duplicate interview sessions on
				// network retries (each one would reserve Pro-tier capacity).
				// 16KB body cap: a single interview turn is at most a few KB;
				// anything larger is abuse or a bug.
				smallBody := middleware.MaxBodySize(16 << 10) // 16 KB
				r.With(idem, smallBody).Post("/interviews/start", interviewsHandler.Start)
				r.With(smallBody).Post("/interviews/{id}/respond", interviewsHandler.Respond)
				r.With(smallBody).Post("/interviews/{id}/end", interviewsHandler.End)
				r.Get("/interviews/{id}", interviewsHandler.Get)
				r.Get("/interviews/{id}/transcript", interviewsHandler.Transcript)
			})
		})
	})

	// Outer mux: serves health probes directly (zero Redis touches) and
	// delegates everything else to the chi router. This avoids chi's
	// "middleware before routes" rule while still keeping /health and /livez
	// off the rate-limit + logger chains entirely.
	root := http.NewServeMux()
	root.Handle("/health", healthOK)
	root.Handle("/livez", healthOK)
	root.Handle("/readyz", readyz)
	// JWKS at the conventional well-known path so third-party validators
	// (gateways, edge functions, RLS policies) can discover keys without
	// configuration. Mounted on outer mux to skip per-IP rate limiting —
	// JWKS is meant to be cached aggressively and hit by automation.
	root.HandleFunc("/.well-known/jwks.json", authHandler.JWKS)
	root.Handle("/", r)

	srv := &http.Server{
		Addr:    ":" + cfg.Port,
		Handler: root,
		// ReadHeaderTimeout guards against Slowloris: attacker dribbles headers
		// byte-by-byte to hold connections open. Separate from ReadTimeout which
		// covers the full body read. (go.dev/doc effective_go — server timeouts)
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		// SSE endpoints stream for up to 5 min while the worker evaluates.
		// WriteTimeout must exceed the longest expected SSE stream.
		WriteTimeout:   7 * time.Minute,
		IdleTimeout:    120 * time.Second,
		MaxHeaderBytes: 16 << 10, // 16 KB
	}

	// Internal diagnostic server on localhost:6060 — pprof + Prometheus metrics.
	// Never exposed publicly; reachable via `fly ssh console` or Fly.io private
	// network. Prometheus scrape jobs run on the same private network.
	metrics.Register()
	go func() {
		diagMux := http.NewServeMux()
		diagMux.Handle("/metrics", metrics.Handler())
		// pprof routes are auto-registered on http.DefaultServeMux by the
		// blank import; forward them through.
		diagMux.Handle("/debug/", http.DefaultServeMux)
		diagSrv := &http.Server{
			Addr:              "localhost:6060",
			Handler:           diagMux,
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       30 * time.Second,
			WriteTimeout:      30 * time.Second,
		}
		slog.Info("diagnostic server starting", "addr", "localhost:6060", "endpoints", "/metrics /debug/pprof")
		if err := diagSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Warn("diag server stopped", "err", err)
		}
	}()

	// Graceful shutdown — signal.NotifyContext (Go 1.16+) is cleaner than
	// raw signal.Notify + channel; the cancel func IS the stop signal.
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		slog.Info("api server starting", "port", cfg.Port, "env", cfg.Env)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("server failed", "err", err)
			os.Exit(1)
		}
	}()

	<-quit
	cancelListener() // stop the pub/sub goroutine before draining HTTP
	slog.Info("shutting down server")

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := srv.Shutdown(ctx); err != nil {
		slog.Error("shutdown failed", "err", err)
	}
	slog.Info("server stopped")
}
