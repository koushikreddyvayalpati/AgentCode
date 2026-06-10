package submissions

import (
	"sync"
	"testing"
	"time"
)

func TestResultBusNotifyClosesAllWaiters(t *testing.T) {
	b := NewResultBus(nil) // notify path never touches Redis

	ch1, cancel1 := b.Wait("sub-1")
	ch2, cancel2 := b.Wait("sub-1")
	chOther, cancelOther := b.Wait("sub-2")
	defer cancel1()
	defer cancel2()
	defer cancelOther()

	b.notify("sub-1")

	for i, ch := range []<-chan struct{}{ch1, ch2} {
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatalf("waiter %d for sub-1 not notified", i+1)
		}
	}

	select {
	case <-chOther:
		t.Fatal("waiter for sub-2 must not be notified by sub-1's result")
	default:
	}
}

func TestResultBusCancelRemovesWaiter(t *testing.T) {
	b := NewResultBus(nil)

	ch, cancel := b.Wait("sub-1")
	cancel()
	// Cancel twice — must be safe (handler defers cancel and the loop may
	// also have exited via notify).
	cancel()

	b.notify("sub-1")

	select {
	case <-ch:
		t.Fatal("cancelled waiter must not be notified (channel closed after cancel)")
	default:
	}

	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.waiters) != 0 {
		t.Fatalf("waiters map not cleaned up: %d entries", len(b.waiters))
	}
}

func TestResultBusNotifyAfterCancelDoesNotPanic(t *testing.T) {
	b := NewResultBus(nil)
	_, cancel := b.Wait("sub-1")
	b.notify("sub-1") // closes + removes the waiter
	cancel()          // late cancel must be a no-op, not a double-close
	b.notify("sub-1") // second publish for same id must be a no-op
}

// TestResultBusConcurrent exercises the registration map under parallel
// Wait/cancel/notify — run with -race to catch locking regressions.
func TestResultBusConcurrent(t *testing.T) {
	b := NewResultBus(nil)
	ids := []string{"a", "b", "c", "d"}

	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		id := ids[i%len(ids)]
		wg.Add(2)
		go func() {
			defer wg.Done()
			ch, cancel := b.Wait(id)
			defer cancel()
			select {
			case <-ch:
			case <-time.After(2 * time.Second):
			}
		}()
		go func() {
			defer wg.Done()
			b.notify(id)
		}()
	}
	wg.Wait()
}
