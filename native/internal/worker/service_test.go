//go:build testfixtures

package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/downloader"
	"streamcatch/internal/extractor"
	"streamcatch/internal/protocol"
	"streamcatch/internal/testmedia"
)

type lab struct {
	*Service
	t   *testing.T
	cfg Config
	url string
	mux *http.ServeMux
}

func newLab(t *testing.T, mod func(*Config)) *lab {
	t.Helper()
	mux := http.NewServeMux()
	mux.Handle("/", http.FileServer(http.Dir(testmedia.Dir(t))))
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	c := Config{DataDir: t.TempDir(), DownloadDir: filepath.Join(t.TempDir(), "Tải về"), FFmpeg: testmedia.Tool("ffmpeg"), FFprobe: testmedia.Tool("ffprobe"),
		Policy: downloader.Policy{MaxRetries: 2, Base: time.Millisecond, Max: 5 * time.Millisecond}, MaxConcurrent: 2}
	if mod != nil {
		mod(&c)
	}
	s, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	l := &lab{Service: s, t: t, cfg: c, url: srv.URL, mux: mux}
	t.Cleanup(func() { l.Service.Close() })
	return l
}

var keys atomic.Int64

func (l *lab) req(path string, pick func(domain.VideoFormat) bool, lang string) protocol.StartDownload {
	l.t.Helper()
	m, err := extractor.NewRegistry(extractor.Options{FFprobe: l.cfg.FFprobe}).Extract(context.Background(), domain.VideoSource{URL: l.url + path})
	if err != nil {
		l.t.Fatal(err)
	}
	r := protocol.StartDownload{IdempotencyKey: fmt.Sprintf("test-key-%d", keys.Add(1)), Source: protocol.Source{URL: l.url + path, Kind: "unknown", Title: "Phim: thử/nghiệm"}}
	for _, f := range m.Formats {
		if r.FormatID == "" && pick(f) {
			r.FormatID = f.ID
		}
		if !f.HasVideo && lang != "" && f.AudioLanguage != nil && *f.AudioLanguage == lang {
			r.AudioFormatID = f.ID
		}
	}
	if r.FormatID == "" {
		l.t.Fatal("format not offered")
	}
	return r
}
func height(h int) func(domain.VideoFormat) bool {
	return func(f domain.VideoFormat) bool { return f.HasVideo && *f.Height == h }
}

