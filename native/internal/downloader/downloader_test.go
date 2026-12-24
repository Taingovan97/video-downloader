//go:build testfixtures

package downloader

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/extractor"
)

var fast = Policy{MaxRetries: 4, Base: time.Millisecond, Max: 5 * time.Millisecond}

func data(n int) []byte { b := make([]byte, n); rand.New(rand.NewSource(1)).Read(b); return b }
func one(url string) *extractor.Track {
	return &extractor.Track{FormatID: "f", Parts: []extractor.Part{{URL: url}}}
}
func run(t *testing.T, path string, tr *extractor.Track, mod func(*Downloader, *Request)) error {
	t.Helper()
	d := &Downloader{Client: http.DefaultClient, Policy: fast}
	r := Request{Track: tr, Path: path}
	if mod != nil {
		mod(d, &r)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return d.Fetch(ctx, r)
}
func code(err error) string {
	var e *domain.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return fmt.Sprint(err)
}
func same(t *testing.T, path string, want []byte) {
	t.Helper()
	if got, _ := os.ReadFile(path); !bytes.Equal(got, want) {
		t.Fatalf("content differs: %d bytes, want %d", len(got), len(want))
	}
}

func TestResumesWithRangeAfterInterruption(t *testing.T) {
	body, sent, ranges := data(300_000), int64(0), []string{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ranges = append(ranges, r.Header.Get("Range"))
		w.Header().Set("ETag", `"v1"`)
		cw := &cutter{ResponseWriter: w, left: 100_000, sent: &sent}
		defer func() {
			recover()
			if cw.left <= 0 {
				panic(http.ErrAbortHandler)
			}
		}()
		http.ServeContent(cw, r, "", time.Time{}, bytes.NewReader(body))
	}))
	defer s.Close()
	p := filepath.Join(t.TempDir(), "x")
	if err := run(t, p, one(s.URL), nil); err != nil {
		t.Fatal(err)
	}
	same(t, p, body)
	if len(ranges) < 3 || ranges[1] == "" || sent > 330_000 {
		t.Fatalf("no real resume: ranges=%v sent=%d", ranges, sent)
	}
}

type cutter struct {
	http.ResponseWriter
	left int
	sent *int64
}

func (c *cutter) Write(b []byte) (int, error) {
	if c.left <= 0 {
		return 0, io.ErrClosedPipe
	}
	b = b[:min(len(b), c.left)]
	c.left -= len(b)
	atomic.AddInt64(c.sent, int64(len(b)))
	n, err := c.ResponseWriter.Write(b)
	c.ResponseWriter.(http.Flusher).Flush()
	return n, err
}

func TestRestartsWhenSourceChangedOrRangeUnsupported(t *testing.T) {
	for _, mode := range []string{"changed", "norange"} {
		a, b, n := data(200_000), bytes.Repeat([]byte("B"), 150_000), 0
		want := b
		if mode == "norange" {
			want = a
		}
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n++
			if n == 1 {
				w.Header().Set("ETag", `"v1"`)
				w.Header().Set("Content-Length", "200000")
				w.Write(a[:80_000])
				w.(http.Flusher).Flush()
				panic(http.ErrAbortHandler)
			}
			if mode == "norange" {
				w.Write(a)
				return
			}
			w.Header().Set("ETag", `"v2"`)
			http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(b))
		}))
		p := filepath.Join(t.TempDir(), "x")
		if err := run(t, p, one(s.URL), nil); err != nil {
			t.Fatal(mode, err)
		}
		same(t, p, want)
		s.Close()
	}
}

func TestResumesFromJournalInANewProcess(t *testing.T) { // LC-06
	body, first, reqs := data(400_000), true, []string{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reqs = append(reqs, r.URL.Path+" "+r.Header.Get("Range"))
		i := int(r.URL.Path[1] - '0')
		w.Header().Set("ETag", `"v1"`)
		if i == 2 && first {
			w.Header().Set("Content-Length", "100000")
			w.Write(body[200_000:230_000])
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			return
		}
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body[i*100_000:(i+1)*100_000]))
	}))
	defer s.Close()
	tr := &extractor.Track{FormatID: "f"}
	for i := range 4 {
		tr.Parts = append(tr.Parts, extractor.Part{URL: fmt.Sprintf("%s/%d", s.URL, i)})
	}
	p := filepath.Join(t.TempDir(), "x")
	ctx, cancel := context.WithCancel(context.Background())
	d := &Downloader{Client: http.DefaultClient, Policy: fast}
	err := d.Fetch(ctx, Request{Track: tr, Path: p, Progress: func(done, _ int64) {
		if done > 210_000 {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	first, reqs = false, nil
	if err := run(t, p, tr, nil); err != nil {
		t.Fatal(err)
	}
	same(t, p, body)
	if len(reqs) != 2 || !strings.HasPrefix(reqs[0], "/2") {
		t.Fatalf("finished parts were fetched again: %v", reqs)
	}
}

func TestRetryPolicy(t *testing.T) { // HD-03, AC-12
	for _, c := range []struct {
		status, fails, wantHits int
		wantCode                string
	}{{503, 2, 3, ""}, {429, 1, 2, ""}, {404, 99, 1, "HTTP_404"}, {500, 99, 5, "HTTP_500"}} {
		hits := 0
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if hits++; hits <= c.fails {
				w.WriteHeader(c.status)
				return
			}
			w.Write([]byte("ok"))
		}))
		err := run(t, filepath.Join(t.TempDir(), "x"), one(s.URL), nil)
		if (c.wantCode == "") != (err == nil) || err != nil && code(err) != c.wantCode || hits != c.wantHits {
			t.Errorf("%d: err=%v hits=%d", c.status, err, hits)
		}
		s.Close()
	}
}

