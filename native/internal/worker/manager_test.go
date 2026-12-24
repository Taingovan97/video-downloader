//go:build testfixtures

package worker

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/downloader"
	"streamcatch/internal/protocol"
	"streamcatch/internal/testmedia"
)

// call sends one request over a real connection, as the host does.
func (l *lab) call(typ, jobID string, payload any) (map[string]any, string) {
	l.t.Helper()
	a, b := net.Pipe()
	defer a.Close()
	go l.Serve(b)
	raw, _ := json.Marshal(payload)
	if payload == nil {
		raw = nil
	}
	m, _ := json.Marshal(protocol.Envelope{V: 1, Type: typ, RequestID: "q", JobID: jobID, Payload: raw})
	if err := protocol.WriteFrame(a, m); err != nil {
		l.t.Fatal(err)
	}
	a.SetReadDeadline(time.Now().Add(20 * time.Second))
	for {
		f, err := protocol.ReadFrame(a)
		if err != nil {
			l.t.Fatal(typ, err)
		}
		var e protocol.Envelope
		json.Unmarshal(f, &e)
		if e.RequestID != "q" {
			continue
		}
		if e.Error != nil {
			return nil, e.Error.Code
		}
		out := map[string]any{}
		json.Unmarshal(e.Payload, &out)
		return out, ""
	}
}
func (l *lab) must(typ, jobID string, payload any) map[string]any {
	l.t.Helper()
	out, code := l.call(typ, jobID, payload)
	if code != "" {
		l.t.Fatalf("%s: %s", typ, code)
	}
	return out
}
func (l *lab) details(id string) map[string]any {
	l.t.Helper()
	return l.must("GET_DOWNLOAD_DETAILS", id, nil)["job"].(map[string]any)
}

// source is a file that arrives slowly. The server counts what it sends, independently of the worker.
type source struct {
	bytes  atomic.Int64
	rate   atomic.Int64 // bytes per second, 0 = unlimited
	mu     sync.Mutex
	ranges []string
}
type slowWriter struct {
	http.ResponseWriter
	s *source
}

func (w slowWriter) Write(b []byte) (n int, err error) {
	for len(b) > 0 {
		k := min(len(b), 16<<10)
		m, err := w.ResponseWriter.Write(b[:k])
		n += m
		w.s.bytes.Add(int64(m))
		if err != nil {
			return n, err
		}
		if r := w.s.rate.Load(); r > 0 {
			w.ResponseWriter.(http.Flusher).Flush()
			time.Sleep(time.Duration(k) * time.Second / time.Duration(r))
		}
		b = b[k:]
	}
	return n, nil
}
func (s *source) seen() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.ranges...)
}

func (l *lab) slow(path string, rate int64, resumable bool) *source {
	s := &source{}
	l.mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "bytes=0-2097151" { // the format inspection
			s.mu.Lock()
			s.ranges = append(s.ranges, r.Header.Get("Range"))
			s.mu.Unlock()
		}
		file := filepath.Join(testmedia.Dir(l.t), "progressive.mp4")
		if !resumable {
			b, _ := os.ReadFile(file)
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Length", fmt.Sprint(len(b)))
			slowWriter{w, s}.Write(b)
			return
		}
		w.Header().Set("ETag", `"one"`)
		http.ServeFile(slowWriter{w, s}, r, file)
	})
	l.start(s, rate)
	return s
}
func (l *lab) start(s *source, rate int64) { s.rate.Store(rate) }

