package submissions

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// queueKey uses a Redis hash tag {queue} to force all queue operations onto the
// same cluster slot. Without this, Upstash (and any Redis Cluster) routes LPush
// and BRPop to different shards, causing enqueued jobs to "disappear" — LLen=0
// immediately after a successful LPush, and BRPop never seeing the item.
const queueKey = "{queue}:submissions"

// deadLetterKey holds jobs that failed N times in the worker. Operators can
// inspect them, fix the underlying issue (e.g. Claude outage, schema bug),
// and re-enqueue with the RequeueDeadLetter helper. Without a DLQ, repeatedly
// failing jobs would either spin forever (re-enqueue loop) or be silently
// dropped — both bad. Keeps the same {queue} hash-tag for cluster locality.
const deadLetterKey = "{queue}:submissions:dead"

// MaxAttempts is the worker's retry budget for any single job before it's
// shipped to the DLQ. 3 covers most transient Claude/network blips.
const MaxAttempts = 3

type EvalJob struct {
	SubmissionID   string `json:"submission_id"`
	UserID         string `json:"user_id"`
	ProblemID      string `json:"problem_id"`
	Content        string `json:"content"`
	SubmissionType string `json:"submission_type"`
	// Attempts increments on each requeue. The worker checks it before the
	// next attempt and DLQs at MaxAttempts so a single broken job doesn't
	// thrash the queue.
	Attempts int `json:"attempts,omitempty"`
	// LastError captures the failure reason at the most recent attempt.
	// Helps operators decide whether to fix-and-replay or drop.
	LastError string `json:"last_error,omitempty"`
}

type Queue struct {
	rdb *redis.Client
}

func NewQueue(rdb *redis.Client) *Queue {
	return &Queue{rdb: rdb}
}

func (q *Queue) Enqueue(ctx context.Context, job EvalJob) error {
	b, err := json.Marshal(job)
	if err != nil {
		return fmt.Errorf("marshal eval job: %w", err)
	}
	if err := q.rdb.LPush(ctx, queueKey, b).Err(); err != nil {
		return fmt.Errorf("lpush eval job: %w", err)
	}
	return nil
}

// Dequeue blocks up to blockSecs waiting for a job (BRPOP).
//
// CRITICAL: ctx must NOT have a short deadline — the whole point of BRPOP is to
// block until a job arrives. The caller should use a background context with no
// deadline, OR a context whose deadline is strictly longer than blockSecs.
//
// We use a BRPOP timeout (not ctx deadline) for the blocking wait so we can loop
// back and re-check the shutdown signal. blockSecs=5 means: "wait up to 5s, then
// return redis.Nil so the caller can check ctx.Done() and loop."
func (q *Queue) Dequeue(ctx context.Context, blockSecs int) (*EvalJob, error) {
	timeout := time.Duration(blockSecs) * time.Second

	// BRPop accepts a Go duration as the block timeout (since go-redis v9).
	// Using timeout here (not 0) means it returns redis.Nil after blockSecs,
	// which lets the caller re-check the shutdown signal every cycle.
	result, err := q.rdb.BRPop(ctx, timeout, queueKey).Result()
	if err != nil {
		return nil, err // includes redis.Nil on timeout — caller continues loop
	}
	if len(result) < 2 {
		return nil, fmt.Errorf("unexpected brpop result length: %d", len(result))
	}

	var job EvalJob
	if err := json.Unmarshal([]byte(result[1]), &job); err != nil {
		return nil, fmt.Errorf("unmarshal eval job: %w", err)
	}
	return &job, nil
}

// Retry re-enqueues a failed job, incrementing Attempts and recording the
// last error. If Attempts has reached MaxAttempts, the job is shipped to the
// dead-letter queue instead — the caller should also mark the submission row
// as status='error' so the user gets a final SSE event.
//
// Returns true if the job was re-enqueued for another attempt, false if it
// was DLQ'd. Callers can use the bool to decide whether to update the DB
// status (always update the DB on DLQ).
func (q *Queue) Retry(ctx context.Context, job EvalJob, lastErr error) (requeued bool, err error) {
	job.Attempts++
	if lastErr != nil {
		job.LastError = lastErr.Error()
	}
	target := queueKey
	if job.Attempts >= MaxAttempts {
		target = deadLetterKey
	}
	b, mErr := json.Marshal(job)
	if mErr != nil {
		return false, fmt.Errorf("marshal retry job: %w", mErr)
	}
	if pushErr := q.rdb.LPush(ctx, target, b).Err(); pushErr != nil {
		return false, fmt.Errorf("retry push: %w", pushErr)
	}
	return target == queueKey, nil
}

// DeadLetterDepth returns the number of jobs currently in the DLQ.
// Surfaced via /metrics so an alert can fire if stuck jobs accumulate.
func (q *Queue) DeadLetterDepth(ctx context.Context) (int64, error) {
	return q.rdb.LLen(ctx, deadLetterKey).Result()
}

// MainDepth returns the number of pending jobs in the live submission queue.
// Paired with DeadLetterDepth for the queue-health gauge.
func (q *Queue) MainDepth(ctx context.Context) (int64, error) {
	return q.rdb.LLen(ctx, queueKey).Result()
}
