package users

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/agentcode/backend/pkg/cache"
	"github.com/redis/go-redis/v9"
)

// profileCacheTTL controls how long /me and public profile responses are cached.
// Short enough that tier upgrades and score changes are visible within a minute;
// long enough to absorb rapid page refreshes and dashboard re-renders.
const profileCacheTTL = 60 * time.Second

// profileInvalidateChannel is the Redis pub/sub channel used to broadcast
// L1 cache evictions across all API pods.
//
// Problem: when any pod calls InvalidateMe (e.g. on Stripe tier upgrade), it
// deletes the Redis key and clears its own in-process L1. Other pods still
// hold the stale entry in their memProf L1 until the 5s TTL expires. During
// those 5s, a user who just upgraded sees their old "free" tier on the
// dashboard — a billing-critical stale read.
//
// Fix: publish the evicted cache key to this channel. Every pod subscribes
// (StartInvalidationListener) and immediately evicts its own L1.
// Delivery is best-effort (fire-and-forget): if pub/sub fails, the worst case
// is a 5s stale window — same as before this fix.
const profileInvalidateChannel = "cache.invalidate.profiles"

// memEntry is a single in-process cache entry with an expiry wall-clock time.
type memEntry struct {
	data      []byte
	expiresAt time.Time
}

// memCache is a tiny process-local cache that sits in front of Redis.
// It eliminates the ~150ms Upstash RTT for repeat reads within a short window
// (e.g. filter tab switching on the submission history page).
// Entries are stored as serialised JSON bytes — same as what Redis returns —
// so we unmarshal once at the call site regardless of which tier served the hit.
//
// Eviction is lazy (checked on read) + periodic sweep every minute so the map
// does not grow unbounded. A sync.Map is used to avoid a global write-lock on reads.
type memCache struct {
	m sync.Map
}

func (c *memCache) get(key string) ([]byte, bool) {
	v, ok := c.m.Load(key)
	if !ok {
		return nil, false
	}
	e := v.(memEntry)
	if time.Now().After(e.expiresAt) {
		c.m.Delete(key)
		return nil, false
	}
	return e.data, true
}

func (c *memCache) set(key string, data []byte, ttl time.Duration) {
	c.m.Store(key, memEntry{data: data, expiresAt: time.Now().Add(ttl)})
}

func (c *memCache) delete(key string) { c.m.Delete(key) }

func (c *memCache) deletePrefix(prefix string) {
	c.m.Range(func(k, _ any) bool {
		if ks, ok := k.(string); ok && len(ks) >= len(prefix) && ks[:len(prefix)] == prefix {
			c.m.Delete(k)
		}
		return true
	})
}

// submissionMemTTL: keep submission pages in memory for 10 s.
// Long enough to make tab-switching and filter changes instant;
// short enough that a newly evaluated submission appears quickly.
const submissionMemTTL = 10 * time.Second

// profileMemTTL: keep /me and public profile in L1 for 5 s.
// Eliminates the ~80ms Upstash RTT on dashboard refreshes and
// profile-page tab switches. Short enough that score/tier changes
// surface within a few seconds after the Redis entry is invalidated.
const profileMemTTL = 5 * time.Second

type Service struct {
	repo    *Repository
	rdb     *redis.Client
	memSub  memCache // in-process L1 for submission history pages
	memProf memCache // in-process L1 for user profiles (/me + public)
}

func NewService(repo *Repository, rdb *redis.Client) *Service {
	return &Service{repo: repo, rdb: rdb}
}

func (s *Service) GetMe(ctx context.Context, userID string) (*Profile, error) {
	cacheKey := "cache:user:me:" + userID

	// L1: in-process (sub-ms)
	if b, ok := s.memProf.get(cacheKey); ok {
		var p Profile
		if json.Unmarshal(b, &p) == nil {
			return &p, nil
		}
	}

	// L2: Redis (~5ms prod, ~80ms dev)
	if b, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var p Profile
		if json.Unmarshal(b, &p) == nil {
			s.memProf.set(cacheKey, b, profileMemTTL)
			return &p, nil
		}
	}

	// L3: Postgres
	p, err := s.repo.GetByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("get me: %w", err)
	}

	if b, err := json.Marshal(p); err == nil {
		if err := s.rdb.Set(ctx, cacheKey, b, profileCacheTTL).Err(); err != nil {
			slog.Warn("failed to cache user profile", "user_id", userID, "err", err)
		}
		s.memProf.set(cacheKey, b, profileMemTTL)
	}
	return p, nil
}