func (l *lab) bytesOver(id string, n int64) {
	l.t.Helper()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if j, _ := l.Job(id); j.BytesDone > n {
			return
		}
	}
	l.t.Fatal("no progress")
}
func (l *lab) reopen() {
	l.t.Helper()
	l.Service.Close()
	s, err := New(l.cfg)
	if err != nil {
		l.t.Fatal(err)
	}
	l.Service = s
}
func (l *lab) partial(id string) string { return filepath.Join(l.cfg.DownloadDir, ".streamcatch", id) }
func exists(p string) bool              { _, err := os.Lstat(p); return err == nil }
func (l *lab) gone(p string) {
	l.t.Helper()
	for end := time.Now().Add(5 * time.Second); exists(p); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			l.t.Fatalf("%s still exists", filepath.Base(p))
		}
	}
}
func original(t *testing.T) string {
	b, err := os.ReadFile(filepath.Join(testmedia.Dir(t), "progressive.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestPauseStopsTheTransferAndResumeContinuesIt(t *testing.T) { // PR-01
	for _, restart := range []bool{false, true} {
		t.Run(fmt.Sprintf("restart=%v", restart), func(t *testing.T) {
			t.Parallel()
			l := newLab(t, nil)
			r := l.req("/progressive.mp4", height(720), "")
			s := l.slow("/s.mp4", 3<<20, true)
			r.Source.URL = l.url + "/s.mp4"
			id := l.submit(r).ID
			l.bytesOver(id, 200<<10)
			time.Sleep(350 * time.Millisecond) // between two progress reports
			if j := l.must("PAUSE_DOWNLOAD", id, nil)["job"].(map[string]any); j["state"] != "PAUSED" {
				t.Fatal(j["state"])
			}
			time.Sleep(200 * time.Millisecond) // the connection closes
			sent := s.bytes.Load()
			if st, err := os.Stat(filepath.Join(l.partial(id), "video.part")); err != nil || math.Abs(float64(st.Size())-l.details(id)["bytesDone"].(float64)) > 128<<10 {
				t.Errorf("shown %v, on disk %v %v", l.details(id)["bytesDone"], st, err)
			}
			if restart {
				l.reopen()
			}
			time.Sleep(400 * time.Millisecond)
			if n := s.bytes.Load(); n != sent || !exists(l.partial(id)) || l.details(id)["state"] != "PAUSED" {
				t.Fatalf("bytes %d -> %d, state %v", sent, n, l.details(id)["state"])
			}
			l.start(s, 0)
			l.must("RESUME_DOWNLOAD", id, nil)
			j := l.wait(id, domain.Completed)
			if b, _ := os.ReadFile(j.OutputPath); string(b) != original(t) {
				t.Error("content differs")
			}
			if a := s.seen(); len(a) != 2 || !strings.HasPrefix(a[1], "bytes=") || a[1] == "bytes=0-" {
				t.Errorf("not continued: %q", a)
			}
		})
	}
}

func TestPauseInOtherStates(t *testing.T) { // PR-02
	t.Parallel()
	l := newLab(t, func(c *Config) { c.MaxConcurrent = 1 })
	r := l.req("/progressive.mp4", height(720), "")
	s := l.slow("/s.mp4", 1<<20, true)
	mk := func() string {
		q := r
		q.IdempotencyKey, q.Source.URL = fmt.Sprintf("test-key-%d", keys.Add(1)), l.url+"/s.mp4"
		return l.submit(q).ID
	}
	first, queued, next := mk(), mk(), mk()
	l.bytesOver(first, 1)
	l.must("PAUSE_DOWNLOAD", queued, nil)
	if _, c := l.call("RESUME_DOWNLOAD", first, nil); c != "INVALID_STATE" {
		t.Error("resume of a running job:", c)
	}
	l.must("PAUSE_DOWNLOAD", first, nil) // frees its place for the next job, not for the paused one
	l.bytesOver(next, 1)
	if l.details(queued)["state"] != "PAUSED" {
		t.Error("a paused job was started")
	}
	l.must("CANCEL_DOWNLOAD", first, nil)
	l.gone(l.partial(first))
	l.start(s, 0)
	l.wait(next, domain.Completed)
	if _, c := l.call("PAUSE_DOWNLOAD", next, nil); c != "INVALID_STATE" {
		t.Error("pause of a finished job:", c)
	}
	if _, c := l.call("PAUSE_DOWNLOAD", "unknown", nil); c != "JOB_NOT_FOUND" {
		t.Error("unknown job:", c)
	}
}

func TestRapidPauseAndResumeNeverLosesTheJob(t *testing.T) { // PR-02: a stopping attempt must not touch the next one
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	s := l.slow("/s.mp4", 2<<20, true)
	r.Source.URL = l.url + "/s.mp4"
	id := l.submit(r).ID
	for i := range 60 {
		time.Sleep(time.Duration(i%7) * time.Millisecond)
		l.call("PAUSE_DOWNLOAD", id, nil)
		time.Sleep(time.Duration(i%3) * time.Millisecond)
		l.call("RESUME_DOWNLOAD", id, nil)
	}
	l.start(s, 0)
	if j := l.wait(id, domain.Completed); len(l.finals()) != 1 {
		t.Error(l.finals(), j.State)
	} else if b, _ := os.ReadFile(j.OutputPath); string(b) != original(t) {
		t.Error("content differs")
	}
}

func TestCancelWhilePausingRemovesData(t *testing.T) { // PR-02
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	l.slow("/s.mp4", 1<<20, true)
	r.Source.URL = l.url + "/s.mp4"
	for range 5 {
		r.IdempotencyKey = fmt.Sprintf("test-key-%d", keys.Add(1))
		id := l.submit(r).ID
		l.bytesOver(id, 1)
		l.must("PAUSE_DOWNLOAD", id, nil)
		l.must("CANCEL_DOWNLOAD", id, nil)
		l.gone(l.partial(id))
	}
}

func TestPauseIsRefusedIfTheServerCannotContinue(t *testing.T) { // PR-03
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	s := l.slow("/s.mp4", 1<<20, false)
	r.Source.URL = l.url + "/s.mp4"
	id := l.submit(r).ID
	l.bytesOver(id, 1)
	if j := l.details(id); j["pauseBlocked"] != true {
		t.Error("not announced")
	}
	if _, c := l.call("PAUSE_DOWNLOAD", id, nil); c != "PAUSE_UNSUPPORTED" {
		t.Error(c)
	}
	l.start(s, 0)
	l.wait(id, domain.Completed)
}

func TestHistoryRemovalKeepsFiles(t *testing.T) { // HI-01
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	done := l.wait(l.submit(r).ID, domain.Completed)
	r2 := l.req("/progressive.mp4", height(720), "")
	other := l.wait(l.submit(r2).ID, domain.Completed)
	bad := l.req("/hls/master.m3u8", height(360), "")
	l.mux.HandleFunc("/hls/v360/seg_0050.ts", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) })
	failed := l.wait(l.submit(bad).ID, domain.Failed)
	l.slow("/s.mp4", 1<<19, true)
	run := l.req("/progressive.mp4", height(720), "")
	run.Source.URL = l.url + "/s.mp4"
	busy := l.submit(run).ID
	l.bytesOver(busy, 1)

	if _, c := l.call("REMOVE_DOWNLOAD", busy, nil); c != "INVALID_STATE" {
		t.Error("active job:", c)
	}
	l.must("REMOVE_DOWNLOAD", done.ID, nil)
	if _, c := l.call("GET_DOWNLOAD_DETAILS", done.ID, nil); c != "JOB_NOT_FOUND" {
		t.Error("still listed:", c)
	}
	if !exists(done.OutputPath) {
		t.Error("the file was deleted")
	}
	// A repeated request of the removed download must not start it again.
	if _, c := l.call("START_DOWNLOAD", "", r); c != "DOWNLOAD_REMOVED" {
		t.Error("late repetition:", c)
	}
	if out := l.must("CLEAR_COMPLETED", "", nil); out["removed"] != 1.0 {
		t.Error(out)
	}
	if !exists(other.OutputPath) || !exists(l.partial(failed.ID)) {
		t.Error("clearing completed entries touched files or failed jobs")
	}
	l.must("REMOVE_DOWNLOAD", failed.ID, nil)
	l.gone(l.partial(failed.ID))
	if jobs, _ := l.Jobs(); len(jobs) != 1 || jobs[0].ID != busy {
		t.Error(jobs)
	}
	l.must("CANCEL_DOWNLOAD", busy, nil)
	l.must("REMOVE_DOWNLOAD", busy, nil)
	l.gone(l.partial(busy))
}

