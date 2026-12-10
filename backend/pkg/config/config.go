package config

import (
	"fmt"
	"log/slog"
	"os"
	"strconv"

	"github.com/joho/godotenv"
)

type Config struct {
	Port string
	Env  string

	DatabaseURL    string
	DBMaxConns     int32
	DBMinConns     int32
	DBMaxIdleSecs  int32

	RedisURL string

	JWTPrivateKey string
	JWTPublicKey  string

	GitHubClientID     string
	GitHubClientSecret string

	GoogleClientID     string
	GoogleClientSecret string

	// Comma-separated email allowlist — any user signing in via OAuth with
	// one of these emails is auto-granted tier=pro. Useful for owners,
	// internal testers, and beta users. Empty = nobody auto-pro'd.
	ProEmails string

	ClaudeAPIKey        string
	ClaudeModel         string
	ClaudeMaxTokensEval int
	ClaudeRatePerUser   int

	E2BAPIKey          string
	E2BTemplateID      string
	E2BMaxRuntimeSecs  int
	E2BFreeRuntimeSecs int

	StripeSecretKey          string
	StripeWebhookSecret      string
	StripeProMonthlyPriceID  string
	StripeProAnnualPriceID   string

	FrontendURL     string
	AllowedOrigins  string

	WorkerConcurrency int
	ReadDatabaseURL   string

	// Resend mail — when both are set, we send real email via api.resend.com.
	// When either is empty, the mailer falls back to no-op (logs only).
	ResendAPIKey string
	ResendFrom   string

	// Previous JWT keypair for rotation grace. When set, tokens signed by
	// this key continue to verify until natural expiry. Set on day-of-rotation,
	// remove after one full TTL window has passed (≥15 min default).
	JWTPreviousPrivateKey string
	JWTPreviousPublicKey  string

	// Sentry DSN (server). Frontend has its own NEXT_PUBLIC_SENTRY_DSN.
	// Empty → Sentry disabled, errors only go to slog.
	SentryDSN string

	// Support email shown in nav + error pages.
	SupportEmail string
}

func Load() *Config {
	// Load .env file if present (dev mode). Silently ignored if not found.
	_ = godotenv.Load()

	// Warn loudly if raw PEM key files are sitting on disk next to the binary.
	// In production, keys must come only from env vars / secret manager — never files.
	// This does not block startup (keys might be legitimately present in local dev),
	// but makes the warning unavoidable in server logs.
	for _, pemFile := range []string{"private.pem", "public.pem"} {
		if _, err := os.Stat(pemFile); err == nil {
			slog.Warn("PEM key file found on disk — ensure it is gitignored and never deployed",
				"file", pemFile,
				"action", "load keys from JWT_PRIVATE_KEY / JWT_PUBLIC_KEY env vars instead",
			)
		}
	}

	cfg := &Config{
		Port: getEnv("PORT", "8080"),
		Env:  getEnv("ENV", "development"),

		DatabaseURL:   mustGetEnv("DATABASE_URL"),
		DBMaxConns:    getEnvInt32("DB_MAX_CONNS", 25),
		DBMinConns:    getEnvInt32("DB_MIN_CONNS", 5),
		DBMaxIdleSecs: getEnvInt32("DB_MAX_CONN_IDLE_SECS", 300),

		RedisURL: mustGetEnv("REDIS_URL"),

		JWTPrivateKey: mustGetEnv("JWT_PRIVATE_KEY"),
		JWTPublicKey:  mustGetEnv("JWT_PUBLIC_KEY"),

		GitHubClientID:     getEnv("GITHUB_CLIENT_ID", ""),
		GitHubClientSecret: getEnv("GITHUB_CLIENT_SECRET", ""),

		GoogleClientID:     getEnv("GOOGLE_CLIENT_ID", ""),
		GoogleClientSecret: getEnv("GOOGLE_CLIENT_SECRET", ""),
		ProEmails:          getEnv("PRO_EMAILS", ""),

		ClaudeAPIKey:        mustGetEnv("CLAUDE_API_KEY"),
		ClaudeModel:         getEnv("CLAUDE_MODEL", "claude-sonnet-4-6"),
		ClaudeMaxTokensEval: getEnvInt("CLAUDE_MAX_TOKENS_EVAL", 800),
		ClaudeRatePerUser:   getEnvInt("CLAUDE_RATE_PER_USER", 10),

		E2BAPIKey:          getEnv("E2B_API_KEY", ""),
		E2BTemplateID:      getEnv("E2B_TEMPLATE_ID", "code-interpreter-v1"),
		E2BMaxRuntimeSecs:  getEnvInt("E2B_MAX_RUNTIME_SECS", 600),
		E2BFreeRuntimeSecs: getEnvInt("E2B_FREE_RUNTIME_SECS", 120),

		StripeSecretKey:         getEnv("STRIPE_SECRET_KEY", ""),
		StripeWebhookSecret:     getEnv("STRIPE_WEBHOOK_SECRET", ""),
		StripeProMonthlyPriceID: getEnv("STRIPE_PRO_MONTHLY_PRICE_ID", ""),
		StripeProAnnualPriceID:  getEnv("STRIPE_PRO_ANNUAL_PRICE_ID", ""),

		FrontendURL:    getEnv("FRONTEND_URL", "http://localhost:3000"),
		AllowedOrigins: getEnv("ALLOWED_ORIGINS", "http://localhost:3000"),

		WorkerConcurrency: getEnvInt("WORKER_CONCURRENCY", 10),
		ReadDatabaseURL:   getEnv("READ_DATABASE_URL", ""),
		ResendAPIKey:      getEnv("RESEND_API_KEY", ""),
		ResendFrom:        getEnv("RESEND_FROM", "AgentCode <noreply@agentcode.io>"),
		JWTPreviousPrivateKey: getEnv("JWT_PREVIOUS_PRIVATE_KEY", ""),
		JWTPreviousPublicKey:  getEnv("JWT_PREVIOUS_PUBLIC_KEY", ""),
		SentryDSN:         getEnv("SENTRY_DSN", ""),
		SupportEmail:      getEnv("SUPPORT_EMAIL", "support@agentcode.io"),
	}

	// Production secrets enforcement — fail fast at boot rather than at the
	// first request. In dev/preview these are optional (you can run without
	// Stripe/E2B); in production they are required so we don't silently
	// accept un-signed webhooks or drop sandbox runs.
	if cfg.Env == "production" {
		var missing []string
		if cfg.StripeSecretKey == ""     { missing = append(missing, "STRIPE_SECRET_KEY") }
		if cfg.StripeWebhookSecret == "" { missing = append(missing, "STRIPE_WEBHOOK_SECRET") }
		if cfg.E2BAPIKey == ""           { missing = append(missing, "E2B_API_KEY") }
		if len(missing) > 0 {
			panic(fmt.Sprintf("production environment requires these secrets: %v", missing))
		}
	}

	return cfg
}

func mustGetEnv(key string) string {
	v := os.Getenv(key)
	if v == "" {
		panic(fmt.Sprintf("required environment variable %q is not set", key))
	}
	return v
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func getEnvInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		n, err := strconv.Atoi(v)
		if err == nil {
			return n
		}
	}
	return fallback
}

func getEnvInt32(key string, fallback int32) int32 {
	n, err := strconv.ParseInt(os.Getenv(key), 10, 32)
	if err != nil {
		return fallback
	}
	return int32(n)
}
