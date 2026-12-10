package problems

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	"golang.org/x/sync/singleflight"
)

// listCacheTTL — problem list changes only when an admin seeds new problems.
// 5 min is long enough to absorb traffic bursts; short enough that newly added
// problems show up quickly without a manual cache flush.
const listCacheTTL = 5 * time.Minute

// slugCacheTTL — individual problem pages (description, rubric, hints).
// 1 hour; invalidated manually on edit.
const slugCacheTTL = time.Hour

// localListTTL — in-process L1 cache TTL for the list endpoint.
// At 5s, a single replica at 500 req/s makes only 1 Redis call every 5s.
const localListTTL = 5 * time.Second

// localSlugTTL — in-process L1 cache for individual problem slugs.
// Same reasoning as localListTTL.
const localSlugTTL = 5 * time.Second

type localEntry struct {
	data      []byte
	expiresAt time.Time
}

type Service struct {
	repo    *Repository
	rdb     *redis.Client
	sfGroup singleflight.Group

	// L1 in-process caches — eliminates WAN Redis RTT on hot paths.
	// Keyed by the same string used for the Redis key.
	localMu sync.RWMutex
	local   map[string]localEntry
}

func NewService(repo *Repository, rdb *redis.Client) *Service {
	return &Service{repo: repo, rdb: rdb, local: make(map[string]localEntry)}
}

func (s *Service) localGet(key string) ([]byte, bool) {
	s.localMu.RLock()
	e, ok := s.local[key]
	s.localMu.RUnlock()
	if !ok || time.Now().After(e.expiresAt) {
		return nil, false
	}
	return e.data, true
}

func (s *Service) localSet(key string, data []byte, ttl time.Duration) {
	s.localMu.Lock()
	if len(s.local) >= 512 {
		clear(s.local)
	}
	s.local[key] = localEntry{data: data, expiresAt: time.Now().Add(ttl)}
	s.localMu.Unlock()
}

// globalListCacheKey is USER-AGNOSTIC. The same key is reused for every
// viewer at a given filter combo. At 10M users, this collapses 10M cache
// entries → ~50 entries (one per filter combo × pagination offset).
func globalListCacheKey(params ListParams) string {
	filters, _ := json.Marshal(params)
	return fmt.Sprintf("cache:problems:global:v2:%x", sha256.Sum256(filters))
}

// userStatsCacheKey is per-user. Hits Redis as a small (1-3 KB) blob keyed
// by user UUID (already an opaque hash-like id — no separate hashing needed).
// Invalidated by the submission worker on every eval completion.
func userStatsCacheKey(userID string) string {
	return "cache:user_stats:" + userID
}

// userStatsCacheTTL is intentionally short — 60s. Submissions invalidate
// the cache explicitly (see submissions/service.go), but a TTL ceiling
// bounds stale-data exposure if invalidation ever fails.
const userStatsCacheTTL = 60 * time.Second

// List composes the global problem catalogue with the viewer's per-user
// overlay (solved, best_score). Two independent caches:
//
//  1. Global list (shared across all users)  — long TTL, big cache hit %
//  2. User stats (per-user)                  — short TTL, tiny payload
//
// This is the "fragment cache + viewer state" pattern used by LinkedIn /
// Twitter / Facebook feeds at billion-user scale. Total cost per request:
//   - Anonymous user: 1 Redis GET (global list) — same cache as everyone
//   - Authenticated:  2 Redis GETs (global + user stats) — user stats tiny
func (s *Service) List(ctx context.Context, params ListParams, userID string) ([]ProblemListItem, error) {
	items, err := s.listGlobal(ctx, params)
	if err != nil {
		return nil, err
	}

	// Anonymous user: return the cached global list as-is. No overlay,
	// fields stay nil. Anonymous is the most cacheable path — CDN can also
	// serve this without coordination.
	if userID == "" {
		return items, nil
	}

	// Authenticated: fetch (or cache-hit) the user's overlay and merge.
	stats, statsErr := s.userStats(ctx, userID)
	if statsErr != nil {
		// Don't fail the whole list because the overlay failed — return
		// global list without per-user fields. User sees the catalogue
		// but their solved badges are missing. Better than 500.
		slog.Warn("user stats overlay failed; serving global list only",
			"user_id", userID, "err", statsErr)
		return items, nil
	}

	// Compose. We mutate copies so the cached global list is not corrupted.
	out := make([]ProblemListItem, len(items))
	for i, p := range items {
		if st, ok := stats[p.ID]; ok {
			solved := st.Solved
			best := int(st.BestScore)
			p.Solved = &solved
			p.BestScore = &best
		}
		out[i] = p
	}
	return out, nil
}

