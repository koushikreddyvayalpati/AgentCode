package users

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/agentcode/backend/pkg/cache"
	"github.com/agentcode/backend/pkg/quota"
	"github.com/redis/go-redis/v9"
)

const profileCacheTTL = time.Minute

type Service struct {
	repo *Repository
	rdb  *redis.Client
}

func NewService(repo *Repository, rdb *redis.Client) *Service {
	return &Service{repo: repo, rdb: rdb}
}

func (s *Service) GetMe(ctx context.Context, userID string) (*Profile, error) {
	return s.repo.GetByID(ctx, userID)
}

func (s *Service) GetByUsername(ctx context.Context, username string) (*Profile, error) {
	// Read the revision from the primary so all pods see the same namespace.
	// The users updated_at trigger moves it in the same transaction as changes
	// to profile data. If deletion or rename removes the username, it is gone
	// immediately even while the old Redis projection is still expiring.
	userID, revision, err := s.repo.GetProfileRevision(ctx, username)
	if err != nil {
		return nil, err
	}
	cacheKey := fmt.Sprintf("cache:user:revision:%s:%d", userID, revision.UnixMicro())
	if b, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var profile Profile
		if json.Unmarshal(b, &profile) == nil {
			return &profile, nil
		}
	}
	profile, err := s.repo.GetByUsername(ctx, username)
	if err != nil {
		return nil, err
	}
	if profile.ID == userID {
		if b, err := json.Marshal(profile); err == nil {
			if err := s.rdb.Set(ctx, cacheKey, b, profileCacheTTL).Err(); err != nil {
				slog.Warn("profile cache write failed", "user_id", userID, "err", err)
			}
		}
	}
	return profile, nil
}

func (s *Service) GetUsage(ctx context.Context, userID string, limiter *quota.Limiter) (quota.UsageSnapshot, error) {
	used, tier, err := s.repo.GetInterviewUsage(ctx, userID)
	if err != nil {
		return quota.UsageSnapshot{}, err
	}
	return limiter.Snapshot(ctx, userID, tier, used), nil
}

func (s *Service) GetCalendar(ctx context.Context, userID string, includeInterviews bool) ([]CalendarDay, error) {
	days, err := s.repo.GetCalendar(ctx, userID, includeInterviews)
	if err != nil {
		return nil, fmt.Errorf("get calendar: %w", err)
	}
	return days, nil
}

// History uses the shared Redis version on every read so a stale page in
// one API pod cannot survive a write by a different pod or the worker.
func (s *Service) ListSubmissions(ctx context.Context, userID, statusFilter string, limit, offset int) (*SubmissionHistory, error) {
	ver := cache.UserSubmissionsVersion(ctx, s.rdb, userID)
	cacheKey := fmt.Sprintf("cache:submissions:%s:v%s:%s:%d:%d", userID, ver, statusFilter, limit, offset)
	if b, err := s.rdb.Get(ctx, cacheKey).Bytes(); err == nil {
		var history SubmissionHistory
		if json.Unmarshal(b, &history) == nil {
			return &history, nil
		}
	}
	history, err := s.repo.ListSubmissions(ctx, userID, statusFilter, limit, offset)
	if err != nil {
		return nil, err
	}
	if b, err := json.Marshal(history); err == nil {
		if err := s.rdb.Set(ctx, cacheKey, b, 30*time.Second).Err(); err != nil {
			slog.Warn("submission history cache write failed", "user_id", userID, "err", err)
		}
	}
	return history, nil
}

// ExportPayload is the JSON shape returned by ExportMe. Keys mirror table
// names so the document is self-describing for any third-party importer.
type ExportPayload struct {
	ExportedAt  string           `json:"exported_at"`
	Schema      string           `json:"schema_version"` // bump on breaking-change exports
	Profile     *Profile         `json:"profile"`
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

// DeleteMe removes the account and all related data via cascading deletes.
func (s *Service) DeleteMe(ctx context.Context, userID string) error {
	if err := s.repo.DeleteUser(ctx, userID); err != nil {
		return err
	}
	if err := cache.BumpUserSubmissionsVersion(ctx, s.rdb, userID); err != nil {
		slog.Warn("submission history invalidation after deletion failed", "user_id", userID, "err", err)
	}
	if err := cache.BumpLeaderboardVersion(ctx, s.rdb); err != nil {
		slog.Warn("rank cache invalidation after deletion failed", "user_id", userID, "err", err)
	}
	return nil
}

func (s *Service) UpdateTrack(ctx context.Context, userID, track string) error {
	if track != "" && !ValidTracks[track] {
		return ErrInvalidTrack
	}
	return s.repo.UpdateTrack(ctx, userID, track)
}
