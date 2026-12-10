package leaderboard

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/agentcode/backend/pkg/cache"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"golang.org/x/sync/singleflight"
)

// localCacheTTL is how long a leaderboard page is served from in-process memory
// before re-fetching from Redis. Short enough to feel real-time, long enough
// to absorb traffic bursts without crossing the network on every request.
//
// At 5s TTL, a single API replica handling 1000 req/s makes only 1 Redis call
// every 5s for the same page = 0.2 cmd/sec. Without it, every request crosses
// the WAN to us-east-1 (~80 ms RTT) — turning a <1 ms hot path into 160 ms.
const localCacheTTL = 5 * time.Second

type LeaderboardEntry struct {
	Rank           int    `json:"rank"`
	Username       string `json:"username"`
	AvatarURL      string `json:"avatar_url"`
	Tier           string `json:"tier"`
	TotalScore     int    `json:"total_score"`
	ProblemsSolved int    `json:"problems_solved"`
	StreakDays     int    `json:"streak_days"`
}

type DailyEntry struct {
	Rank        int    `json:"rank"`
	Score       int    `json:"score"`
	Username    string `json:"username"`
	AvatarURL   string `json:"avatar_url"`
	Tier        string `json:"tier"`
	SubmittedAt string `json:"submitted_at"`
}

// DailyChallenge holds today's featured problem metadata.
type DailyChallenge struct {
	ID            string  `json:"id"`
	ProblemID     string  `json:"problem_id"`
	ChallengeDate string  `json:"challenge_date"`
	Participants  int     `json:"participants"`
	AvgScore      float64 `json:"avg_score"`
	Problem       struct {
		ID         string `json:"id"`
		Slug       string `json:"slug"`
		Title      string `json:"title"`
		Difficulty string `json:"difficulty"`
		Category   string `json:"category"`
	} `json:"problem"`
}

type NearbyRank struct {
	Me    LeaderboardEntry   `json:"me"`
	Above []LeaderboardEntry `json:"above"`
	Below []LeaderboardEntry `json:"below"`
}

// localCacheEntry is a short-lived page shared within an API replica.
type localCacheEntry struct {
	data      []LeaderboardEntry
	expiresAt time.Time
}

type Service struct {
	db  *pgxpool.Pool
	rdb *redis.Client

	// localCache fronts Redis for hot leaderboard pages. Reads at the API edge
	// usually come from this map (sub-millisecond, zero network). Redis is
	// consulted only when the local entry is missing or expired.
	localCacheMu sync.RWMutex
	localCache   map[string]localCacheEntry
	pageLoads    singleflight.Group
}

func NewService(db *pgxpool.Pool, rdb *redis.Client) *Service {
	return &Service{
		db:         db,
		rdb:        rdb,
		localCache: make(map[string]localCacheEntry),
	}
}

// getLocal returns (entries, true) when a non-expired entry exists — including
// an empty slice. The bool distinguishes "cached empty list" from "not cached".
// Previously returning nil for both caused empty results to bypass L1 on every
// request, meaning an empty leaderboard always hit Redis (246ms) instead of L1 (<1ms).
func (s *Service) getLocal(key string) ([]LeaderboardEntry, bool) {
	s.localCacheMu.RLock()
	e, ok := s.localCache[key]
	s.localCacheMu.RUnlock()
	if !ok || time.Now().After(e.expiresAt) {
		return nil, false
	}
	return e.data, true
}

// setLocal stores a page with a fixed TTL. Replaces any prior entry.
func (s *Service) setLocal(key string, entries []LeaderboardEntry) {
	s.localCacheMu.Lock()
	if len(s.localCache) >= 128 {
		clear(s.localCache)
	}
	s.localCache[key] = localCacheEntry{
		data:      entries,
		expiresAt: time.Now().Add(localCacheTTL),
	}
	s.localCacheMu.Unlock()
}

const maxLeaderboardOffset = 10_000

const rankFields = `global_rank, username, COALESCE(avatar_url, ''), tier, total_score, problems_solved, streak_days`

