package downloader

import (
	"context"
	"sync"
	"time"
)

// Limiter shares one speed limit between all transfers. The zero value does not limit.
type Limiter struct {
	mu   sync.Mutex
	rate int64 // bytes per second, 0 = unlimited
	free time.Time
}

func (l *Limiter) Set(rate int64) {
	l.mu.Lock()
	l.rate, l.free = rate, time.Time{}
	l.mu.Unlock()
}

// Wait returns when n more bytes may be used. It waits in short steps, so a changed limit applies at once.
func (l *Limiter) Wait(ctx context.Context, n int) error {
	l.mu.Lock()
	rate := l.rate
	if rate == 0 {
		l.mu.Unlock()
		return nil
	}
	now := time.Now()
	if l.free.Before(now) {
		l.free = now
	}
	until := l.free
	l.free = l.free.Add(time.Duration(float64(n) / float64(rate) * float64(time.Second)))
	l.mu.Unlock()
	for {
		d := time.Until(until)
		if d <= 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-time.After(min(d, 200*time.Millisecond)):
		}
		l.mu.Lock()
		changed := l.rate != rate
		l.mu.Unlock()
		if changed {
			return nil
		}
	}
}
