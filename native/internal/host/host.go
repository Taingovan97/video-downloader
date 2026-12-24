// Package host relays validated messages between Chrome and the worker. It owns no jobs and starts no processes.
package host

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"slices"
	"sync"
	"time"

	"streamcatch/internal/protocol"
)

type Host struct {
	Dial func(context.Context) (net.Conn, error)

	outMu   sync.Mutex
	out     io.Writer
	mu      sync.Mutex
	worker  net.Conn
	pending map[string]string  // request ID -> type, awaiting the worker
	wake    chan chan struct{} // asks maintain to end its pause; the sent channel closes after the attempt
}

// CheckOrigin validates the caller that Chrome passes as the first argument.
func CheckOrigin(args, allowed []string) error {
	if len(args) == 0 || !slices.Contains(allowed, args[0]) {
		return errors.New("caller is not an allowed extension; reinstall with the correct extension ID")
	}
	return nil
}

func (h *Host) send(e protocol.Envelope, payload any) error {
	e.V = protocol.Version
	if payload != nil {
		e.Payload, _ = json.Marshal(payload)
	}
	b, _ := json.Marshal(e)
	return h.write(b)
}
func (h *Host) write(b []byte) error {
	h.outMu.Lock()
	defer h.outMu.Unlock()
	return protocol.WriteFrame(h.out, b)
}

func (h *Host) unavailable(typ, id string) {
	e := protocol.Envelope{Type: typ, RequestID: id, Error: &protocol.Error{Code: "WORKER_UNAVAILABLE", Retryable: true,
		Message: "The download worker is not running. Start it with scripts\\worker.ps1 -Action Start"}}
	if typ == "GET_STATUS" {
		h.send(e, map[string]any{"host": map[string]bool{"available": true}, "worker": map[string]bool{"available": false}})
		return
	}
	h.send(e, nil)
}

// Run relays until Chrome closes stdin. Ending it only drops this connection to the worker.
func (h *Host) Run(in io.Reader, out io.Writer) error {
	h.out, h.pending, h.wake = out, map[string]string{}, make(chan chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	first := make(chan struct{})
	wg.Add(1)
	go func() { defer wg.Done(); h.maintain(ctx, first) }()
	defer func() {
		cancel()
		h.mu.Lock()
		if h.worker != nil {
			h.worker.Close()
		}
		h.mu.Unlock()
		wg.Wait()
	}()
	<-first
	for {
		b, err := protocol.ReadFrame(in)
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		e, perr := protocol.ParseEnvelope(b)
		if perr == nil && !slices.Contains(protocol.Requests, e.Type) {
			perr = &protocol.Error{Code: "INVALID_MESSAGE", Message: "Unknown request"}
		}
		if perr != nil {
			r := protocol.Envelope{Type: "GET_STATUS", Error: perr}
			if e != nil {
				r.Type, r.RequestID = e.Type, e.RequestID
			}
			h.send(r, nil)
			continue
		}
		h.tryNow()
		h.mu.Lock()
		w := h.worker
		if w != nil {
			h.pending[e.RequestID] = e.Type
		}
		h.mu.Unlock()
		if w == nil {
			h.unavailable(e.Type, e.RequestID)
			continue
		}
		w.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if protocol.WriteFrame(w, b) != nil {
			w.Close() // maintain answers pending requests and reconnects
		}
	}
}

// maintain keeps one worker connection open and reports changes, so the extension knows when to take a new snapshot.
func (h *Host) maintain(ctx context.Context, first chan struct{}) {
	var once sync.Once
	delay := 250 * time.Millisecond
	var asked chan struct{} // closed once the attempt that a request asked for has ended
	answer := func() {
		if asked != nil {
			close(asked)
			asked = nil
		}
	}
	defer answer()
	for ctx.Err() == nil {
		dctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		conn, err := h.Dial(dctx)
		cancel()
		if err != nil {
			answer()
			once.Do(func() { close(first) })
			select {
			case <-ctx.Done():
				return
			case asked = <-h.wake:
			case <-time.After(delay):
				delay = min(delay*2, 5*time.Second)
			}
			continue
		}
		delay = 250 * time.Millisecond
		h.mu.Lock()
		h.worker = conn
		h.mu.Unlock()
		answer()
		if ctx.Err() != nil {
			conn.Close()
			return
		}
		h.send(protocol.Envelope{Type: "WORKER_CONNECTION_CHANGED"}, map[string]bool{"connected": true})
		once.Do(func() { close(first) })
		h.relay(conn)
		h.mu.Lock()
		h.worker = nil
		lost := h.pending
		h.pending = map[string]string{}
		h.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		for id, typ := range lost {
			h.unavailable(typ, id)
		}
		h.send(protocol.Envelope{Type: "WORKER_CONNECTION_CHANGED"}, map[string]bool{"connected": false})
	}
}

// tryNow connects without waiting for the pause between two attempts, so that a request works as soon as the worker runs.
func (h *Host) tryNow() {
	limit := time.After(2 * time.Second)
	for {
		h.mu.Lock()
		connected := h.worker != nil
		h.mu.Unlock()
		if connected {
			return
		}
		done := make(chan struct{})
		select {
		case h.wake <- done:
			<-done
			return
		case <-time.After(20 * time.Millisecond): // an attempt is under way
		case <-limit:
			return
		}
	}
}

func (h *Host) relay(conn net.Conn) {
	defer conn.Close()
	for {
		b, err := protocol.ReadFrame(conn)
		if err != nil {
			return
		}
		e, perr := protocol.ParseEnvelope(b)
		if perr != nil {
			return
		}
		h.mu.Lock()
		delete(h.pending, e.RequestID)
		h.mu.Unlock()
		if h.write(b) != nil {
			return
		}
	}
}