func (s *Service) listGlobal(ctx context.Context, params ListParams) ([]ProblemListItem, error) {
	key := globalListCacheKey(params)

	if b, ok := s.localGet(key); ok {
		var items []ProblemListItem
		if json.Unmarshal(b, &items) == nil {
			return items, nil
		}
	}

	if b, err := s.rdb.Get(ctx, key).Bytes(); err == nil {
		var items []ProblemListItem
		if json.Unmarshal(b, &items) == nil {
			s.localSet(key, b, localListTTL)
			return items, nil
		}
	}

	// singleflight collapses concurrent misses → one DB call.
	v, err, _ := s.sfGroup.Do(key, func() (any, error) {
		return s.repo.ListGlobal(ctx, params)
	})
	if err != nil {
		return nil, err
	}
	items := v.([]ProblemListItem)

	if b, err := json.Marshal(items); err == nil {
		if setErr := s.rdb.Set(ctx, key, b, listCacheTTL).Err(); setErr != nil {
			slog.Warn("failed to cache global problems list", "err", setErr)
		}
		s.localSet(key, b, localListTTL)
	}
	return items, nil
}

func (s *Service) userStats(ctx context.Context, userID string) (map[string]UserProblemStat, error) {
	key := userStatsCacheKey(userID)

	if b, err := s.rdb.Get(ctx, key).Bytes(); err == nil {
		var m map[string]UserProblemStat
		if json.Unmarshal(b, &m) == nil {
			return m, nil
		}
	}

	m, err := s.repo.GetUserStats(ctx, userID)
	if err != nil {
		return nil, err
	}

	if b, err := json.Marshal(m); err == nil {
		if setErr := s.rdb.Set(ctx, key, b, userStatsCacheTTL).Err(); setErr != nil {
			slog.Warn("failed to cache user stats", "user_id", userID, "err", setErr)
		}
	}
	return m, nil
}

// InvalidateUserStats clears the per-user overlay cache. Called by the
// submission worker after an eval completes so a freshly-solved problem
// shows the green check on the very next page load.
func (s *Service) InvalidateUserStats(ctx context.Context, userID string) {
	if userID == "" {
		return
	}
	if err := s.rdb.Del(ctx, userStatsCacheKey(userID)).Err(); err != nil {
		slog.Warn("failed to invalidate user stats cache", "user_id", userID, "err", err)
	}
}

func (s *Service) GetBySlug(ctx context.Context, slug string, userTier string) (*Problem, error) {
	isPro := userTier == "pro" || userTier == "team"

	// Separate cache keys for free vs pro to avoid serving stripped content to Pro users
	cacheKey := "cache:problem:" + slug + ":free"
	if isPro {
		cacheKey = "cache:problem:" + slug + ":pro"
	}

	// L1: in-process (sub-ms)
	if b, ok := s.localGet(cacheKey); ok {
		var p Problem
		if json.Unmarshal(b, &p) == nil {
			return &p, nil
		}
	}

	// L2: Redis
	if val, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var p Problem
		if json.Unmarshal(val, &p) == nil {
			s.localSet(cacheKey, val, localSlugTTL)
			return &p, nil
		}
	}

	// L3: Postgres — collapse concurrent misses for same slug+tier
	sfKey := slug + ":" + userTier
	result, err, _ := s.sfGroup.Do(sfKey, func() (any, error) {
		p, err := s.repo.GetBySlug(ctx, slug, userTier)
		if err != nil {
			return nil, err
		}

		// Strip hints/solution for free tier before caching.
		// ALSO strip the body of Pro-tier problems — free users can see the
		// title/difficulty/metadata (so they know what they'd unlock by
		// upgrading), but not the actual problem statement or starter code.
		// The frontend uses the empty `description` to render a "Pro required"
		// paywall card in place of the problem detail.
		if !isPro {
			p.Hints = nil
			p.Solution = nil
			p.SolutionCode = nil
			if p.TierRequired == "pro" || p.TierRequired == "team" || p.TierRequired == "enterprise" {
				p.Description = ""
				p.StarterCode = nil
				p.BrokenCode = nil
				p.ExpectedBehaviour = nil
				p.EvalRubric = nil
			}
		}

		b, marshalErr := json.Marshal(p)
		if marshalErr == nil {
			if setErr := s.rdb.Set(ctx, cacheKey, b, slugCacheTTL).Err(); setErr != nil {
				slog.Warn("failed to cache problem", "slug", slug, "tier", userTier, "err", setErr)
			}
			s.localSet(cacheKey, b, localSlugTTL)
		}
		return p, nil
	})

	if err != nil {
		return nil, fmt.Errorf("get problem %s: %w", slug, err)
	}

	return result.(*Problem), nil
}
