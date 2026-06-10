package submissions

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

// newTestQueue spins up an in-process miniredis and returns a Queue pinned to
// a fixed worker ID so processing-list keys are deterministic across tests.
func newTestQueue(t *testing.T) *Queue {
	t.Helper()
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { rdb.Close() })
	return &Queue{rdb: rdb, workerID: "test-worker"}
}

func mustLLen(t *testing.T, q *Queue, key string) int64 {
	t.Helper()
	n, err := q.rdb.LLen(context.Background(), key).Result()
	if err != nil {
		t.Fatalf("llen %s: %v", key, err)
	}
	return n
}

func TestDequeueParksJobInProcessingList(t *testing.T) {
	q := newTestQueue(t)
	ctx := context.Background()

	want := EvalJob{SubmissionID: "sub-1", UserID: "u-1", ProblemID: "p-1", Content: "answer", SubmissionType: "text"}
	if err := q.Enqueue(ctx, want); err != nil {
		t.Fatalf("enqueue: %v", err)
	}

	job, err := q.Dequeue(ctx, 1)
	if err != nil {
		t.Fatalf("dequeue: %v", err)
	}
	if job.SubmissionID != want.SubmissionID || job.Content != want.Content {
		t.Fatalf("job round-trip mismatch: got %+v", job)
	}
	if job.raw == "" {
		t.Fatal("dequeued job must carry its raw payload for later Ack/Retry LREM")
	}

	// Reliable-queue invariant: the job left the main queue but is parked in
	// this worker's processing list until Ack or Retry.
	if n := mustLLen(t, q, queueKey); n != 0 {
		t.Fatalf("main queue should be empty after dequeue, has %d", n)
	}
	if n := mustLLen(t, q, q.processingKey()); n != 1 {
		t.Fatalf("processing list should hold the in-flight job, has %d", n)
	}
}

func TestDequeueTimeoutReturnsRedisNil(t *testing.T) {
	q := newTestQueue(t)

	_, err := q.Dequeue(context.Background(), 1)
	if !errors.Is(err, redis.Nil) {
		t.Fatalf("empty-queue dequeue must return redis.Nil for the caller's loop, got %v", err)
	}
}

func TestAckRemovesProcessingEntry(t *testing.T) {
	q := newTestQueue(t)
	ctx := context.Background()

	if err := q.Enqueue(ctx, EvalJob{SubmissionID: "sub-1"}); err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	job, err := q.Dequeue(ctx, 1)
	if err != nil {
		t.Fatalf("dequeue: %v", err)
	}

	if err := q.Ack(ctx, job); err != nil {
		t.Fatalf("ack: %v", err)
	}
	if n := mustLLen(t, q, q.processingKey()); n != 0 {
		t.Fatalf("processing list should be empty after ack, has %d", n)
	}
}

func TestAckWithoutDequeueIsNoOp(t *testing.T) {
	q := newTestQueue(t)

	// A job that never went through Dequeue has no raw payload and nothing
	// parked — Ack must not error.
	if err := q.Ack(context.Background(), &EvalJob{SubmissionID: "sub-1"}); err != nil {
		t.Fatalf("ack of non-dequeued job must be a no-op, got %v", err)
	}
}

func TestRetryRequeuesAndClearsProcessing(t *testing.T) {
	q := newTestQueue(t)
	ctx := context.Background()

	if err := q.Enqueue(ctx, EvalJob{SubmissionID: "sub-1"}); err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	job, err := q.Dequeue(ctx, 1)
	if err != nil {
		t.Fatalf("dequeue: %v", err)
	}

	requeued, err := q.Retry(ctx, *job, errors.New("claude 500"))
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if !requeued {
		t.Fatal("first failure must requeue, not DLQ")
	}
	if n := mustLLen(t, q, q.processingKey()); n != 0 {
		t.Fatalf("retry must clear the processing entry, has %d", n)
	}
	if n := mustLLen(t, q, deadLetterKey); n != 0 {
		t.Fatalf("first failure must not touch the DLQ, has %d", n)
	}

	again, err := q.Dequeue(ctx, 1)
	if err != nil {
		t.Fatalf("dequeue requeued job: %v", err)
	}
	if again.Attempts != 1 || again.LastError != "claude 500" {
		t.Fatalf("requeued job must record attempt + last error: %+v", again)
	}
}