func TestRemovalIsOneRevisionForSubscribers(t *testing.T) { // HI-01
	t.Parallel()
	l := newLab(t, nil)
	for range 2 {
		l.wait(l.submit(l.req("/progressive.mp4", height(720), "")).ID, domain.Completed)
	}
	a, b := net.Pipe()
	defer a.Close()
	go l.Serve(b)
	ask := func(typ string) {
		m, _ := json.Marshal(protocol.Envelope{V: 1, Type: typ, RequestID: typ})
		protocol.WriteFrame(a, m)
	}
	ask("GET_DOWNLOADS")
	a.SetReadDeadline(time.Now().Add(5 * time.Second))
	var revision int64
	for {
		f, err := protocol.ReadFrame(a)
		if err != nil {
			t.Fatal(err)
		}
		var e protocol.Envelope
		json.Unmarshal(f, &e)
		if e.Type == "GET_DOWNLOADS" {
			revision = e.Revision
			ask("CLEAR_COMPLETED")
		}
		if e.Error != nil {
			t.Fatal(e.Error)
		}
		if e.Type == "DOWNLOAD_REMOVED" {
			var p struct{ JobIDs []string }
			json.Unmarshal(e.Payload, &p)
			if e.Revision != revision+1 || len(p.JobIDs) != 2 {
				t.Errorf("revision %d after %d, %v", e.Revision, revision, p.JobIDs)
			}
			return
		}
	}
}