func (l *lab) wait(id string, want domain.JobState) *domain.Job {
	l.t.Helper()
	for end := time.Now().Add(60 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		j, err := l.Job(id)
		if err != nil {
			l.t.Fatal(err)
		}
		if j.State == want {
			return j
		}
		if j.State == domain.Failed || j.State == domain.Completed || j.State == domain.Cancelled {
			l.t.Fatalf("job ended %s (%s %s), want %s", j.State, j.ErrorCode, j.ErrorMessage, want)
		}
	}
	l.t.Fatalf("timeout waiting for %s", want)
	return nil
}
func (l *lab) submit(r protocol.StartDownload) *domain.Job {
	l.t.Helper()
	j, err := l.Submit(context.Background(), r)
	if err != nil {
		l.t.Fatal(err)
	}
	return j
}
func (l *lab) finals() (names []string) {
	es, _ := os.ReadDir(l.cfg.DownloadDir)
	for _, e := range es {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	return
}
func code(err error) string {
	var e *domain.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return fmt.Sprint(err)
}

func TestDownloadsProduceExactlyTheSelection(t *testing.T) { // QD-02..04, AV-01..03, HL-01, DS-01, HD-02
	audio := func(lang string) func(domain.VideoFormat) bool {
		return func(f domain.VideoFormat) bool { return !f.HasVideo && *f.AudioLanguage == lang }
	}
	variant := func(fps float64, codec string) func(domain.VideoFormat) bool {
		return func(f domain.VideoFormat) bool { return f.HasVideo && *f.FPS == fps && *f.VideoCodec == codec }
	}
	W := func(w, h, tone int, dur float64) testmedia.Want {
		return testmedia.Want{W: w, H: h, FPS: 30, VCodec: "h264", Tone: tone, Dur: dur}
	}
	for _, c := range []struct {
		name, path string
		pick       func(domain.VideoFormat) bool
		lang, ext  string
		want       testmedia.Want
	}{
		{"hls1080en", "/hls/master.m3u8", height(1080), "en", ".mp4", W(1920, 1080, 440, 102)},
		{"hls720vi", "/hls/master.m3u8", height(720), "vi", ".mp4", W(1280, 720, 880, 102)},
		{"hls360", "/hls/master.m3u8", height(360), "", ".mp4", W(640, 360, 440, 102)},
		{"dash1080vi", "/dash/manifest.mpd", height(1080), "vi", ".mp4", W(1920, 1080, 880, 102)},
		{"dash720en", "/dash/manifest.mpd", height(720), "en", ".mp4", W(1280, 720, 440, 102)},
		{"audioOnlyVi", "/hls/master.m3u8", audio("vi"), "", ".m4a", testmedia.Want{Tone: 880, Dur: 102}},
		{"uhd", "/uhd/master.m3u8", height(2160), "en", ".mp4", W(3840, 2160, 440, 8)},
		{"720p60", "/variants/master.m3u8", variant(60, "h264"), "en", ".mp4", testmedia.Want{W: 1280, H: 720, FPS: 60, VCodec: "h264", Tone: 440, Dur: 8}},
		{"720vp9", "/variants/master.m3u8", variant(30, "vp9"), "en", ".mp4", testmedia.Want{W: 1280, H: 720, FPS: 30, VCodec: "vp9", Tone: 440, Dur: 8}},
		{"progressive", "/progressive.mp4", height(720), "", ".mp4", W(1280, 720, 440, 12)},
		{"webm", "/progressive.webm", height(720), "", ".webm", testmedia.Want{W: 1280, H: 720, FPS: 30, VCodec: "vp9", Tone: 440, Dur: 12}},
		{"silent", "/silent.mp4", height(720), "", ".mp4", W(1280, 720, 0, 12)},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t, nil)
			r := l.req(c.path, c.pick, c.lang)
			j := l.wait(l.submit(r).ID, domain.Completed)
			if j.FormatID != r.FormatID || filepath.Ext(j.OutputPath) != c.ext || j.BytesDone == 0 {
				t.Errorf("job %+v", j)
			}
			if c.name == "progressive" {
				a, _ := os.ReadFile(j.OutputPath)
				b, _ := os.ReadFile(filepath.Join(testmedia.Dir(t), "progressive.mp4"))
				if string(a) != string(b) || j.Plan.RequiresMerge {
					t.Error("progressive file must be kept unmerged and byte-identical")
				}
			}
			rep, err := testmedia.Inspect(j.OutputPath)
			if err != nil {
				t.Fatal(err)
			}
			if p := testmedia.Problems(rep, c.want); len(p) > 0 {
				t.Error(p)
			}
			t.Log(rep)
			if es, _ := os.ReadDir(filepath.Join(l.cfg.DownloadDir, ".streamcatch")); len(es) != 0 {
				t.Error("staging left behind")
			}
		})
	}
}

