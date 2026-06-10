package leaderboard

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/agentcode/backend/pkg/cache"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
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

// profilesHashKey holds all cached user profiles in a single Redis hash, keyed
// by user ID. Using one hash instead of N keys (the previous "user:profile:{id}"
// pattern) replaces N×SET + N×EXPIRE per leaderboard sync with N×HSET + 1×EXPIRE,
// roughly halving the per-sync Redis command count and eliminating EXPIRE churn.
const profilesHashKey = "user:profiles"

// CachedProfile is stored as a hash field on profilesHashKey.
// It carries the fields needed to hydrate LeaderboardEntry from a ZSET lookup.
type CachedProfile struct {
	ID             string `json:"id"`
	Username       string `json:"username"`
	AvatarURL      string `json:"avatar_url"`
	Tier           string `json:"tier"`
	ProblemsSolved int    `json:"problems_solved"`
	StreakDays     int    `json:"streak_days"`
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

// localCacheEntry is one slot in the in-process LRU. A small RWMutex-guarded
// map is sufficient — leaderboard pagination is bounded (limit ≤ 100, a few
// offsets), so the map never holds more than a handful of entries.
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
	s.localCache[key] = localCacheEntry{
		data:      entries,
		expiresAt: time.Now().Add(localCacheTTL),
	}
	s.localCacheMu.Unlock()
}

// getCachedProfileBatch fetches profiles for multiple user IDs in one Redis MGET.
// For any miss it falls back to a single DB query (IN clause), caches results.
// This replaces the previous per-user getCachedProfile loop — at 100-entry leaderboard
// pages the old pattern issued 100 sequential Redis round-trips; MGET is 1.
func (s *Service) getCachedProfileBatch(ctx context.Context, userIDs []string) (map[string]*CachedProfile, error) {
	if len(userIDs) == 0 {
		return nil, nil
	}

	// Single HMGET against the profiles hash — replaces N-key MGET for slightly
	// better Redis-side memory locality and avoids polluting the keyspace with
	// thousands of "user:profile:{id}" entries.
	vals, err := s.rdb.HMGet(ctx, profilesHashKey, userIDs...).Result()
	profiles := make(map[string]*CachedProfile, len(userIDs))
	var missIDs []string

	if err == nil {
		for i, v := range vals {
			if s, ok := v.(string); ok && s != "" {
				var p CachedProfile
				if json.Unmarshal([]byte(s), &p) == nil {
					profiles[userIDs[i]] = &p
					continue
				}
			}
			missIDs = append(missIDs, userIDs[i])
		}
	} else {
		// Redis unavailable — fall back to DB for all IDs.
		// Log so Redis degradation is visible before it cascades to DB overload.
		slog.Warn("leaderboard: Redis MGET failed, falling back to DB", "err", err, "user_count", len(userIDs))
		missIDs = userIDs
	}

	if len(missIDs) == 0 {
		return profiles, nil
	}

	// Build parameterised IN clause for DB fallback
	placeholders := make([]string, len(missIDs))
	args := make([]any, len(missIDs))
	for i, id := range missIDs {
		placeholders[i] = fmt.Sprintf("$%d", i+1)
		args[i] = id
	}
	query := fmt.Sprintf(`
		SELECT id, username, avatar_url, tier, problems_solved, streak_days
		FROM users WHERE id IN (%s)
	`, joinStrings(placeholders, ","))

	rows, qErr := s.db.Query(ctx, query, args...)
	if qErr != nil {
		return profiles, nil // return whatever we got from cache; don't fail the whole page
	}
	defer rows.Close()

	pipe := s.rdb.Pipeline()
	for rows.Next() {
		var p CachedProfile
		if rows.Scan(&p.ID, &p.Username, &p.AvatarURL, &p.Tier, &p.ProblemsSolved, &p.StreakDays) == nil {
			profiles[p.ID] = &p
			if b, mErr := json.Marshal(p); mErr == nil {
				pipe.HSet(ctx, profilesHashKey, p.ID, b)
			}
		}
	}
	// Single TTL refresh on the hash — replaces N per-key EXPIREs.
	pipe.Expire(ctx, profilesHashKey, 15*time.Minute)
	if _, err := pipe.Exec(ctx); err != nil {
		// Non-fatal: cache write failure means next request hits DB instead.
		// Log at Warn so Redis degradation is visible before it cascades to DB overload.
		slog.Warn("leaderboard profile cache write failed", "err", err)
	}
	return profiles, nil
}

