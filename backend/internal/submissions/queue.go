package submissions

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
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

// processingKeyPrefix + workerID = this worker's processing list. Dequeue
// BLMOVEs jobs here instead of BRPOPing them into thin air, so a worker that
// crashes mid-eval leaves the entry behind for DrainProcessing to requeue on
// next startup (at-least-once delivery instead of BRPOP's at-most-once).
// Keeps the {queue} hash-tag: BLMOVE source and destination must live on the
// same Redis Cluster slot or Upstash rejects the command as cross-slot.
const processingKeyPrefix = "{queue}:submissions:processing:"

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

	// raw is the exact payload BLMOVEd into the processing list. Ack and
	// Retry LREM by this value — re-marshalling the struct would produce
	// different bytes (Attempts increments) and the LREM would miss.
	// Unexported: never serialized, only set by Dequeue.
	raw string
}

type Queue struct {
	rdb      *redis.Client
	workerID string
}

func NewQueue(rdb *redis.Client) *Queue {
	return &Queue{rdb: rdb, workerID: WorkerIDFromEnv()}
}

// WorkerIDFromEnv identifies this worker's processing list. FLY_ALLOC_ID is
// stable across restarts of the same Fly machine, so a crashed worker drains
// its own leftovers when it comes back. Hostname covers Docker/local dev.
// NOTE: if a machine is destroyed (not restarted), its processing list is
// orphaned until an operator requeues it — the "processing" depth gauge
// surfaces this.
func WorkerIDFromEnv() string {
	if id := os.Getenv("FLY_ALLOC_ID"); id != "" {
		return id
	}
	if host, err := os.Hostname(); err == nil && host != "" {
		return host
	}
	return fmt.Sprintf("pid-%d", os.Getpid())
}

func (q *Queue) processingKey() string {
	return processingKeyPrefix + q.workerID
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

// Dequeue blocks up to blockSecs waiting for a job (BLMOVE).
//
// Reliable-queue pattern: BLMOVE atomically pops the oldest job off the main
// queue AND parks it in this worker's processing list. The entry stays there
// until Ack (success) or Retry (failure) removes it — so a worker that crashes
// or is OOM-killed mid-eval leaves the job parked, and DrainProcessing requeues
// it on next startup instead of the submission hanging "pending" forever.
//
// CRITICAL: ctx must NOT have a short deadline — the whole point of BLMOVE is to
// block until a job arrives. The caller should use a background context with no
// deadline, OR a context whose deadline is strictly longer than blockSecs.
//
// We use a BLMOVE timeout (not ctx deadline) for the blocking wait so we can loop
// back and re-check the shutdown signal. blockSecs=5 means: "wait up to 5s, then
// return redis.Nil so the caller can check ctx.Done() and loop."
func (q *Queue) Dequeue(ctx context.Context, blockSecs int) (*EvalJob, error) {
	timeout := time.Duration(blockSecs) * time.Second

	// Using timeout here (not 0) means it returns redis.Nil after blockSecs,
	// which lets the caller re-check the shutdown signal every cycle.
	payload, err := q.rdb.BLMove(ctx, queueKey, q.processingKey(), "RIGHT", "LEFT", timeout).Result()
	if err != nil {
		return nil, err // includes redis.Nil on timeout — caller continues loop
	}

	var job EvalJob
	if err := json.Unmarshal([]byte(payload), &job); err != nil {
		// Poison payload: if it stayed in the processing list, every restart
		// would drain it back onto the main queue and fail again, forever.
		// Quarantine it in the DLQ instead.
		_, txErr := q.rdb.TxPipelined(ctx, func(p redis.Pipeliner) error {
			p.LPush(ctx, deadLetterKey, payload)
			p.LRem(ctx, q.processingKey(), 1, payload)
			return nil
		})
		if txErr != nil {
			return nil, fmt.Errorf("unmarshal eval job (DLQ quarantine also failed: %v): %w", txErr, err)
		}
		return nil, fmt.Errorf("unmarshal eval job (payload quarantined to DLQ): %w", err)
	}
	job.raw = payload
	return &job, nil
}

// Ack removes a successfully processed job from this worker's processing list.
// Call it after the eval result is committed (Retry covers the failure paths).
// If the LREM fails, the entry is redelivered after the next restart —
// duplicate work, never lost work; re-evaluating is safe (UPDATE by ID).
func (q *Queue) Ack(ctx context.Context, job *EvalJob) error {
	if job.raw == "" {
		return nil // job didn't come from Dequeue — nothing parked
	}
	if err := q.rdb.LRem(ctx, q.processingKey(), 1, job.raw).Err(); err != nil {
		return fmt.Errorf("ack lrem: %w", err)
	}
	return nil
}

// DrainProcessing moves every entry left in this worker's processing list back
// onto the main queue. Run once on worker startup: entries can only be there
// if a previous process with the same worker ID died between Dequeue and
// Ack/Retry. Popping LEFT (newest) and pushing RIGHT — the side Dequeue
// consumes from — preserves original FIFO order and puts the recovered jobs,
// which are already the oldest, at the front of the line.
func (q *Queue) DrainProcessing(ctx context.Context) (int, error) {
	moved := 0
	for {
		err := q.rdb.LMove(ctx, q.processingKey(), queueKey, "LEFT", "RIGHT").Err()
		if err == redis.Nil {
			return moved, nil // list empty (or never existed)
		}
		if err != nil {
			return moved, fmt.Errorf("drain processing list: %w", err)
		}
		moved++
	}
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
	// Push + processing-list cleanup in one MULTI/EXEC (all keys share the
	// {queue} hash-tag, so the transaction is single-slot). If it fails, the
	// original entry stays parked and startup drain redelivers it — the job
	// can be duplicated but never lost.
	_, txErr := q.rdb.TxPipelined(ctx, func(p redis.Pipeliner) error {
		p.LPush(ctx, target, b)
		if job.raw != "" {
			p.LRem(ctx, q.processingKey(), 1, job.raw)
		}
		return nil
	})
	if txErr != nil {
		return false, fmt.Errorf("retry push: %w", txErr)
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

// ProcessingDepth returns the number of jobs currently parked in this worker's
// processing list. Normally tracks in-flight concurrency; a non-zero value
// while the worker is idle means orphaned entries awaiting drain/operator.
func (q *Queue) ProcessingDepth(ctx context.Context) (int64, error) {
	return q.rdb.LLen(ctx, q.processingKey()).Result()
}
