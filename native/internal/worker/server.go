package worker

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"sync"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
	"streamcatch/internal/protocol"
)

const (
	maxClients  = 32
	maxInFlight = 16
	maxList     = protocol.MaxMessage - 64<<10
)

var Version = "0.1.0"

var errQueued = errors.New("reply already queued")

// client is one connection. Closing it never affects jobs.
type client struct {
	conn net.Conn
	out  chan []byte
	once sync.Once
	gone chan struct{}
}

func (c *client) close() { c.once.Do(func() { close(c.gone); c.conn.Close() }) }

// jobView is what clients see. It leaves out media URLs, which may contain access tokens.
type jobView struct {
	domain.Job
	Source struct {
		Title     string `json:"title"`
		PageURL   string `json:"pageUrl"`
		Thumbnail string `json:"thumbnail,omitempty"`
	} `json:"source"`
}

func view(j *domain.Job) jobView {
	v := jobView{Job: *j}
	v.Source.Title, v.Source.PageURL, v.Source.Thumbnail = j.Source.Title, j.Source.PageURL, j.Source.Thumbnail
	return v
}

func envelope(e protocol.Envelope, payload any) []byte {
	e.V = protocol.Version
	if payload != nil {
		e.Payload, _ = json.Marshal(payload)
	}
	b, _ := json.Marshal(e)
	return b
}

func (s *Service) publishLocked(event string, j *domain.Job) {
	s.broadcastLocked(protocol.Envelope{Type: event, JobID: j.ID, Revision: j.Revision}, map[string]any{"job": view(j)})
}

func (s *Service) broadcastLocked(e protocol.Envelope, payload any) {
	if len(s.subs) == 0 {
		return
	}
	b := envelope(e, payload)
	for c := range s.subs {
		select {
		case c.out <- b:
		default: // too slow: disconnect it, and it takes a new snapshot when it returns
			delete(s.subs, c)
			go c.close()
		}
	}
}