func joinStrings(ss []string, sep string) string {
	result := ""
	for i, s := range ss {
		if i > 0 {
			result += sep
		}
		result += s
	}
	return result
}

// getCachedProfile — kept for single-user lookups (GetNearby "me" row, etc.)
func (s *Service) getCachedProfile(ctx context.Context, userID string) (*CachedProfile, error) {
	m, err := s.getCachedProfileBatch(ctx, []string{userID})
	if err != nil || m[userID] == nil {
		return nil, fmt.Errorf("profile not found for %s", userID)
	}
	return m[userID], nil
}

// maxLeaderboardOffset caps pagination depth. Unbounded offsets would let
// arbitrary query params (a) inflate the L1 cache map without limit and
// (b) force deep ZSET range reads — O(log N + offset + limit) each.
// No legitimate client pages past the top 10k.
const maxLeaderboardOffset = 10_000

// GetGlobal returns the global leaderboard. Reads from Redis ZSET for O(log N + limit)
// performance, falls back to Postgres view if ZSET is empty.
func (s *Service) GetGlobal(ctx context.Context, limit, offset int) ([]LeaderboardEntry, error) {
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}
	if offset > maxLeaderboardOffset {
		offset = maxLeaderboardOffset
	}

	// L1 key is version-less: after an invalidation, other pods serve at most
	// localCacheTTL (5s) of staleness — the same bound the design always had.
	localKey := fmt.Sprintf("cache:leaderboard:global:%d:%d", limit, offset)

	// L1: in-process cache (5s TTL). Sub-ms, zero network.
	// 99% of polls hit this layer at typical traffic.
	if entries, ok := s.getLocal(localKey); ok {
		return entries, nil
	}

	// L2 key embeds the invalidation version: a single INCR orphans every
	// cached page (they age out via TTL) instead of a Redis-blocking KEYS scan.
	// The version GET only runs on L1 miss — once per 5s per page per pod.
	ver := cache.LeaderboardVersion(ctx, s.rdb)
	cacheKey := fmt.Sprintf("cache:leaderboard:global:v%s:%d:%d", ver, limit, offset)

	// L2: Redis cache (5min TTL). One WAN round-trip.
	if cached, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var entries []LeaderboardEntry
		if json.Unmarshal(cached, &entries) == nil {
			s.setLocal(localKey, entries)
			return entries, nil
		}
	}

	// Try Redis ZSET — O(log N + limit), target <10ms
	start := int64(offset)
	stop := int64(offset + limit - 1)
	results, zErr := s.rdb.ZRevRangeWithScores(ctx, "leaderboard:global", start, stop).Result()
	if zErr == nil && len(results) > 0 {
		// Collect all user IDs, then batch-fetch profiles in one MGET
		userIDs := make([]string, 0, len(results))
		scores := make(map[string]float64, len(results))
		for _, z := range results {
			if id, ok := z.Member.(string); ok {
				userIDs = append(userIDs, id)
				scores[id] = z.Score
			}
		}
		profiles, _ := s.getCachedProfileBatch(ctx, userIDs)

		entries := make([]LeaderboardEntry, 0, len(userIDs))
		for i, id := range userIDs {
			p, ok := profiles[id]
			if !ok {
				continue
			}
			entries = append(entries, LeaderboardEntry{
				Rank:           offset + i + 1,
				Username:       p.Username,
				AvatarURL:      p.AvatarURL,
				Tier:           p.Tier,
				TotalScore:     int(scores[id]),
				ProblemsSolved: p.ProblemsSolved,
				StreakDays:     p.StreakDays,
			})
		}
		if len(entries) > 0 {
			if b, err := json.Marshal(entries); err == nil {
				s.rdb.Set(ctx, cacheKey, b, 5*time.Minute)
			}
			s.setLocal(localKey, entries)
			return entries, nil
		}
	}

	// Fall back to Postgres view
	rows, err := s.db.Query(ctx, `
		SELECT global_rank, username, avatar_url, tier, total_score, problems_solved, streak_days
		FROM leaderboard
		LIMIT $1 OFFSET $2
	`, limit, offset)
	if err != nil {
		return nil, fmt.Errorf("query leaderboard: %w", err)
	}
	defer rows.Close()

	var entries []LeaderboardEntry
	for rows.Next() {
		var e LeaderboardEntry
		if err := rows.Scan(&e.Rank, &e.Username, &e.AvatarURL, &e.Tier, &e.TotalScore, &e.ProblemsSolved, &e.StreakDays); err != nil {
			return nil, fmt.Errorf("scan leaderboard: %w", err)
		}
		entries = append(entries, e)
	}

	if b, err := json.Marshal(entries); err == nil {
		s.rdb.Set(ctx, cacheKey, b, 5*time.Minute)
	}
	s.setLocal(localKey, entries)
	return entries, rows.Err()
}

