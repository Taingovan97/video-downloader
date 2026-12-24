package host

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"streamcatch/internal/protocol"
)

func TestCheckOrigin(t *testing.T) {
	ok := []string{"chrome-extension://abcdefghijklmnopabcdefghijklmnop/"}
	if err := CheckOrigin([]string{ok[0], "--parent-window=0"}, ok); err != nil {
		t.Error(err)
	}
	for _, a := range [][]string{{}, {"chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/"}, {"https://evil.example/"}, {"--parent-window=0", ok[0]}} {
		if CheckOrigin(a, ok) == nil {
			t.Errorf("%v must be refused", a)
		}
	}
}

type chrome struct {
	t    *testing.T
	w    *io.PipeWriter
	msgs chan protocol.Envelope
	done chan error
}

func start(t *testing.T, dial func(context.Context) (net.Conn, error)) *chrome {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	c := &chrome{t, inW, make(chan protocol.Envelope, 50), make(chan error, 1)}
	go func() { c.done <- (&Host{Dial: dial}).Run(inR, outW); outW.Close() }()
	go func() {
		for {
			b, err := protocol.ReadFrame(outR)
			if err != nil {
				close(c.msgs)
				return
			}
			var e protocol.Envelope
			json.Unmarshal(b, &e)
			c.msgs <- e
		}
	}()
	return c
}
func (c *chrome) send(typ, id string) {
	b, _ := json.Marshal(protocol.Envelope{V: 1, Type: typ, RequestID: id})
	go protocol.WriteFrame(c.w, b)
}
func (c *chrome) until(match func(protocol.Envelope) bool) protocol.Envelope {
	c.t.Helper()
	for {
		select {
		case e, ok := <-c.msgs:
			if !ok {
				c.t.Fatal("host ended")
			}
			if match(e) {
				return e
			}
		case <-time.After(5 * time.Second):
			c.t.Fatal("no matching message")
		}
	}
}
func id(s string) func(protocol.Envelope) bool {
	return func(e protocol.Envelope) bool { return e.RequestID == s }
}

func TestReportsMissingWorkerThenReconnects(t *testing.T) { // AC-09, LC-04
	var mu sync.Mutex
	up := false
	var conns []net.Conn
	c := start(t, func(context.Context) (net.Conn, error) {
		mu.Lock()
		defer mu.Unlock()
		if !up {
			return nil, errors.New("no pipe")
		}
		a, b := net.Pipe()
		conns = append(conns, b)
		go func() {
			for {
				m, err := protocol.ReadFrame(b)
				if err != nil {
					return
				}
				protocol.WriteFrame(b, m)
			}
		}()
		return a, nil
	})
	c.send("GET_STATUS", "1")
	var p struct {
		Host, Worker struct{ Available bool }
	}
	e := c.until(id("1"))
	json.Unmarshal(e.Payload, &p)
	if !p.Host.Available || p.Worker.Available || e.Error == nil || e.Error.Code != "WORKER_UNAVAILABLE" {
		t.Errorf("status %+v %s", e, e.Payload)
	}
	c.send("GET_DOWNLOADS", "2")
	if e := c.until(id("2")); e.Error == nil || e.Error.Code != "WORKER_UNAVAILABLE" || !e.Error.Retryable {
		t.Errorf("%+v", e.Error)
	}
	mu.Lock()
	up = true
	mu.Unlock()
	// The host pauses between its attempts. A request must not fail because of that pause once the worker runs.
	c.send("GET_DOWNLOADS", "3")
	if e := c.until(id("3")); e.Error != nil {
		t.Fatalf("request right after the start of the worker: %+v", e.Error)
	}
	mu.Lock()
	conns[0].Close()
	mu.Unlock()
	c.until(func(e protocol.Envelope) bool { return string(e.Payload) == `{"connected":false}` })
	c.until(func(e protocol.Envelope) bool { return string(e.Payload) == `{"connected":true}` })
	c.w.Close()
	select {
	case <-c.done:
	case <-time.After(3 * time.Second):
		t.Fatal("host must exit when Chrome closes the port")
	}
}

func TestRejectsInvalidRequests(t *testing.T) {
	c := start(t, func(context.Context) (net.Conn, error) { return nil, errors.New("x") })
	for _, typ := range []string{"SHUTDOWN", "DOWNLOAD_PROGRESS"} {
		c.send(typ, typ)
		if e := c.until(id(typ)); e.Error == nil || e.Error.Code != "INVALID_MESSAGE" {
			t.Errorf("%s: %+v", typ, e.Error)
		}
	}
	go c.w.Write([]byte{255, 255, 255, 255})
	if err := <-c.done; err == nil {
		t.Error("an invalid frame must end the connection")
	}
}
