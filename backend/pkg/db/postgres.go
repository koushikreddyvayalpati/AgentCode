package db

import (
	"context"
	"fmt"
	"time"

	"github.com/agentcode/backend/pkg/config"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func NewPostgres(cfg *config.Config) (*pgxpool.Pool, error) {
	return newPool(cfg.DatabaseURL, cfg.DBMaxConns, cfg.DBMinConns, cfg.DBMaxIdleSecs)
}

// NewReadPostgres returns a pool pointed at a read replica.
// Falls back to the primary if READ_DATABASE_URL is not configured.
func NewReadPostgres(cfg *config.Config) (*pgxpool.Pool, error) {
	url := cfg.ReadDatabaseURL
	if url == "" {
		url = cfg.DatabaseURL
	}
	// Read replica uses a smaller pool — most reads are served from Redis cache
	return newPool(url, cfg.DBMaxConns/2+1, 1, cfg.DBMaxIdleSecs)
}

func newPool(dsn string, maxConns, minConns, maxIdleSecs int32) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse postgres config: %w", err)
	}

	poolCfg.MaxConns = maxConns
	poolCfg.MinConns = minConns
	poolCfg.MaxConnIdleTime = time.Duration(maxIdleSecs) * time.Second
	// Supabase uses PgBouncer in transaction mode on port 6543.
	// Transaction mode does not support the PostgreSQL extended query protocol
	// (prepared statements). SimpleProtocol sends every query as a plain text
	// command, which PgBouncer can proxy correctly.
	poolCfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	// Do NOT set BeforeAcquire ping — it uses a round-trip on every acquire
	// and breaks PgBouncer transaction mode.

	pool, err := pgxpool.NewWithConfig(context.Background(), poolCfg)
	if err != nil {
		return nil, fmt.Errorf("create pgxpool: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := pool.Ping(ctx); err != nil {
		return nil, fmt.Errorf("postgres ping failed: %w", err)
	}

	return pool, nil
}
