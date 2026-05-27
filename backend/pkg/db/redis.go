package db

import (
	"context"
	"crypto/tls"
	"fmt"
	"log/slog"
	"time"

	"github.com/agentcode/backend/pkg/config"
	"github.com/redis/go-redis/v9"
)

func NewRedis(cfg *config.Config) (*redis.Client, error) {
	opts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		return nil, fmt.Errorf("parse redis url: %w", err)
	}

	// Connection pool tuning.
	// PoolSize: each API pod needs headroom for bursty parallelism. 20 saturates a
	// Redis instance without exhausting its connection limit.
	// MinIdleConns: keep warm connections to eliminate per-request dial latency.
	// ConnMaxIdleTime: just under Upstash's 30s idle-drop threshold so connections
	//   are refreshed proactively rather than failing mid-request — eliminates the
	//   HELLO churn (constant TLS re-handshakes) that bloats command counts.
	// PoolTimeout: fail fast if all pool slots are in use — better than blocking forever.
	// Pool sizing — tuned per environment.
	// Dev (Upstash free tier, 500k commands/day limit):
	//   PoolSize=5, MinIdleConns=1 — each idle conn fires HELLO+CLIENT+PING every
	//   25s; 5 conns × ~3 cmds × 3,456 reconnects/day = ~52k commands wasted on
	//   keepalives alone. Drop to 1 idle conn = ~10k/day.
	// Production (co-located Upstash, no free-tier limit):
	//   PoolSize=20, MinIdleConns=5 — maximise throughput, RTT is ~2-5ms.
	if cfg.Env == "production" {
		opts.PoolSize = 20
		opts.MinIdleConns = 5
	} else {
		opts.PoolSize = 5
		opts.MinIdleConns = 1
	}
	opts.ConnMaxIdleTime = 25 * time.Second
	opts.PoolTimeout = 2 * time.Second

	// ReadTimeout MUST exceed the BRPOP block duration used by the worker (30 s).
	// The default go-redis ReadTimeout is 3 s, which causes spurious "i/o timeout"
	// errors on every BRPOP poll cycle. 35 s gives comfortable headroom over 30 s BRPOP.
	opts.ReadTimeout = 35 * time.Second
	opts.WriteTimeout = 3 * time.Second
	opts.DialTimeout = 5 * time.Second

	// Security: warn loudly in production if TLS is not configured.
	// Session tokens and eval results transit Redis — plaintext is not acceptable
	// in production. Upstash and Redis Cloud both provide TLS URLs (rediss://).
	if cfg.Env == "production" && opts.TLSConfig == nil {
		slog.Warn("Redis TLS is NOT configured — session tokens transit in plaintext; use a rediss:// URL in production")
		// Force TLS even if the URL scheme was redis:// — better than no encryption.
		opts.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	}

	rdb := redis.NewClient(opts)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := rdb.Ping(ctx).Err(); err != nil {
		return nil, fmt.Errorf("redis ping failed: %w", err)
	}

	return rdb, nil
}