func readRankEntries(rows pgx.Rows) ([]LeaderboardEntry, error) {
	defer rows.Close()
	entries := []LeaderboardEntry{}
	for rows.Next() {
		var e LeaderboardEntry
		if err := rows.Scan(&e.Rank, &e.Username, &e.AvatarURL, &e.Tier, &e.TotalScore, &e.ProblemsSolved, &e.StreakDays); err != nil {
			return nil, fmt.Errorf("scan rank: %w", err)
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// The rank stored by PostgreSQL is the same rank shown by profiles and nearby.
// Redis caches requested pages, with no per-user mirror to refresh or hydrate.
func (s *Service) GetGlobal(ctx context.Context, limit, offset int) ([]LeaderboardEntry, error) {
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	offset = min(max(0, offset), maxLeaderboardOffset)
	localKey := fmt.Sprintf("global:%d:%d", limit, offset)
	if entries, ok := s.getLocal(localKey); ok {
		return entries, nil
	}

	ch := s.pageLoads.DoChan(localKey, func() (any, error) {
		if entries, ok := s.getLocal(localKey); ok {
			return entries, nil
		}
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		ver := cache.LeaderboardVersion(ctx, s.rdb)
		key := fmt.Sprintf("cache:leaderboard:page:v2:%s:%d:%d", ver, limit, offset)
		if b, err := s.rdb.Get(ctx, key).Bytes(); err == nil {
			var entries []LeaderboardEntry
			if json.Unmarshal(b, &entries) == nil && entries != nil {
				s.setLocal(localKey, entries)
				return entries, nil
			}
		}
		rows, err := s.db.Query(ctx, `SELECT `+rankFields+`
			FROM users WHERE global_rank > 0 ORDER BY global_rank LIMIT $1 OFFSET $2`, limit, offset)
		if err != nil {
			return nil, fmt.Errorf("query leaderboard: %w", err)
		}
		entries, err := readRankEntries(rows)
		if err != nil {
			return nil, err
		}
		if b, marshalErr := json.Marshal(entries); marshalErr == nil {
			_ = s.rdb.Set(ctx, key, b, time.Minute).Err()
		}
		s.setLocal(localKey, entries)
		return entries, nil
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case result := <-ch:
		if result.Err != nil {
			return nil, result.Err
		}
		return result.Val.([]LeaderboardEntry), nil
	}
}

func (s *Service) GetDaily(ctx context.Context) ([]DailyEntry, error) {
	rows, err := s.db.Query(ctx, `
		SELECT rank, score, username, COALESCE(avatar_url, ''), tier, submitted_at
		FROM daily_leaderboard
		WHERE challenge_date = CURRENT_DATE
		LIMIT 100
	`)
	if err != nil {
		return nil, fmt.Errorf("query daily leaderboard: %w", err)
	}
	defer rows.Close()

	var entries []DailyEntry
	for rows.Next() {
		var e DailyEntry
		var submittedAt time.Time
		if err := rows.Scan(&e.Rank, &e.Score, &e.Username, &e.AvatarURL, &e.Tier, &submittedAt); err != nil {
			return nil, fmt.Errorf("scan daily entry: %w", err)
		}
		e.SubmittedAt = submittedAt.Format(time.RFC3339)
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// GetDailyProblem returns today's featured challenge problem (not the leaderboard).
func (s *Service) GetDailyProblem(ctx context.Context) (*DailyChallenge, error) {
	today := time.Now().UTC().Format("2006-01-02")
	cacheKey := "cache:daily:" + today

	if cached, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var dc DailyChallenge
		if json.Unmarshal(cached, &dc) == nil {
			return &dc, nil
		}
	}

	// Fast-path negative cache: skip DB entirely when we know today has no challenge.
	const negCacheKey = "cache:daily:notfound"
	if s.rdb.Exists(ctx, negCacheKey).Val() > 0 {
		return nil, fmt.Errorf("get daily problem: no rows in result set")
	}
	var dc DailyChallenge
	err := s.db.QueryRow(ctx, `
		SELECT
			dc.id, dc.problem_id, dc.challenge_date::text, dc.participants, dc.avg_score,
			p.id, p.slug, p.title, p.difficulty, p.category
		FROM daily_challenges dc
		JOIN problems p ON p.id = dc.problem_id
		WHERE dc.challenge_date = CURRENT_DATE
	`).Scan(
		&dc.ID, &dc.ProblemID, &dc.ChallengeDate, &dc.Participants, &dc.AvgScore,
		&dc.Problem.ID, &dc.Problem.Slug, &dc.Problem.Title, &dc.Problem.Difficulty, &dc.Problem.Category,
	)
	if err != nil {
		// Negative-cache the miss for 60 s so repeated 404s skip the DB query.
		// TTL is short so a newly inserted daily challenge becomes visible quickly.
		s.rdb.Set(ctx, negCacheKey, "1", 60*time.Second)
		return nil, fmt.Errorf("get daily problem: %w", err)
	}
	// Clear negative cache in case a challenge was just inserted.
	s.rdb.Del(ctx, negCacheKey)

	if b, err := json.Marshal(dc); err == nil {
		s.rdb.Set(ctx, cacheKey, b, 24*time.Hour)
	}
	return &dc, nil
}

// A single statement gets the current user and two neighbors on either side.
// The bounded index probes handle gaps left by deleted accounts.
func (s *Service) GetNearby(ctx context.Context, userID string) (*NearbyRank, error) {
	ver := cache.LeaderboardVersion(ctx, s.rdb)
	key := "cache:leaderboard:nearby:v2:" + ver + ":" + userID
	if b, err := s.rdb.Get(ctx, key).Bytes(); err == nil {
		var result NearbyRank
		if json.Unmarshal(b, &result) == nil {
			return &result, nil
		}
	}

	rows, err := s.db.Query(ctx, `WITH me AS MATERIALIZED (SELECT * FROM users WHERE id = $1),
		above AS (
			SELECT u.* FROM me CROSS JOIN LATERAL (
				SELECT * FROM users WHERE global_rank > 0 AND global_rank < me.global_rank
				ORDER BY global_rank DESC LIMIT 2
			) u
		), below AS (
			SELECT u.* FROM me CROSS JOIN LATERAL (
				SELECT * FROM users WHERE global_rank > 0 AND global_rank > me.global_rank AND me.global_rank > 0
				ORDER BY global_rank LIMIT 2
			) u
		)
		SELECT `+rankFields+`, true FROM me
		UNION ALL SELECT `+rankFields+`, false FROM above
		UNION ALL SELECT `+rankFields+`, false FROM below
		ORDER BY global_rank`, userID)
	if err != nil {
		return nil, fmt.Errorf("get nearby ranks: %w", err)
	}
	defer rows.Close()
	result := &NearbyRank{Above: []LeaderboardEntry{}, Below: []LeaderboardEntry{}}
	var neighbors []LeaderboardEntry
	for rows.Next() {
		var e LeaderboardEntry
		var own bool
		if err := rows.Scan(&e.Rank, &e.Username, &e.AvatarURL, &e.Tier, &e.TotalScore, &e.ProblemsSolved, &e.StreakDays, &own); err != nil {
			return nil, fmt.Errorf("scan nearby rank: %w", err)
		}
		if own {
			result.Me = e
		} else {
			neighbors = append(neighbors, e)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if result.Me.Username == "" {
		return nil, pgx.ErrNoRows
	}
	for _, neighbor := range neighbors {
		if neighbor.Rank < result.Me.Rank {
			result.Above = append(result.Above, neighbor)
		} else {
			result.Below = append(result.Below, neighbor)
		}
	}
	if b, err := json.Marshal(result); err == nil {
		_ = s.rdb.Set(ctx, key, b, 30*time.Second).Err()
	}
	return result, nil
}

// EnsureTodaysDailyChallenge picks a random non-archived problem and inserts
// a daily_challenges row for today (UTC) if one doesn't already exist. Safe
// to call repeatedly — ON CONFLICT keeps the existing row.
//
// Selection strategy: prefer problems with `featured = false` and lower
// `attempt_count` so popular problems don't dominate the rotation. Falls
// back to any active problem if none matches the preference filter.
//
// Idempotent at the date level — racing workers can call this at midnight
// and only one row will exist.
func (s *Service) EnsureTodaysDailyChallenge(ctx context.Context) error {
	// Pick a problem. We use ORDER BY random() + LIMIT 1 — fine at MVP scale
	// (problems table is tiny), simpler than maintaining a rotation queue.
	// Filter to active + daily-eligible problems only.
	var problemID string
	err := s.db.QueryRow(ctx, `
		SELECT id FROM problems
		WHERE is_active = true AND is_daily_eligible = true
		ORDER BY random()
		LIMIT 1
	`).Scan(&problemID)
	if err != nil {
		return fmt.Errorf("pick daily challenge problem: %w", err)
	}

	_, err = s.db.Exec(ctx, `
		INSERT INTO daily_challenges (problem_id, challenge_date)
		VALUES ($1, CURRENT_DATE)
		ON CONFLICT (challenge_date) DO NOTHING
	`, problemID)
	if err != nil {
		return fmt.Errorf("insert daily challenge: %w", err)
	}

	// Clear any cached /api/v1/daily response so the new challenge is
	// visible immediately, not after the 24h cache TTL.
	if err := s.rdb.Del(ctx, "cache:daily:"+time.Now().UTC().Format("2006-01-02")).Err(); err != nil {
		// Non-fatal; cache will expire on its own.
		slog.Warn("invalidate daily cache failed", "err", err)
	}
	return nil
}

// RecalculateRanks updates the PostgreSQL snapshot and invalidates Redis pages
// only after the ranking statement commits.
func (s *Service) RecalculateRanks(ctx context.Context) error {
	if _, err := s.db.Exec(ctx, `SELECT recalculate_global_ranks()`); err != nil {
		return fmt.Errorf("recalculate global ranks: %w", err)
	}
	if err := cache.BumpLeaderboardVersion(ctx, s.rdb); err != nil {
		slog.Warn("rank cache invalidation failed", "err", err)
	}
	return nil
}
