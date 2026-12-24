// Package downloader streams a track to disk with retry, resume and expiry handling.
package downloader

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/extractor"
	"streamcatch/internal/media"
	"streamcatch/internal/netguard"
)

type Policy struct {
	MaxRetries int
	Base, Max  time.Duration
}

type Request struct {
	Track    *extractor.Track
	Path     string
	Refresh  func(context.Context) (*extractor.Track, error) // re-resolves the same format after its URLs expire
	Progress func(done, total int64)                         // total is 0 when unknown
	// Resumable reports whether an interrupted transfer could continue. Only called for tracks of one part.
	Resumable func(bool)
}

type Downloader struct {
	Client *http.Client
	Policy Policy
	Limit  *Limiter                  // may be nil
	Wrap   func(io.Writer) io.Writer // test seam for storage faults
}

const (
	stall         = 45 * time.Second
	maxRetryAfter = 2 * time.Minute
	maxRefreshes  = 5       // without new data in between
	goodProgress  = 1 << 20 // new bytes after which the count of retries starts again
)

// journal records how much of the file is trustworthy. Bytes after Base belong to part Next and are
// only reused when the server confirms the same Validator.
type journal struct {
	FormatID  string
	Parts     int
	Next      int
	Base      int64
	Validator string
	Size      int64 // of the whole track, 0 = unknown
}

type transfer struct {
	d    *Downloader
	r    Request
	f    *os.File
	w    io.Writer
	j    journal
	size int64
	high int64 // most bytes ever held in this run; data fetched twice is not progress
}

func (d *Downloader) Fetch(ctx context.Context, r Request) error {
	f, err := os.OpenFile(r.Path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return storage(err)
	}
	defer f.Close()
	t := &transfer{d: d, r: r, f: f, w: f}
	if d.Wrap != nil {
		t.w = d.Wrap(f)
	}
	fresh := journal{FormatID: r.Track.FormatID, Parts: len(r.Track.Parts), Size: r.Track.Size}
	if b, err := os.ReadFile(r.Path + ".journal"); err != nil || json.Unmarshal(b, &t.j) != nil || t.j.FormatID != fresh.FormatID || t.j.Parts != fresh.Parts || t.j.Size != fresh.Size {
		t.j = fresh
	}
	st, err := f.Stat()
	if err != nil {
		return storage(err)
	}
	if t.size = st.Size(); t.size < t.j.Base {
		t.j = fresh
	}
	if t.j.Validator == "" {
		t.size = t.j.Base
	}
	if err := t.truncate(t.size); err != nil {
		return err
	}
	refreshes, seen := 0, int64(0)
	t.high = t.size
	for t.j.Next < t.j.Parts {
		err := t.part(ctx)
		var de *domain.Error
		if errors.As(err, &de) && de.Code == "EXPIRED_OR_FORBIDDEN" && r.Refresh != nil && (refreshes < maxRefreshes || t.high > seen) {
			if t.high > seen {
				refreshes, seen = 0, t.high
			}
			refreshes++
			before := t.r.Track.Parts[t.j.Next].URL
			fresh, rerr := r.Refresh(ctx)
			if rerr != nil {
				return rerr
			}
			if len(fresh.Parts) != t.j.Parts || fresh.Size != t.j.Size {
				return domain.Err("RESELECT_REQUIRED", "The source changed while downloading. Choose a format again")
			}
			if fresh.Parts[t.j.Next].URL == before {
				return err // a refresh that yields the same link cannot help
			}
			t.r.Track = fresh
			continue
		}
		if err != nil {
			return err
		}
	}
	return storage(f.Sync())
}

func storage(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, syscall.Errno(112)) || errors.Is(err, syscall.Errno(39)) { // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
		return &domain.Error{Code: "STORAGE_FULL", Message: "The disk is full. Free some space and retry", Cause: err}
	}
	return &domain.Error{Code: "STORAGE_ERROR", Message: "The download folder cannot be written", Cause: err}
}

func (t *transfer) truncate(n int64) error {
	if err := t.f.Truncate(n); err != nil {
		return storage(err)
	}
	_, err := t.f.Seek(n, io.SeekStart)
	t.size = n
	return storage(err)
}

func (t *transfer) save() error {
	b, _ := json.Marshal(t.j)
	tmp := t.r.Path + ".journal.tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return storage(err)
	}
	return storage(os.Rename(tmp, t.r.Path+".journal"))
}

// pause is the time before another attempt: longer each time, and never shorter than the server asked for. Servers that limit
// requests may ask for one second and still refuse the next request.
func (p Policy) pause(try int, asked time.Duration) time.Duration {
	wait := min(p.Base<<min(try, 20), p.Max)
	return max(asked, wait/2+rand.N(wait/2+1))
}

// part downloads the next part, retrying transient failures with exponential backoff and jitter.
func (t *transfer) part(ctx context.Context) error {
	for try, mark := 0, t.high; ; try++ {
		wait, err := t.attempt(ctx)
		if err == nil && t.r.Track.CheckParts {
			err = t.checkPart()
		}
		if err == nil {
			t.j.Next, t.j.Base, t.j.Validator = t.j.Next+1, t.size, ""
			return t.save()
		}
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		if t.high-mark >= goodProgress {
			try, mark = 0, t.high
		}
		var de *domain.Error
		if !errors.As(err, &de) || !de.Retryable || try >= t.d.Policy.MaxRetries {
			return err
		}
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-time.After(t.d.Policy.pause(try, wait)):
		}
	}
}

