// Package cache implements O(1) version-key invalidation for namespaced
// Redis cache entries.
//
// Pattern: readers include a version counter in the cache key
// ("cache:leaderboard:global:v3:100:0"). Invalidation is a single INCR on the
// counter — every previously cached page is instantly orphaned and ages out
// via its own TTL. This replaces KEYS-scan invalidation, which is
// O(total keyspace) and blocks single-threaded Redis for the whole sweep —
// unusable once the keyspace holds millions of entries.
package cache

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"
)

// leaderboardVerKey is the global version counter for cached leaderboard pages.
const leaderboardVerKey = "cache:leaderboard:ver"

// userSubmissionsVerTTL bounds keyspace growth: a user inactive for this long
// loses their counter, which safely resets reads to version "0" — any page
// cached under an old version expired long before (page TTL is 30s).
const userSubmissionsVerTTL = 7 * 24 * time.Hour

func userSubmissionsVerKey(userID string) string {
	return "cache:submissions:ver:" + userID
}

// version reads a counter key, treating both "key missing" and Redis errors
// as version "0". On Redis failure the subsequent page GET fails the same way,
// so the caller falls through to its origin read — degraded, never wrong.
func version(ctx context.Context, rdb *redis.Client, key string) string {
	v, err := rdb.Get(ctx, key).Result()
	if err != nil {
		return "0"
	}
	return v
}

// LeaderboardVersion returns the current leaderboard page-cache version.
func LeaderboardVersion(ctx context.Context, rdb *redis.Client) string {
	return version(ctx, rdb, leaderboardVerKey)
}

// BumpLeaderboardVersion invalidates every cached leaderboard page in O(1).
func BumpLeaderboardVersion(ctx context.Context, rdb *redis.Client) error {
	return rdb.Incr(ctx, leaderboardVerKey).Err()
}

// UserSubmissionsVersion returns the submission-history cache version for one user.
func UserSubmissionsVersion(ctx context.Context, rdb *redis.Client, userID string) string {
	return version(ctx, rdb, userSubmissionsVerKey(userID))
}

// BumpUserSubmissionsVersion invalidates every cached submission-history page
// for one user in O(1).
func BumpUserSubmissionsVersion(ctx context.Context, rdb *redis.Client, userID string) error {
	key := userSubmissionsVerKey(userID)
	pipe := rdb.Pipeline()
	pipe.Incr(ctx, key)
	pipe.Expire(ctx, key, userSubmissionsVerTTL)
	_, err := pipe.Exec(ctx)
	return err
}