func TestSettingsChangeTheQueueAndSurviveRestart(t *testing.T) { // QU-01
	l := newLab(t, func(c *Config) { c.MaxConcurrent = 1 })
	r := l.req("/progressive.mp4", height(720), "")
	s := l.slow("/s.mp4", 1<<19, true)
	r.Source.URL = l.url + "/s.mp4"
	var ids []string
	for range 4 {
		r.IdempotencyKey = fmt.Sprintf("test-key-%d", keys.Add(1))
		ids = append(ids, l.submit(r).ID)
	}
	running := func() (n int) {
		for _, id := range ids {
			if st := l.details(id)["state"]; st != "QUEUED" {
				n++
			}
		}
		return
	}
	l.bytesOver(ids[0], 1)
	time.Sleep(200 * time.Millisecond)
	if running() != 1 {
		t.Fatal("running", running())
	}
	if out := l.must("UPDATE_SETTINGS", "", map[string]any{"maxConcurrent": 3}); out["maxConcurrent"] != 3.0 {
		t.Fatal(out)
	}
	l.bytesOver(ids[2], 1) // oldest first
	if running() != 3 || l.details(ids[3])["state"] != "QUEUED" {
		t.Error("running", running())
	}
	l.must("UPDATE_SETTINGS", "", map[string]any{"maxRetries": 7})
	l.reopen()
	if g := l.must("GET_SETTINGS", "", nil); g["maxConcurrent"] != 3.0 || g["maxRetries"] != 7.0 {
		t.Error(g)
	}
	for _, bad := range []map[string]any{{"maxConcurrent": 0}, {"maxConcurrent": 9}, {"maxRetries": -1}, {"maxRetries": 11}, {"speedLimit": -1}, {"speedLimit": 100}, {"unknown": 1},
		{"downloadDir": "relative"}, {"downloadDir": `\\server\share`}, {"downloadDir": `\\?\C:\x`}, {"downloadDir": `C:\Windows\explorer.exe`}, {"downloadDir": ""}} {
		if _, c := l.call("UPDATE_SETTINGS", "", bad); c != "INVALID_SETTING" && c != "INVALID_MESSAGE" {
			t.Errorf("%v: %q", bad, c)
		}
	}
	if g := l.must("GET_SETTINGS", "", nil); g["maxConcurrent"] != 3.0 || g["downloadDir"] != l.cfg.DownloadDir {
		t.Error("a refused change had an effect", g)
	}
	l.start(s, 0)
	for _, id := range ids {
		l.wait(id, domain.Completed)
	}
}