func TestRetryShipsToDeadLetterAtMaxAttempts(t *testing.T) {
	q := newTestQueue(t)
	ctx := context.Background()

	if err := q.Enqueue(ctx, EvalJob{SubmissionID: "sub-1", Attempts: MaxAttempts - 1}); err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	job, err := q.Dequeue(ctx, 1)
	if err != nil {
		t.Fatalf("dequeue: %v", err)
	}

	requeued, err := q.Retry(ctx, *job, errors.New("still broken"))
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if requeued {
		t.Fatal("job at MaxAttempts must go to the DLQ, not back on the queue")
	}
	if n := mustLLen(t, q, deadLetterKey); n != 1 {
		t.Fatalf("DLQ should hold the exhausted job, has %d", n)
	}
	if n := mustLLen(t, q, queueKey); n != 0 {
		t.Fatalf("main queue must stay empty on DLQ, has %d", n)
	}
	if n := mustLLen(t, q, q.processingKey()); n != 0 {
		t.Fatalf("DLQ retry must clear the processing entry, has %d", n)
	}
}

// TestDrainProcessingRequeuesOrphans simulates a worker crash: two jobs are
// dequeued (parked in processing) and never acked. A restart drains them back
// onto the main queue in original FIFO order.
func TestDrainProcessingRequeuesOrphans(t *testing.T) {
	q := newTestQueue(t)
	ctx := context.Background()

	for _, id := range []string{"sub-A", "sub-B"} {
		if err := q.Enqueue(ctx, EvalJob{SubmissionID: id}); err != nil {
			t.Fatalf("enqueue %s: %v", id, err)
		}
	}
	for i := 0; i < 2; i++ {
		if _, err := q.Dequeue(ctx, 1); err != nil {
			t.Fatalf("dequeue %d: %v", i, err)
		}
	}
	// Crash here: no Ack, no Retry. Both jobs sit in the processing list.

	moved, err := q.DrainProcessing(ctx)
	if err != nil {
		t.Fatalf("drain: %v", err)
	}
	if moved != 2 {
		t.Fatalf("drain should recover 2 orphans, got %d", moved)
	}
	if n := mustLLen(t, q, q.processingKey()); n != 0 {
		t.Fatalf("processing list should be empty after drain, has %d", n)
	}

	for _, wantID := range []string{"sub-A", "sub-B"} {
		job, err := q.Dequeue(ctx, 1)
		if err != nil {
			t.Fatalf("dequeue after drain: %v", err)
		}
		if job.SubmissionID != wantID {
			t.Fatalf("drain must preserve FIFO order: want %s, got %s", wantID, job.SubmissionID)
		}
	}
}

func TestDrainProcessingEmptyList(t *testing.T) {
	q := newTestQueue(t)

	moved, err := q.DrainProcessing(context.Background())
	if err != nil {
		t.Fatalf("drain of missing list must not error: %v", err)
	}
	if moved != 0 {
		t.Fatalf("nothing to drain, got %d", moved)
	}
}

// TestDequeuePoisonPayloadQuarantinedToDLQ: a payload that fails to unmarshal
// must not stay in the processing list — startup drain would requeue it and
// the worker would choke on it forever. It goes to the DLQ instead.
func TestDequeuePoisonPayloadQuarantinedToDLQ(t *testing.T) {
	q := newTestQueue(t)
	ctx := context.Background()

	if err := q.rdb.LPush(ctx, queueKey, "{not-json").Err(); err != nil {
		t.Fatalf("lpush poison: %v", err)
	}

	if _, err := q.Dequeue(ctx, 1); err == nil {
		t.Fatal("poison payload must surface an unmarshal error")
	}
	if n := mustLLen(t, q, q.processingKey()); n != 0 {
		t.Fatalf("poison payload must not remain in processing, has %d", n)
	}
	if n := mustLLen(t, q, deadLetterKey); n != 1 {
		t.Fatalf("poison payload must land in the DLQ, has %d", n)
	}
}

func TestWorkerIDFromEnv(t *testing.T) {
	t.Setenv("FLY_ALLOC_ID", "alloc-1234")
	if got := WorkerIDFromEnv(); got != "alloc-1234" {
		t.Fatalf("FLY_ALLOC_ID must win: got %q", got)
	}

	t.Setenv("FLY_ALLOC_ID", "")
	host, _ := os.Hostname()
	if got := WorkerIDFromEnv(); host != "" && got != host {
		t.Fatalf("hostname fallback: want %q, got %q", host, got)
	}
}