// checkPart rejects error pages and empty bodies delivered as segments. Demuxers skip them silently,
// which would leave a gap that neither the duration nor the decoder reveals.
func (t *transfer) checkPart() error {
	b := make([]byte, 512)
	n, _ := t.f.ReadAt(b, t.j.Base)
	if n = min(n, int(t.size-t.j.Base)); media.IsSegment(b[:n]) {
		return nil
	}
	t.j.Validator = "" // discard these bytes on the next attempt
	return &domain.Error{Code: "CORRUPT_SEGMENT", Message: "The server sent something other than media for part of the video", Retryable: true}
}

func validator(h http.Header) string {
	if e := h.Get("ETag"); e != "" && !strings.HasPrefix(e, "W/") {
		return e
	}
	return h.Get("Last-Modified")
}

func network(cause error, msg string) error {
	return &domain.Error{Code: "NETWORK_ERROR", Message: msg, Retryable: true, Cause: cause}
}

func (t *transfer) attempt(parent context.Context) (retryAfter time.Duration, err error) {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	watchdog := time.AfterFunc(stall, func() { cancel(errors.New("no data received")) })
	defer watchdog.Stop()

	p := t.r.Track.Parts[t.j.Next]
	if err := netguard.CheckURL(p.URL); err != nil {
		return 0, err
	}
	have := t.size - t.j.Base
	if have > 0 && t.j.Validator == "" {
		if err := t.truncate(t.j.Base); err != nil {
			return 0, err
		}
		have = 0
	}
	req, err := http.NewRequestWithContext(ctx, "GET", p.URL, nil)
	if err != nil {
		return 0, domain.Err("BLOCKED_DESTINATION", "Invalid URL")
	}
	from := p.Offset + have
	ranged := have > 0 || p.Limit > 0
	if ranged {
		end := ""
		if p.Limit > 0 {
			end = strconv.FormatInt(p.Offset+p.Limit-1, 10)
		}
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-%s", from, end))
		if have > 0 {
			req.Header.Set("If-Range", t.j.Validator)
		}
	}
	res, err := t.d.Client.Do(req)
	if err != nil {
		return 0, extractor.NetError(err)
	}
	defer res.Body.Close()

	want := int64(-1)  // bytes this response must deliver
	whole := int64(-1) // bytes that complete a part with a known length
	switch {
	case res.StatusCode == 206 && ranged:
		var a, b int64
		if n, _ := fmt.Sscanf(res.Header.Get("Content-Range"), "bytes %d-%d", &a, &b); n != 2 || a != from || b < a {
			return 0, domain.Err("INVALID_RANGE_RESPONSE", "The server returned a different part of the file than requested")
		}
		if v := validator(res.Header); have > 0 && v != "" && v != t.j.Validator {
			t.j.Validator = ""
			return time.Millisecond, network(nil, "The file changed on the server")
		}
		if want = b - a + 1; p.Limit > 0 {
			whole = p.Limit - have // a server may send less than was asked for
		}
	case res.StatusCode == 200:
		if p.Limit > 0 {
			return 0, domain.Err("RANGE_UNSUPPORTED", "The server does not support the byte ranges this playlist needs")
		}
		if err := t.truncate(t.j.Base); err != nil { // changed source or no range support: start this part again
			return 0, err
		}
		want = res.ContentLength
	case res.StatusCode == 416 && have > 0:
		t.j.Validator = ""
		return time.Millisecond, network(nil, "The partial file no longer matches the server")
	default:
		if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s >= 0 {
			retryAfter = min(time.Duration(s)*time.Second, maxRetryAfter)
		} else if at, err := http.ParseTime(res.Header.Get("Retry-After")); err == nil {
			retryAfter = min(max(time.Until(at), 0), maxRetryAfter)
		}
		return retryAfter, extractor.StatusError(res.StatusCode)
	}
	if t.j.Validator = validator(res.Header); t.j.Validator != "" {
		if err := t.save(); err != nil {
			return 0, err
		}
	}
	if t.r.Resumable != nil && t.j.Parts == 1 {
		t.r.Resumable(t.j.Validator != "" && (res.StatusCode == 206 || strings.Contains(res.Header.Get("Accept-Ranges"), "bytes")))
	}
	total := t.r.Track.Size
	if total == 0 && t.j.Parts == 1 && want >= 0 {
		total = t.size + want
	}
	got, buf := int64(0), make([]byte, 128<<10)
	for {
		n, rerr := res.Body.Read(buf)
		if n > 0 {
			watchdog.Reset(stall)
			m, werr := t.w.Write(buf[:n])
			t.size, got = t.size+int64(m), got+int64(m)
			t.high = max(t.high, t.size)
			if werr != nil {
				return 0, storage(werr)
			}
			if t.r.Progress != nil {
				t.r.Progress(t.size, total)
			}
			if t.d.Limit != nil {
				watchdog.Stop()
				if err := t.d.Limit.Wait(parent, m); err != nil {
					return 0, err
				}
				watchdog.Reset(stall)
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return 0, network(rerr, "The connection was interrupted")
		}
		if parent.Err() != nil {
			return 0, context.Cause(parent)
		}
	}
	if want >= 0 && got != want || whole >= 0 && got != whole {
		return 0, network(nil, "The server sent an incomplete file")
	}
	return 0, nil
}