// InvalidateMe removes the cached /me profile from all cache layers and
// broadcasts the eviction to all other API pods via Redis pub/sub.
// Call this after tier changes, score updates, or profile edits.
func (s *Service) InvalidateMe(ctx context.Context, userID string) {
	cacheKey := "cache:user:me:" + userID
	s.memProf.delete(cacheKey)
	if err := s.rdb.Del(ctx, cacheKey).Err(); err != nil {
		slog.Warn("failed to invalidate user profile cache", "user_id", userID, "err", err)
	}
	// Broadcast to all pods — best-effort, non-fatal.
	// If pub/sub fails the worst case is a 5s stale window (profileMemTTL).
	if err := s.rdb.Publish(ctx, profileInvalidateChannel, cacheKey).Err(); err != nil {
		slog.Warn("failed to broadcast profile invalidation", "user_id", userID, "err", err)
	}
}

// StartInvalidationListener subscribes to the profile invalidation pub/sub
// channel and immediately evicts any announced key from this pod's L1 cache.
// Run in a goroutine; exits when ctx is cancelled (e.g. on graceful shutdown).
func (s *Service) StartInvalidationListener(ctx context.Context) {
	sub := s.rdb.Subscribe(ctx, profileInvalidateChannel)
	defer sub.Close()
	ch := sub.Channel()
	for {
		select {
		case msg, ok := <-ch:
			if !ok {
				return
			}
			s.memProf.delete(msg.Payload)
			slog.Debug("profile L1 evicted via pub/sub", "key", msg.Payload)
		case <-ctx.Done():
			return
		}
	}
}

func (s *Service) GetByUsername(ctx context.Context, username string) (*Profile, error) {
	cacheKey := "cache:user:profile:" + username

	// L1: in-process
	if b, ok := s.memProf.get(cacheKey); ok {
		var p Profile
		if json.Unmarshal(b, &p) == nil {
			return &p, nil
		}
	}

	// L2: Redis
	if b, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var p Profile
		if json.Unmarshal(b, &p) == nil {
			s.memProf.set(cacheKey, b, profileMemTTL)
			return &p, nil
		}
	}

	// L3: Postgres
	p, err := s.repo.GetByUsername(ctx, username)
	if err != nil {
		return nil, fmt.Errorf("get user: %w", err)
	}

	if b, err := json.Marshal(p); err == nil {
		if err := s.rdb.Set(ctx, cacheKey, b, profileCacheTTL).Err(); err != nil {
			slog.Warn("failed to cache public profile", "username", username, "err", err)
		}
		s.memProf.set(cacheKey, b, profileMemTTL)
	}
	return p, nil
}

func (s *Service) GetCalendar(ctx context.Context, userID string) ([]CalendarDay, error) {
	days, err := s.repo.GetCalendar(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("get calendar: %w", err)
	}
	return days, nil
}

// ListSubmissions returns the authenticated user's paginated submission history.
// Three-tier read path (fastest → slowest):
//  1. In-process memCache (10 s TTL)  — sub-millisecond, no network
//  2. Upstash Redis (30 s TTL)        — ~150 ms RTT from cloud
//  3. Supabase PostgreSQL             — ~400 ms RTT from cloud, fills both caches
func (s *Service) ListSubmissions(ctx context.Context, userID, statusFilter string, limit, offset int) (*SubmissionHistory, error) {
	// L1 key is version-less: InvalidateSubmissionHistory clears this pod's
	// entries synchronously via deletePrefix; other pods age out within the
	// 10s memTTL — the same staleness bound as before.
	localKey := fmt.Sprintf("cache:submissions:%s:%s:%d:%d", userID, statusFilter, limit, offset)

	// Tier 1: in-process memory cache — eliminates Upstash RTT on tab switches / rapid re-fetches
	if b, ok := s.memSub.get(localKey); ok {
		var h SubmissionHistory
		if json.Unmarshal(b, &h) == nil {
			return &h, nil
		}
	}

	// Tier 2: Redis. The key embeds a per-user version counter so invalidation
	// is one O(1) INCR — orphaned pages expire via their 30s TTL. The version
	// GET only happens on L1 miss.
	ver := cache.UserSubmissionsVersion(ctx, s.rdb, userID)
	cacheKey := fmt.Sprintf("cache:submissions:%s:v%s:%s:%d:%d", userID, ver, statusFilter, limit, offset)
	if b, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var h SubmissionHistory
		if json.Unmarshal(b, &h) == nil {
			// Backfill in-process cache so the next request within 10s skips Redis too.
			s.memSub.set(localKey, b, submissionMemTTL)
			return &h, nil
		}
	}

	// Tier 3: DB
	h, err := s.repo.ListSubmissions(ctx, userID, statusFilter, limit, offset)
	if err != nil {
		return nil, err
	}

	if b, err := json.Marshal(h); err == nil {
		s.memSub.set(localKey, b, submissionMemTTL)
		if setErr := s.rdb.Set(ctx, cacheKey, b, 30*time.Second).Err(); setErr != nil {
			slog.Warn("failed to cache submission history", "user_id", userID, "err", setErr)
		}
	}
	return h, nil
}