func TestHonorsRetryAfter(t *testing.T) {
	hits := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hits++; hits == 1 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(503)
		}
	}))
	defer s.Close()
	start := time.Now()
	if err := run(t, filepath.Join(t.TempDir(), "x"), one(s.URL), nil); err != nil || time.Since(start) < time.Second {
		t.Fatalf("%v after %v", err, time.Since(start))
	}
}

func TestExpiredPartsAreRefreshedOnce(t *testing.T) { // QD-04, HD-03
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("t") != "new" {
			w.WriteHeader(403)
			return
		}
		io.WriteString(w, r.URL.Path)
	}))
	defer s.Close()
	mk := func(tok string, n int) *extractor.Track {
		tr := &extractor.Track{FormatID: "f"}
		for i := range n {
			tr.Parts = append(tr.Parts, extractor.Part{URL: fmt.Sprintf("%s/%d?t=%s", s.URL, i, tok)})
		}
		return tr
	}
	for _, c := range []struct {
		fresh *extractor.Track
		want  string
	}{{mk("new", 3), "<nil>"}, {mk("new", 2), "RESELECT_REQUIRED"}, {mk("old", 3), "EXPIRED_OR_FORBIDDEN"}} {
		p, refreshes := filepath.Join(t.TempDir(), "x"), 0
		err := run(t, p, mk("old", 3), func(_ *Downloader, r *Request) {
			r.Refresh = func(context.Context) (*extractor.Track, error) { refreshes++; return c.fresh, nil }
		})
		if code(err) != c.want || refreshes != 1 {
			t.Errorf("err=%v refreshes=%d want %s", err, refreshes, c.want)
		}
		if err == nil {
			same(t, p, []byte("/0/1/2"))
		}
	}
}

type fullDisk struct{ left int }

func (f *fullDisk) Write(b []byte) (int, error) {
	if f.left -= len(b); f.left < 0 {
		return 0, syscall.Errno(112) // ERROR_DISK_FULL
	}
	return len(b), nil
}

func TestDiskFullIsReportedWithoutRetry(t *testing.T) { // AV-04
	hits := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++; w.Write(data(200_000)) }))
	defer s.Close()
	err := run(t, filepath.Join(t.TempDir(), "x"), one(s.URL), func(d *Downloader, _ *Request) {
		d.Wrap = func(io.Writer) io.Writer { return &fullDisk{left: 50_000} }
	})
	if code(err) != "STORAGE_FULL" || hits != 1 {
		t.Fatalf("%v hits=%d", err, hits)
	}
}

func TestSegmentsMustContainMedia(t *testing.T) { // HD-03: an error page served as a segment would leave a silent gap
	ts := bytes.Repeat(append([]byte{0x47}, make([]byte, 187)...), 4)
	for name, bad := range map[string]string{"html": strings.Repeat("<html>error</html>", 100), "empty": ""} {
		healAt, hits := 0, 0
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/1" {
				if hits++; healAt == 0 || hits < healAt {
					io.WriteString(w, bad)
					return
				}
			}
			w.Write(ts)
		}))
		tr := &extractor.Track{FormatID: "f", CheckParts: true}
		for i := range 3 {
			tr.Parts = append(tr.Parts, extractor.Part{URL: fmt.Sprintf("%s/%d", s.URL, i)})
		}
		if err := run(t, filepath.Join(t.TempDir(), "x"), tr, nil); code(err) != "CORRUPT_SEGMENT" || hits != 5 {
			t.Errorf("%s: %v after %d tries", name, err, hits)
		}
		healAt, hits = 2, 0
		p := filepath.Join(t.TempDir(), "x")
		if err := run(t, p, tr, nil); err != nil {
			t.Errorf("%s: a transient bad segment must be fetched again: %v", name, err)
		}
		same(t, p, bytes.Repeat(ts, 3))
		s.Close()
	}
}

