package submissions

import (
	"context"
	"strings"
	"sync"

	"github.com/redis/go-redis/v9"
)

// resultChannelPrefix matches the worker's publish target ("submission:{id}").
const resultChannelPrefix = "submission:"

// ResultBus fans submission-result notifications out from ONE Redis pattern
// subscription to in-process waiters.
//
// Why: the previous design called rdb.Subscribe per SSE request. go-redis
// allocates pub/sub connections outside the connection pool, so 10k concurrent
// /events streams meant 10k Redis connections plus a SUBSCRIBE/UNSUBSCRIBE
// round-trip per request — past the connection limit of any managed Redis long
// before real production load. The bus holds exactly one connection per pod
// (PSUBSCRIBE submission:*) regardless of listener count; registering a waiter
// is a mutex-guarded map insert with zero network I/O.
type ResultBus struct {
	rdb *redis.Client

	mu      sync.Mutex
	waiters map[string][]chan struct{}
}

func NewResultBus(rdb *redis.Client) *ResultBus {
	return &ResultBus{rdb: rdb, waiters: make(map[string][]chan struct{})}
}

// Start consumes the pattern subscription until ctx is cancelled. Run in a
// goroutine from main. go-redis re-issues the PSUBSCRIBE automatically after
// reconnects; messages published during a reconnect window are lost (Redis
// pub/sub is fire-and-forget), which the SSE handler covers by re-polling the
// DB on its heartbeat tick.
func (b *ResultBus) Start(ctx context.Context) {
	pubsub := b.rdb.PSubscribe(ctx, resultChannelPrefix+"*")
	defer pubsub.Close()

	ch := pubsub.Channel()
	for {
		select {
		case <-ctx.Done():
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			b.notify(strings.TrimPrefix(msg.Channel, resultChannelPrefix))
		}
	}
}

// Wait registers interest in one submission ID. The returned channel is closed
// when the result is published. The cancel func must be called (defer it) so an
// abandoned listener doesn't leak its registration.
func (b *ResultBus) Wait(submissionID string) (<-chan struct{}, func()) {
	ch := make(chan struct{})
	b.mu.Lock()
	b.waiters[submissionID] = append(b.waiters[submissionID], ch)
	b.mu.Unlock()

	cancel := func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		ws := b.waiters[submissionID]
		for i, w := range ws {
			if w == ch {
				ws[i] = ws[len(ws)-1]
				ws = ws[:len(ws)-1]
				break
			}
		}
		if len(ws) == 0 {
			delete(b.waiters, submissionID)
		} else {
			b.waiters[submissionID] = ws
		}
	}
	return ch, cancel
}

// notify closes every waiter channel for id and clears the registration.
// Close-once is guaranteed: channels are removed from the map under the same
// mutex that notify holds, so a second publish for the same id finds nothing.
func (b *ResultBus) notify(id string) {
	b.mu.Lock()
	ws := b.waiters[id]
	delete(b.waiters, id)
	b.mu.Unlock()
	for _, ch := range ws {
		close(ch)
	}
}