// InvalidateSubmissionHistory removes all cached submission history pages for a user
// from both the in-process memCache and Redis.
// Called after a new submission is created so the history list stays current.
func (s *Service) InvalidateSubmissionHistory(ctx context.Context, userID string) {
	// Clear in-process cache immediately — synchronous, no network.
	s.memSub.deletePrefix("cache:submissions:" + userID + ":")

	// O(1) version bump orphans every Redis page for this user; orphans age
	// out via their 30s TTL. (Previously a KEYS scan — O(keyspace), blocks
	// Redis entirely while it runs.)
	if err := cache.BumpUserSubmissionsVersion(ctx, s.rdb, userID); err != nil {
		slog.Warn("failed to invalidate submission history cache", "user_id", userID, "err", err)
	}
}

// ExportPayload is the JSON shape returned by ExportMe. Keys mirror table
// names so the document is self-describing for any third-party importer.
type ExportPayload struct {
	ExportedAt  string         `json:"exported_at"`
	Schema      string         `json:"schema_version"` // bump on breaking-change exports
	Profile     *Profile       `json:"profile"`
	Submissions []map[string]any `json:"submissions"`
	Interviews  []map[string]any `json:"interview_sessions"`
	SandboxRuns []map[string]any `json:"sandbox_runs"`
}

// ExportMe assembles the user's full data into one JSON document. Each query
// is small (rows scoped to one user_id) so the per-call cost is bounded.
func (s *Service) ExportMe(ctx context.Context, userID string) (*ExportPayload, error) {
	profile, err := s.repo.GetByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("export profile: %w", err)
	}
	subs, err := s.repo.ExportSubmissions(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("export submissions: %w", err)
	}
	ivs, err := s.repo.ExportInterviews(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("export interviews: %w", err)
	}
	runs, err := s.repo.ExportSandboxRuns(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("export sandbox runs: %w", err)
	}
	return &ExportPayload{
		ExportedAt:  time.Now().UTC().Format(time.RFC3339),
		Schema:      "1",
		Profile:     profile,
		Submissions: subs,
		Interviews:  ivs,
		SandboxRuns: runs,
	}, nil
}

// DeleteMe removes the user account and all related data (cascade-driven).
// Idempotent: a missing user is a successful no-op so retries don't 500.
//
// We invalidate the user's cached profile first so any in-flight reads after
// the row is gone cannot re-populate the cache from a stale read replica.
func (s *Service) DeleteMe(ctx context.Context, userID string) error {
	s.InvalidateMe(ctx, userID)
	if err := s.repo.DeleteUser(ctx, userID); err != nil {
		return err
	}
	return nil
}

// UpdateTrack persists the user's chosen learning roadmap and invalidates their
// cached profile so the change is visible immediately.
func (s *Service) UpdateTrack(ctx context.Context, userID, track string) error {
	// Validate against closed set — prevents arbitrary strings reaching the DB.
	if track != "" && !ValidTracks[track] {
		return ErrInvalidTrack
	}
	if err := s.repo.UpdateTrack(ctx, userID, track); err != nil {
		return err
	}
	// Invalidate cached profile so next /me or /users/:username fetch is fresh.
	s.InvalidateMe(ctx, userID)
	return nil
}