func (s *Service) Serve(conn net.Conn) {
	c := &client{conn: conn, out: make(chan []byte, 256), gone: make(chan struct{})}
	ctx, cancel := context.WithCancel(s.ctx)
	defer func() {
		cancel()
		s.mu.Lock()
		delete(s.subs, c)
		s.mu.Unlock()
		c.close()
	}()
	go func() {
		defer c.close()
		for {
			select {
			case b := <-c.out:
				conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
				if protocol.WriteFrame(conn, b) != nil {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	slots := make(chan struct{}, maxInFlight)
	for {
		b, err := protocol.ReadFrame(conn)
		if err != nil {
			return
		}
		slots <- struct{}{}
		go func() {
			defer func() { <-slots }()
			reply := s.handle(ctx, c, b)
			if reply == nil {
				return
			}
			select {
			case c.out <- reply:
			case <-c.gone:
			}
		}()
	}
}

func problem(err error) *protocol.Error {
	var d *domain.Error
	if errors.As(err, &d) {
		return &protocol.Error{Code: d.Code, Message: d.Message, Retryable: d.Retryable}
	}
	slog.Error("unexpected error", "error", err)
	return &protocol.Error{Code: "INTERNAL_ERROR", Message: "Something went wrong in the download worker", Retryable: true}
}

func (s *Service) handle(ctx context.Context, c *client, b []byte) []byte {
	e, perr := protocol.ParseEnvelope(b)
	if perr != nil {
		r := protocol.Envelope{Type: "GET_STATUS", Error: perr}
		if e != nil {
			r.Type, r.RequestID = e.Type, e.RequestID
		}
		return envelope(r, nil)
	}
	reply := protocol.Envelope{Type: e.Type, RequestID: e.RequestID, JobID: e.JobID}
	payload, err := s.dispatch(ctx, c, e, &reply)
	if err == errQueued {
		return nil
	}
	if err != nil {
		reply.Error = problem(err)
		payload = nil
	}
	return envelope(reply, payload)
}

func (s *Service) dispatch(ctx context.Context, c *client, e *protocol.Envelope, reply *protocol.Envelope) (any, error) {
	job := func(j *domain.Job, err error) (any, error) {
		if err != nil {
			return nil, err
		}
		reply.JobID, reply.Revision = j.ID, j.Revision
		return map[string]any{"job": view(j)}, nil
	}
	invalid := domain.Err("INVALID_MESSAGE", "Invalid "+e.Type+" payload")
	switch e.Type {
	case "GET_STATUS":
		return map[string]any{"worker": map[string]any{"available": true, "version": Version, "pid": os.Getpid(), "epoch": s.epoch, "protocolVersions": []int{protocol.Version}}}, nil
	case "CHECK_DEPENDENCIES":
		return map[string]any{"dependencies": s.dependencies(ctx)}, nil
	case "EXTRACT_VIDEO", "LIST_FORMATS":
		var p struct {
			Source  protocol.Source `json:"source"`
			Refresh bool            `json:"refresh"`
		}
		if protocol.Strict(e.Payload, &p) != nil {
			return nil, invalid
		}
		m, err := s.Extract(ctx, domain.VideoSource{URL: p.Source.URL, Kind: domain.SourceKind(p.Source.Kind), PageURL: p.Source.PageURL, Title: p.Source.Title}, p.Refresh)
		return m, err
	case "START_DOWNLOAD":
		p, perr := protocol.ParseStart(e.Payload)
		if perr != nil {
			return nil, domain.Err(perr.Code, perr.Message)
		}
		return job(s.Submit(ctx, *p))
	case "CANCEL_DOWNLOAD":
		return job(s.Cancel(e.JobID))
	case "RETRY_DOWNLOAD":
		return job(s.Retry(e.JobID))
	case "PAUSE_DOWNLOAD":
		return job(s.Pause(e.JobID))
	case "RESUME_DOWNLOAD":
		return job(s.Resume(e.JobID))
	case "REMOVE_DOWNLOAD", "CLEAR_COMPLETED":
		if (e.Type == "REMOVE_DOWNLOAD") != (e.JobID != "") {
			return nil, invalid
		}
		n, err := s.Remove(e.JobID)
		return map[string]any{"removed": n}, err
	case "OPEN_FILE", "OPEN_FOLDER":
		return map[string]any{}, s.Open(e.JobID, e.Type == "OPEN_FOLDER")
	case "GET_DOWNLOAD_DETAILS":
		return job(s.Job(e.JobID))
	case "GET_DOWNLOADS":
		var p struct{ Limit, Offset int }
		if len(e.Payload) > 0 && protocol.Strict(e.Payload, &p) != nil || p.Limit < 0 || p.Offset < 0 {
			return nil, invalid
		}
		if p.Limit == 0 || p.Limit > 100 {
			p.Limit = 50
		}
		// Subscribing and reading under one lock leaves no gap between snapshot and events.
		s.mu.Lock()
		defer s.mu.Unlock()
		jobs, total, rev, err := s.repo.List(p.Limit, p.Offset)
		if err != nil {
			return nil, err
		}
		s.subs[c] = true
		reply.Revision = rev
		views, size := []json.RawMessage{}, 0
		for i := range jobs {
			b, _ := json.Marshal(view(&jobs[i]))
			if size += len(b) + 1; size > maxList && i > 0 {
				break // the client asks for the rest
			}
			views = append(views, b)
		}
		// The reply is queued before the lock is released, so no event can overtake it.
		select {
		case c.out <- envelope(*reply, map[string]any{"jobs": views, "total": total, "epoch": s.epoch}):
			return nil, errQueued
		default:
			return nil, domain.Err("BUSY", "Too many unread messages")
		}
	case "GET_SETTINGS":
		return s.Settings(), nil
	case "UPDATE_SETTINGS":
		return s.ChangeSettings(e.Payload)
	}
	return nil, domain.Err("NOT_IMPLEMENTED", e.Type+" is not available in this version")
}

func (s *Service) dependencies(ctx context.Context) []map[string]any {
	out := []map[string]any{}
	for _, t := range []struct{ name, path, flag string }{{"ffmpeg", s.cfg.FFmpeg, "-version"}, {"ffprobe", s.cfg.FFprobe, "-version"}, {"yt-dlp", s.cfg.YtDlp, "--version"}, {"node", s.cfg.Node, "--version"}} {
		cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		var v firstLine
		cmd := exec.Command(t.path, t.flag)
		cmd.Stdout = &v
		err := platform.Run(cctx, cmd)
		cancel()
		out = append(out, map[string]any{"name": t.name, "ok": err == nil, "version": v.String()})
	}
	return out
}

type firstLine struct {
	b    []byte
	done bool
}

func (f *firstLine) Write(p []byte) (int, error) {
	for _, c := range p {
		if c == '\n' || c == '\r' || len(f.b) > 120 {
			f.done = true
		}
		if !f.done {
			f.b = append(f.b, c)
		}
	}
	return len(p), nil
}
func (f *firstLine) String() string { return string(f.b) }

// Listen serves connections until the listener closes.
func (s *Service) Listen(l net.Listener, admit func(net.Conn) error) {
	slots := make(chan struct{}, maxClients)
	for {
		conn, err := l.Accept()
		if err != nil {
			if s.ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			time.Sleep(50 * time.Millisecond)
			continue
		}
		if err := admit(conn); err != nil {
			slog.Warn("connection refused", "error", err)
			conn.Close()
			continue
		}
		select {
		case slots <- struct{}{}:
			go func() { defer func() { <-slots }(); s.Serve(conn) }()
		default:
			conn.Close()
		}
	}
}