func TestFailuresNeverPublish(t *testing.T) { // AV-04, HD-03, BL-04
	seg := func(l *lab, h http.HandlerFunc) { l.mux.HandleFunc("/hls/v360/seg_0050.ts", h) }
	status := func(n int) http.HandlerFunc { return func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(n) } }
	for name, c := range map[string]struct {
		mod   func(*Config)
		setup func(*lab)
		want  string
	}{
		"missing segment":  {nil, func(l *lab) { seg(l, status(404)) }, "HTTP_404"},
		"exhausted retry":  {nil, func(l *lab) { seg(l, status(503)) }, "HTTP_503"},
		"expired for good": {nil, func(l *lab) { seg(l, status(403)) }, "EXPIRED_OR_FORBIDDEN"},
		"garbage segment": {nil, func(l *lab) {
			seg(l, func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, strings.Repeat("<html>error</html>", 5000))
			})
		}, "CORRUPT_SEGMENT"},
		"empty segments": {nil, func(l *lab) {
			for i := 40; i < 60; i++ {
				l.mux.HandleFunc(fmt.Sprintf("/hls/v360/seg_%04d.ts", i), func(http.ResponseWriter, *http.Request) {})
			}
		}, "CORRUPT_SEGMENT"},
		"no ffmpeg": {func(c *Config) { c.FFmpeg = `C:\missing\ffmpeg.exe` }, nil, "DEPENDENCY_MISSING"},
		"disk full": {func(c *Config) { c.FreeBytes = func(string) (uint64, error) { return 1000, nil } }, nil, "STORAGE_FULL"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t, c.mod)
			r := l.req("/hls/master.m3u8", height(360), "")
			if c.setup != nil {
				c.setup(l)
			}
			j := l.wait(l.submit(r).ID, domain.Failed)
			if j.ErrorCode != c.want {
				t.Errorf("code %s (%s), want %s", j.ErrorCode, j.ErrorMessage, c.want)
			}
			if f := l.finals(); len(f) != 0 {
				t.Errorf("invalid output published: %v", f)
			}
		})
	}
}

func TestRetryKeepsJobIdentityAndResumes(t *testing.T) { // AC-12, HD-03
	l := newLab(t, nil)
	r := l.req("/hls/master.m3u8", height(360), "")
	broken, early := atomic.Bool{}, atomic.Int64{}
	broken.Store(true)
	l.mux.HandleFunc("/hls/v360/seg_0050.ts", func(w http.ResponseWriter, r *http.Request) {
		if broken.Load() {
			w.WriteHeader(503)
			return
		}
		http.ServeFile(w, r, filepath.Join(testmedia.Dir(t), "hls/v360/seg_0050.ts"))
	})
	l.mux.HandleFunc("/hls/v360/seg_0010.ts", func(w http.ResponseWriter, r *http.Request) {
		early.Add(1)
		http.ServeFile(w, r, filepath.Join(testmedia.Dir(t), "hls/v360/seg_0010.ts"))
	})
	j := l.wait(l.submit(r).ID, domain.Failed)
	if !j.Retryable {
		t.Error("must be retryable")
	}
	broken.Store(false)
	if _, err := l.Retry(j.ID); err != nil {
		t.Fatal(err)
	}
	if k := l.wait(j.ID, domain.Completed); k.Attempts != 2 || early.Load() != 1 {
		t.Errorf("attempts=%d early fetches=%d", k.Attempts, early.Load())
	}
}

func TestIdempotency(t *testing.T) { // LC-07
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	var wg sync.WaitGroup
	ids := make([]string, 20)
	for i := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			a, b := net.Pipe()
			go l.Serve(b)
			p, _ := json.Marshal(r)
			m, _ := json.Marshal(protocol.Envelope{V: 1, Type: "START_DOWNLOAD", RequestID: "q", Payload: p})
			protocol.WriteFrame(a, m)
			if i < 5 { // acknowledgement lost
				time.Sleep(20 * time.Millisecond)
				a.Close()
				return
			}
			defer a.Close()
			if f, err := protocol.ReadFrame(a); err == nil {
				var e protocol.Envelope
				json.Unmarshal(f, &e)
				ids[i] = e.JobID
			}
		}()
	}
	wg.Wait()
	jobs, err := l.Jobs()
	if err != nil || len(jobs) != 1 {
		t.Fatalf("%d jobs, %v", len(jobs), err)
	}
	for i, id := range ids[5:] {
		if id != jobs[0].ID {
			t.Errorf("client %d got %q", i+5, id)
		}
	}
	other := r
	other.Container = "mkv"
	if _, err := l.Submit(context.Background(), other); code(err) != "IDEMPOTENCY_CONFLICT" {
		t.Errorf("conflict: %v", err)
	}
	l.wait(jobs[0].ID, domain.Completed)
	if again := l.submit(r); again.ID != jobs[0].ID || again.State != domain.Completed || len(l.finals()) != 1 {
		t.Errorf("late retry: %+v files %v", again, l.finals())
	}
}