func TestNewFolderAppliesToNewJobsOnly(t *testing.T) { // QU-02
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	s := l.slow("/s.mp4", 1<<20, true)
	r.Source.URL = l.url + "/s.mp4"
	id := l.submit(r).ID
	l.bytesOver(id, 200<<10)
	l.must("PAUSE_DOWNLOAD", id, nil)
	dir := filepath.Join(t.TempDir(), "Phim mới", "x")
	l.must("UPDATE_SETTINGS", "", map[string]any{"downloadDir": dir})
	l.reopen()
	l.start(s, 0)
	l.must("RESUME_DOWNLOAD", id, nil)
	if j := l.wait(id, domain.Completed); filepath.Dir(j.OutputPath) != l.cfg.DownloadDir || len(s.seen()) != 2 {
		t.Errorf("%s %q", j.OutputPath, s.seen())
	}
	if j := l.wait(l.submit(l.req("/progressive.mp4", height(720), "")).ID, domain.Completed); filepath.Dir(j.OutputPath) != dir {
		t.Error(j.OutputPath)
	}
}

func TestSpeedLimitIsSharedAndChangesAtOnce(t *testing.T) { // QU-03
	l := newLab(t, nil)
	l.must("UPDATE_SETTINGS", "", map[string]any{"speedLimit": 400_000})
	r := l.req("/progressive.mp4", height(720), "")
	s := l.slow("/s.mp4", 0, true)
	r.Source.URL = l.url + "/s.mp4"
	a := l.submit(r).ID
	r.IdempotencyKey += "b"
	b := l.submit(r).ID
	total := func() int64 { x, _ := l.Job(a); y, _ := l.Job(b); return x.BytesDone + y.BytesDone }
	l.bytesOver(a, 1)
	l.bytesOver(b, 1)
	from, at := total(), time.Now()
	time.Sleep(3 * time.Second)
	if got := float64(total()-from) / time.Since(at).Seconds(); math.Abs(got-400_000) > 160_000 {
		t.Errorf("%.0f bytes per second", got)
	}
	l.must("UPDATE_SETTINGS", "", map[string]any{"speedLimit": 0})
	at = time.Now()
	l.wait(a, domain.Completed)
	l.wait(b, domain.Completed)
	if time.Since(at) > 5*time.Second {
		t.Error("the limit was not lifted:", time.Since(at))
	}
	_ = s
}

func TestProgressNamesStageAndSpeed(t *testing.T) { // PG-01
	l := newLab(t, nil)
	r := l.req("/hls/master.m3u8", height(360), "vi")
	l.must("UPDATE_SETTINGS", "", map[string]any{"speedLimit": 1 << 20})
	id := l.submit(r).ID
	stages, speed := map[string]bool{}, 0.0
	for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		j := l.details(id)
		if st, _ := j["stage"].(string); st != "" {
			stages[st] = true
		}
		v, _ := j["speed"].(float64)
		speed = max(speed, v)
		if stages["video"] && speed > 0 {
			l.call("UPDATE_SETTINGS", "", map[string]any{"speedLimit": 6 << 20})
		}
		if j["state"] == "COMPLETED" || j["state"] == "FAILED" {
			if j["speed"] != nil && j["speed"] != 0.0 || j["stage"] != nil {
				t.Error("finished job still shows a transfer", j["speed"], j["stage"])
			}
			break
		}
	}
	if !stages["video"] || !stages["audio"] || speed < 200_000 || speed > 12<<20 {
		t.Error(stages, speed)
	}
}

func TestOpenOnlyFinishedFilesByJob(t *testing.T) { // OP-01
	t.Parallel()
	l := newLab(t, nil)
	j := l.wait(l.submit(l.req("/progressive.mp4", height(720), "")).ID, domain.Completed)
	l.must("OPEN_FILE", j.ID, nil)
	l.must("OPEN_FOLDER", j.ID, nil)
	b, _ := os.ReadFile(filepath.Join(l.cfg.DataDir, "opened.log")) // fixture builds record instead of starting programs
	if want := "open " + j.OutputPath + "\nreveal " + j.OutputPath + "\n"; string(b) != want {
		t.Errorf("%q", b)
	}
	os.Remove(j.OutputPath)
	if _, c := l.call("OPEN_FILE", j.ID, nil); c != "FILE_MISSING" {
		t.Error(c)
	}
	l.mux.HandleFunc("/hls/v360/seg_0050.ts", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) })
	f := l.wait(l.submit(l.req("/hls/master.m3u8", height(360), "")).ID, domain.Failed)
	if _, c := l.call("OPEN_FOLDER", f.ID, nil); c != "INVALID_STATE" {
		t.Error(c)
	}
}