func TestRangesMustBeCompleteAndFromTheSameFile(t *testing.T) { // CRITICAL-01: parts of two files must never be mixed
	body := data(3000)
	var short atomic.Bool
	short.Store(true)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/dead" {
			w.WriteHeader(403)
			return
		}
		if r.Header.Get("Range") == "bytes=1000-1999" && short.Swap(false) { // valid, but not all that was asked for
			w.Header().Set("Content-Range", "bytes 1000-1499/3000")
			w.WriteHeader(206)
			w.Write(body[1000:1500])
			return
		}
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
	}))
	defer s.Close()
	track := func(path string, size int64) *extractor.Track {
		tr := &extractor.Track{FormatID: "f", Size: size}
		for o := int64(0); o < 3000; o += 1000 {
			tr.Parts = append(tr.Parts, extractor.Part{URL: s.URL + path, Offset: o, Limit: 1000})
		}
		return tr
	}
	p := filepath.Join(t.TempDir(), "x")
	var total int64
	if err := run(t, p, track("/ok", 3000), func(_ *Downloader, r *Request) { r.Progress = func(_, n int64) { total = n } }); err != nil {
		t.Fatal(err)
	}
	same(t, p, body)
	if total != 3000 {
		t.Errorf("total %d", total)
	}
	refresh := func(size int64) func(*Downloader, *Request) {
		return func(_ *Downloader, r *Request) {
			r.Refresh = func(context.Context) (*extractor.Track, error) { return track("/ok", size), nil }
		}
	}
	if err := run(t, p+"2", track("/dead", 3000), refresh(2999)); code(err) != "RESELECT_REQUIRED" {
		t.Errorf("another file after refresh: %v", err)
	}
	// A journal written for a file of another size must not be continued.
	os.WriteFile(p+"3", bytes.Repeat([]byte{7}, 1000), 0o600)
	os.WriteFile(p+"3.journal", []byte(`{"FormatID":"f","Parts":3,"Next":1,"Base":1000,"Size":2999}`), 0o600)
	if err := run(t, p+"3", track("/ok", 3000), nil); err != nil {
		t.Fatal(err)
	}
	same(t, p+"3", body)
}

// A long transfer may outlive many short-lived links. Only refreshes that bring nothing are limited.
func TestRefreshLimitCountsOnlyWithoutProgress(t *testing.T) { // LT-01
	uses := map[string]int{}
	var mu sync.Mutex
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		q := r.URL.Query().Get("t")
		if uses[q]++; uses[q] > 2 || r.URL.Path == "/never" {
			w.WriteHeader(403)
			return
		}
		io.WriteString(w, r.URL.Path)
	}))
	defer s.Close()
	n := 0
	mk := func(last string) *extractor.Track {
		n++
		tr := &extractor.Track{FormatID: "f"}
		for i := range 30 {
			p := fmt.Sprint("/", i%10)
			if i == 29 {
				p = last
			}
			tr.Parts = append(tr.Parts, extractor.Part{URL: fmt.Sprintf("%s%s?t=%d", s.URL, p, n)})
		}
		return tr
	}
	for last, want := range map[string]string{"/9": "<nil>", "/never": "EXPIRED_OR_FORBIDDEN"} {
		refreshes := 0
		err := run(t, filepath.Join(t.TempDir(), "x"), mk(last), func(_ *Downloader, r *Request) {
			r.Refresh = func(context.Context) (*extractor.Track, error) { refreshes++; return mk(last), nil }
		})
		if code(err) != want || refreshes > 20 {
			t.Errorf("%s: %v after %d refreshes, want %s", last, err, refreshes, want)
		}
	}
}

func TestRetryLimitCountsOnlyWithoutProgress(t *testing.T) { // AC-12: a large file over a connection that drops often
	body := data(12 << 20)
	var requests atomic.Int64
	for _, step := range []int{3 << 19, 1 << 10} { // 1.5 MiB per connection is progress, 1 KiB is not
		requests.Store(0)
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			requests.Add(1)
			from := 0
			fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-", &from)
			w.Header().Set("ETag", `"a"`)
			w.Header().Set("Content-Length", strconv.Itoa(len(body)-from))
			if from > 0 {
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", from, len(body)-1, len(body)))
				w.WriteHeader(206)
			}
			w.Write(body[from:min(from+step, len(body))])
		}))
		p := filepath.Join(t.TempDir(), "x")
		err := run(t, p, one(s.URL), nil)
		s.Close()
		if step > 1<<20 {
			if err != nil {
				t.Errorf("%v after %d requests", err, requests.Load())
			} else {
				same(t, p, body)
			}
		} else if code(err) != "NETWORK_ERROR" || requests.Load() > 10 {
			t.Errorf("%v after %d requests", err, requests.Load())
		}
	}
}

func TestRepeatedRefusalsWaitLonger(t *testing.T) { // seen on Wikimedia: "Retry-After: 1", but the next request is refused as well
	p := Policy{MaxRetries: 4, Base: 500 * time.Millisecond, Max: 30 * time.Second}
	for range 50 {
		if w := p.pause(3, time.Second); w < 2*time.Second || w > 5*time.Second {
			t.Fatalf("fourth pause %v, want 2 to 5 s", w)
		}
		if w := p.pause(0, 10*time.Second); w < 10*time.Second || w > 11*time.Second {
			t.Fatalf("pause %v although the server asked for 10 s", w)
		}
		if w := p.pause(0, 0); w < 250*time.Millisecond || w > 500*time.Millisecond {
			t.Fatalf("first pause %v", w)
		}
	}
}