func TestCancelDuringDownloadAndMerge(t *testing.T) { // AV-04
	for _, at := range []string{"download", "merge"} {
		t.Run(at, func(t *testing.T) {
			l := newLab(t, nil)
			r := l.req("/hls/master.m3u8", height(1080), "")
			hold, reached := make(chan struct{}), make(chan struct{}, 9)
			if at == "download" {
				l.mux.HandleFunc("/hls/v1080/seg_0030.ts", func(w http.ResponseWriter, q *http.Request) {
					reached <- struct{}{}
					select {
					case <-hold:
					case <-q.Context().Done():
					}
				})
			}
			j := l.submit(r)
			if at == "download" {
				<-reached
			} else {
				l.wait(j.ID, domain.Merging)
			}
			if _, err := l.Cancel(j.ID); err != nil {
				t.Fatal(err)
			}
			close(hold)
			l.wait(j.ID, domain.Cancelled)
			end := time.Now().Add(5 * time.Second)
			for {
				_, err := os.Stat(filepath.Join(l.cfg.DownloadDir, ".streamcatch", j.ID))
				if os.IsNotExist(err) {
					break
				}
				if time.Now().After(end) {
					t.Fatal("staging not removed after cancel")
				}
				time.Sleep(10 * time.Millisecond)
			}
			if f := l.finals(); len(f) != 0 {
				t.Errorf("published %v", f)
			}
			if k, _ := l.Job(j.ID); k.State != domain.Cancelled {
				t.Errorf("state %s", k.State)
			}
		})
	}
}

func TestExistingFilesAreNeverOverwritten(t *testing.T) {
	l := newLab(t, nil)
	a := l.wait(l.submit(l.req("/progressive.mp4", height(720), "")).ID, domain.Completed)
	os.WriteFile(a.OutputPath, []byte("mine"), 0o600)
	b := l.wait(l.submit(l.req("/progressive.mp4", height(720), "")).ID, domain.Completed)
	if a.OutputPath == b.OutputPath {
		t.Fatal("same path")
	}
	if c, _ := os.ReadFile(a.OutputPath); string(c) != "mine" {
		t.Fatal("overwritten")
	}
}

func TestSnapshotHasNoEventGapAndHidesURLs(t *testing.T) {
	l := newLab(t, nil)
	a, b := net.Pipe()
	defer a.Close()
	go l.Serve(b)
	ask := func(typ string, p any) {
		raw, _ := json.Marshal(p)
		m, _ := json.Marshal(protocol.Envelope{V: 1, Type: typ, RequestID: typ, Payload: raw})
		if err := protocol.WriteFrame(a, m); err != nil {
			t.Fatal(err)
		}
	}
	r := l.req("/progressive.mp4", height(720), "")
	ask("GET_DOWNLOADS", map[string]int{"limit": 50})
	revision, done := int64(-1), false
	a.SetReadDeadline(time.Now().Add(20 * time.Second))
	for !done {
		f, err := protocol.ReadFrame(a)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(f), l.url) {
			t.Fatalf("media URL exposed: %s", f)
		}
		var e protocol.Envelope
		json.Unmarshal(f, &e)
		switch {
		case e.RequestID == "GET_DOWNLOADS":
			revision = e.Revision
			ask("START_DOWNLOAD", r)
		case e.RequestID == "":
			if e.Revision != revision+1 {
				t.Fatalf("revision jumped from %d to %d", revision, e.Revision)
			}
			revision = e.Revision
			done = strings.Contains(string(f), `"state":"COMPLETED"`)
		}
	}
}