func (s *Service) GetDaily(ctx context.Context) ([]DailyEntry, error) {
	rows, err := s.db.Query(ctx, `
		SELECT rank, score, username, avatar_url, tier, submitted_at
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

// GetNearby returns the current user's rank with 2 users above and below.
// Result is cached per-user for 30 seconds — short enough that a score change
// is visible quickly, long enough to absorb rapid dashboard refreshes.
func (s *Service) GetNearby(ctx context.Context, userID string) (*NearbyRank, error) {
	cacheKey := "cache:nearby:" + userID
	if b, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var nr NearbyRank
		if json.Unmarshal(b, &nr) == nil {
			return &nr, nil
		}
	}

	nr, err := s.getNearbyUncached(ctx, userID)
	if err != nil {
		return nil, err
	}

	if b, err := json.Marshal(nr); err == nil {
		s.rdb.Set(ctx, cacheKey, b, 30*time.Second)
	}
	return nr, nil
}

func (s *Service) getNearbyUncached(ctx context.Context, userID string) (*NearbyRank, error) {
	rank, rankErr := s.rdb.ZRevRank(ctx, "leaderboard:global", userID).Result()
	if rankErr != nil {
		return s.getNearbyFromDB(ctx, userID)
	}

	score, _ := s.rdb.ZScore(ctx, "leaderboard:global", userID).Result()

	profile, profileErr := s.getCachedProfile(ctx, userID)
	if profileErr != nil {
		return s.getNearbyFromDB(ctx, userID)
	}

	me := LeaderboardEntry{
		Rank:           int(rank) + 1,
		Username:       profile.Username,
		AvatarURL:      profile.AvatarURL,
		Tier:           profile.Tier,
		TotalScore:     int(score),
		ProblemsSolved: profile.ProblemsSolved,
		StreakDays:     profile.StreakDays,
	}

	var above []LeaderboardEntry
	if rank > 0 {
		aboveStart := max(int64(0), rank-2)
		above, _ = s.getNearbyFromRedis(ctx, aboveStart, rank-1)
	}
	below, _ := s.getNearbyFromRedis(ctx, rank+1, rank+2)

	return &NearbyRank{Me: me, Above: above, Below: below}, nil
}  // end getNearbyUncached

func (s *Service) getNearbyFromRedis(ctx context.Context, start, stop int64) ([]LeaderboardEntry, error) {
	if start > stop {
		return nil, nil
	}
	results, err := s.rdb.ZRevRangeWithScores(ctx, "leaderboard:global", start, stop).Result()
	if err != nil {
		return nil, err
	}

	userIDs := make([]string, 0, len(results))
	scores := make(map[string]float64, len(results))
	for _, z := range results {
		if id, ok := z.Member.(string); ok {
			userIDs = append(userIDs, id)
			scores[id] = z.Score
		}
	}
	profiles, _ := s.getCachedProfileBatch(ctx, userIDs)

	entries := make([]LeaderboardEntry, 0, len(userIDs))
	for i, id := range userIDs {
		p, ok := profiles[id]
		if !ok {
			continue
		}
		entries = append(entries, LeaderboardEntry{
			Rank:           int(start) + i + 1,
			Username:       p.Username,
			AvatarURL:      p.AvatarURL,
			Tier:           p.Tier,
			TotalScore:     int(scores[id]),
			ProblemsSolved: p.ProblemsSolved,
			StreakDays:     p.StreakDays,
		})
	}
	return entries, nil
}

func (s *Service) getNearbyFromDB(ctx context.Context, userID string) (*NearbyRank, error) {
	var me LeaderboardEntry
	err := s.db.QueryRow(ctx, `
		SELECT global_rank, username, avatar_url, tier, total_score, problems_solved, streak_days
		FROM leaderboard WHERE id = $1
	`, userID).Scan(&me.Rank, &me.Username, &me.AvatarURL, &me.Tier, &me.TotalScore, &me.ProblemsSolved, &me.StreakDays)
	if err != nil {
		return nil, fmt.Errorf("get my rank: %w", err)
	}

	above, err := s.getNearbyRangeFromDB(ctx, me.Rank-2, me.Rank-1, userID)
	if err != nil {
		return nil, err
	}
	below, err := s.getNearbyRangeFromDB(ctx, me.Rank+1, me.Rank+2, userID)
	if err != nil {
		return nil, err
	}
	return &NearbyRank{Me: me, Above: above, Below: below}, nil
}

func (s *Service) getNearbyRangeFromDB(ctx context.Context, from, to int, excludeUserID string) ([]LeaderboardEntry, error) {
	if from < 1 {
		from = 1
	}
	rows, err := s.db.Query(ctx, `
		SELECT global_rank, username, avatar_url, tier, total_score, problems_solved, streak_days
		FROM leaderboard
		WHERE global_rank BETWEEN $1 AND $2 AND id != $3
		ORDER BY global_rank
	`, from, to, excludeUserID)
	if err != nil {
		return nil, fmt.Errorf("nearby range query: %w", err)
	}
	defer rows.Close()

	var entries []LeaderboardEntry
	for rows.Next() {
		var e LeaderboardEntry
		if err := rows.Scan(&e.Rank, &e.Username, &e.AvatarURL, &e.Tier, &e.TotalScore, &e.ProblemsSolved, &e.StreakDays); err != nil {
			return nil, fmt.Errorf("scan nearby: %w", err)
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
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

// InvalidateCache invalidates all cached leaderboard pages. Called after a
// submission completes so the next /api/v1/leaderboard read returns fresh data
// including the user's just-updated total_score.
//
// O(1): a single INCR on the version counter orphans every cached page, which
// then ages out via its own TTL. (The previous KEYS scan was O(keyspace) and
// blocked Redis — single-threaded — for the entire sweep.) This pod's L1 is
// cleared immediately; other pods' L1 expires within localCacheTTL (5s).
func (s *Service) InvalidateCache(ctx context.Context) error {
	s.localCacheMu.Lock()
	s.localCache = make(map[string]localCacheEntry)
	s.localCacheMu.Unlock()
	return cache.BumpLeaderboardVersion(ctx, s.rdb)
}

// RecalculateRanks invokes the SQL function that updates users.global_rank
// for every user based on total_score DESC. Run BEFORE SyncToRedis so the
// rank values stored in the users table are fresh when the leaderboard is
// queried. Without this, every user shows rank #0.
//
// O(N log N) full table sort + N updates inside a transaction. Acceptable
// at MVP scale; for 1M+ users we'd switch to ROW_NUMBER() OVER (ORDER BY
// total_score DESC) using a partial index.
func (s *Service) RecalculateRanks(ctx context.Context) error {
	if _, err := s.db.Exec(ctx, `SELECT recalculate_global_ranks()`); err != nil {
		return fmt.Errorf("recalculate global ranks: %w", err)
	}
	return nil
}

// SyncToRedis syncs user scores to the "leaderboard:global" ZSET and caches user profiles.
// On first run (ZSET absent), performs a full sync. Subsequently, only syncs users
// updated in the last 11 minutes (incremental) — safe for 10M users at scale.
func (s *Service) SyncToRedis(ctx context.Context) error {
	exists, err := s.rdb.Exists(ctx, "leaderboard:global").Result()
	if err != nil {
		return fmt.Errorf("check zset exists: %w", err)
	}

	var query string
	var args []any

	if exists == 0 {
		slog.Info("leaderboard: performing full sync to Redis")
		query = `
			SELECT id, username, avatar_url, tier, total_score, problems_solved, streak_days
			FROM users
			ORDER BY total_score DESC
		`
	} else {
		// Incremental: only users whose scores changed in the last cron interval.
		// Use 25 min window (cron runs every 10 min) to tolerate one missed run.
		since := time.Now().Add(-25 * time.Minute)
		query = `
			SELECT id, username, avatar_url, tier, total_score, problems_solved, streak_days
			FROM users
			WHERE updated_at > $1
			ORDER BY total_score DESC
		`
		args = []any{since}
	}

	rows, err := s.db.Query(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("query users for sync: %w", err)
	}
	defer rows.Close()

	// syncBatchSize bounds pipeline memory: 2 commands per user, flushed every
	// 1000 users. Without chunking, a full sync buffers every command in
	// process memory before one giant Exec — at millions of users that OOMs
	// the worker and stalls Redis with a single multi-million-command burst.
	const syncBatchSize = 1000

	pipe := s.rdb.Pipeline()
	count := 0

	for rows.Next() {
		var (
			id             string
			username       string
			avatarURL      string
			tier           string
			totalScore     int
			problemsSolved int
			streakDays     int
		)
		if err := rows.Scan(&id, &username, &avatarURL, &tier, &totalScore, &problemsSolved, &streakDays); err != nil {
			return fmt.Errorf("scan user: %w", err)
		}

		// ZADD updates the score for existing members — no DEL needed
		pipe.ZAdd(ctx, "leaderboard:global", redis.Z{Score: float64(totalScore), Member: id})

		// Cache user profile for leaderboard hydration
		profile := CachedProfile{
			ID:             id,
			Username:       username,
			AvatarURL:      avatarURL,
			Tier:           tier,
			ProblemsSolved: problemsSolved,
			StreakDays:     streakDays,
		}
		if b, err := json.Marshal(profile); err == nil {
			// HSet on the shared profiles hash — no per-key EXPIRE needed.
			pipe.HSet(ctx, profilesHashKey, id, b)
		}
		count++

		if count%syncBatchSize == 0 {
			if _, err := pipe.Exec(ctx); err != nil {
				return fmt.Errorf("sync pipeline batch: %w", err)
			}
			pipe = s.rdb.Pipeline()
		}
	}
	if rows.Err() != nil {
		return fmt.Errorf("rows error: %w", rows.Err())
	}

	// Always refresh the ZSET TTL, even on incremental syncs that find 0 changed
	// users. Without this, an incremental run during a quiet period (no new scores)
	// would not touch the key and it would silently expire, blanking the leaderboard.
	pipe.Expire(ctx, "leaderboard:global", 2*time.Hour)
	// Single TTL refresh on the profiles hash — replaces N per-user EXPIRE calls.
	pipe.Expire(ctx, profilesHashKey, 2*time.Hour)

	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("sync pipeline: %w", err)
	}
	if count > 0 {
		slog.Info("leaderboard: synced to Redis", "users_synced", count)
	}
	return nil
}
