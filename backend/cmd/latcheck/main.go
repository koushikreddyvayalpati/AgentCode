package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func avg(ts []time.Duration) time.Duration {
	var s time.Duration
	for _, t := range ts {
		s += t
	}
	return s / time.Duration(len(ts))
}

func main() {
	ctx := context.Background()

	// ── Redis ──────────────────────────────────────────────────────────────────
	opt, _ := redis.ParseURL(os.Getenv("REDIS_URL"))
	rdb := redis.NewClient(opt)
	defer rdb.Close()

	fmt.Println("\n=== Redis PING latency (10 calls) ===")
	var rp []time.Duration
	for i := 0; i < 10; i++ {
		t := time.Now()
		rdb.Ping(ctx)
		rp = append(rp, time.Since(t))
	}
	for i, t := range rp {
		fmt.Printf("  %2d: %v\n", i+1, t.Round(time.Millisecond))
	}
	fmt.Printf("  avg: %v\n", avg(rp).Round(time.Millisecond))

	fmt.Println("\n=== Redis GET (cache miss, 5 calls) ===")
	var rg []time.Duration
	for i := 0; i < 5; i++ {
		t := time.Now()
		rdb.Get(ctx, "bench:__miss__")
		rg = append(rg, time.Since(t))
	}
	fmt.Printf("  avg miss: %v\n", avg(rg).Round(time.Millisecond))

	// Check what cache keys actually exist
	fmt.Println("\n=== Redis cache keys present ===")
	keys, _ := rdb.Keys(ctx, "cache:*").Result()
	if len(keys) == 0 {
		fmt.Println("  ⚠️  NONE — cache is empty (all requests hitting Postgres cold)")
	} else {
		for _, k := range keys {
			ttl, _ := rdb.TTL(ctx, k).Result()
			fmt.Printf("  %s  TTL=%v\n", k, ttl.Round(time.Second))
		}
	}

	// ── Postgres ───────────────────────────────────────────────────────────────
	fmt.Println("\n=== Postgres query latency (5 runs each) ===")
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		fmt.Println("pg error:", err)
		return
	}
	defer pool.Close()

	type q struct {
		label, sql string
	}
	queries := []q{
		{"SELECT 1 (ping)", "SELECT 1"},
		{"problems list (no filter)", "SELECT id,slug,title,difficulty,category FROM problems LIMIT 50"},
		{"problems WHERE difficulty=easy", "SELECT id,slug,title,difficulty,category FROM problems WHERE difficulty='easy' LIMIT 50"},
		{"problem by slug", "SELECT id,slug,title,difficulty,description,eval_rubric,tier_required FROM problems WHERE slug='debug-react-loop'"},
		{"user_profile view", "SELECT * FROM user_profile WHERE username='benchuser123'"},
		{"leaderboard view top 100", "SELECT * FROM leaderboard LIMIT 100"},
		{"daily_leaderboard view", "SELECT * FROM daily_leaderboard LIMIT 50"},
		{"skill_scores for user", "SELECT * FROM skill_scores WHERE user_id='00000000-70d4-a6e7-1020-0819a59a192a'"},
		{"submissions list for user", "SELECT id,problem_id,status,score,created_at FROM submissions WHERE user_id='00000000-70d4-a6e7-1020-0819a59a192a' ORDER BY created_at DESC LIMIT 20"},
		{"nearby rank", "SELECT username,global_rank,total_score FROM users ORDER BY global_rank LIMIT 5"},
	}

	for _, qq := range queries {
		var ts []time.Duration
		for i := 0; i < 5; i++ {
			t := time.Now()
			rows, err := pool.Query(ctx, qq.sql)
			if err == nil {
				rows.Close()
			}
			ts = append(ts, time.Since(t))
		}
		a := avg(ts)
		flag := "🟢"
		if a > 20*time.Millisecond {
			flag = "🟡"
		}
		if a > 100*time.Millisecond {
			flag = "🟠"
		}
		if a > 300*time.Millisecond {
			flag = "🔴"
		}
		fmt.Printf("  %s %-42s avg=%-8v [%v %v %v %v %v]\n", flag, qq.label,
			a.Round(time.Millisecond),
			ts[0].Round(time.Millisecond), ts[1].Round(time.Millisecond),
			ts[2].Round(time.Millisecond), ts[3].Round(time.Millisecond),
			ts[4].Round(time.Millisecond))
	}
}