func TestLeftoversOfACrashAreRemoved(t *testing.T) { // LC-06, LC-08: crash between the commit and the cleanup
	t.Parallel()
	l := newLab(t, nil)
	done := l.wait(l.submit(l.req("/progressive.mp4", height(720), "")).ID, domain.Completed)
	l.mux.HandleFunc("/hls/v360/seg_0050.ts", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) })
	failed := l.wait(l.submit(l.req("/hls/master.m3u8", height(360), "")).ID, domain.Failed)
	foreign := l.partial("0123456789abcdef01234567") // for example of another installation
	for _, p := range []string{l.partial(done.ID), foreign} {
		os.MkdirAll(p, 0o700)
		os.WriteFile(filepath.Join(p, "video.part"), []byte("x"), 0o600)
	}
	l.reopen()
	if exists(l.partial(done.ID)) || !exists(l.partial(failed.ID)) || !exists(foreign) || !exists(done.OutputPath) {
		t.Error(exists(l.partial(done.ID)), exists(l.partial(failed.ID)), exists(foreign), exists(done.OutputPath))
	}
}

func TestLongListsArePagedAndBounded(t *testing.T) { // HI-02
	t.Parallel()
	l := newLab(t, func(c *Config) { c.Policy = downloader.Policy{} })
	page := "https://example.com/" + strings.Repeat("p", 8000)
	for i := range 130 {
		_, _, err := l.repo.Create(&domain.Job{ID: fmt.Sprintf("job%04d", i), IdempotencyKey: fmt.Sprintf("bulk-key-%d", i), State: domain.Completed, CreatedAt: time.Unix(int64(i), 0),
			Source: domain.VideoSource{PageURL: page, Title: strings.Repeat("ế", 900)}})
		if err != nil {
			t.Fatal(err)
		}
	}
	// The oldest job is the only unfinished one. It must be on the first page.
	l.repo.Update("job0000", func(j *domain.Job) error { j.State = domain.Paused; return nil })
	seen, first := map[string]bool{}, ""
	for offset := 0; offset < 130; {
		out := l.must("GET_DOWNLOADS", "", map[string]int{"limit": 100, "offset": offset})
		jobs := out["jobs"].([]any)
		if len(jobs) == 0 || out["total"] != 130.0 {
			t.Fatal(len(jobs), out["total"])
		}
		for _, j := range jobs {
			id := j.(map[string]any)["id"].(string)
			if first == "" {
				first = id
			}
			seen[id] = true
		}
		offset += len(jobs)
	}
	if len(seen) != 130 || first != "job0000" {
		t.Error(len(seen), first)
	}
}

func TestFailedJobShowsWhatHasArrived(t *testing.T) { // PG-01: progress is reported twice a second, the end of a transfer may come in between
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	body := original(t)
	l.mux.HandleFunc("/s.mp4", func(w http.ResponseWriter, q *http.Request) {
		if q.Header.Get("Range") == "bytes=0-2097151" {
			http.ServeFile(w, q, filepath.Join(testmedia.Dir(t), "progressive.mp4"))
			return
		}
		if q.Header.Get("Range") != "" {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("ETag", `"one"`)
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Content-Length", fmt.Sprint(len(body)))
		w.Write([]byte(body[:3<<20]))
	})
	r.Source.URL = l.url + "/s.mp4"
	if j := l.wait(l.submit(r).ID, domain.Failed); j.BytesDone < 2<<20 {
		t.Errorf("%d bytes shown", j.BytesDone)
	}
}
