//go:build testfixtures

package worker

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"streamcatch/internal/domain"
	"streamcatch/internal/protocol"
	"streamcatch/internal/testmedia"
)

func TestMain(m *testing.M) {
	if os.Getenv("FAKE_YTDLP") != "" {
		os.Exit(testmedia.FakeYtDlp(os.Args[1:]))
	}
	os.Setenv("FAKE_YTDLP", "1") // for child processes
	os.Exit(m.Run())
}

func providerLab(t *testing.T) *lab {
	l := newLab(t, func(c *Config) { c.YtDlp, _ = os.Executable() })
	l.mux.Handle("/media/", http.StripPrefix("/media/", http.FileServer(http.Dir(testmedia.Dir(t)))))
	return l
}
func (l *lab) video(kind, format, audio string) protocol.StartDownload {
	u, _ := url.Parse(l.url)
	port, _ := strconv.Atoi(u.Port())
	return protocol.StartDownload{IdempotencyKey: "provider-" + strconv.FormatInt(keys.Add(1), 10), FormatID: format, AudioFormatID: audio,
		Source: protocol.Source{URL: "https://www.youtube.com/watch?v=" + testmedia.ProviderID(kind, port), Kind: "provider", Title: "page title"}}
}

func TestProviderDownloadsProduceExactlyTheSelection(t *testing.T) { // QD-02..05, AV-01..03
	W := func(w, h, tone int, dur float64) testmedia.Want {
		return testmedia.Want{W: w, H: h, FPS: 30, VCodec: "h264", Tone: tone, Dur: dur}
	}
	for _, c := range []struct {
		name, kind, format, audio, ext string
		want                           testmedia.Want
	}{
		{"1080 default sound", "wide", "ytdlp-137", "", ".mp4", W(1920, 1080, 440, 102)},
		{"360 vi", "wide", "ytdlp-134", "ytdlp-140-vi", ".mp4", W(640, 360, 880, 102)},
		{"audio only vi", "wide", "ytdlp-140-vi", "", ".m4a", testmedia.Want{Tone: 880, Dur: 102}},
		{"short 1080x1920", "tall", "ytdlp-137", "", ".mp4", W(1080, 1920, 440, 12)},
		{"short 360x640", "tall", "ytdlp-134", "", ".mp4", W(360, 640, 440, 12)},
		{"webm", "webm", "ytdlp-247", "", ".webm", testmedia.Want{W: 1280, H: 720, FPS: 30, VCodec: "vp9", Tone: 440, Dur: 12}},
		{"60 fps", "vars", "ytdlp-298", "", ".mp4", testmedia.Want{W: 1280, H: 720, FPS: 60, VCodec: "h264", Tone: 440, Dur: 8}},
		{"hls only", "hls_", "ytdlp-230", "", ".mp4", W(640, 360, 440, 102)},
		{"progressive", "prog", "ytdlp-22", "", ".mp4", W(1280, 720, 440, 12)},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			l := providerLab(t)
			j := l.wait(l.submit(l.video(c.kind, c.format, c.audio)).ID, domain.Completed)
			if j.FormatID != c.format || filepath.Ext(j.OutputPath) != c.ext || !strings.HasPrefix(filepath.Base(j.OutputPath), "Fixture "+strings.Trim(c.kind, "_")) {
				t.Errorf("job %+v", j)
			}
			rep, err := testmedia.Inspect(j.OutputPath)
			if err != nil {
				t.Fatal(err)
			}
			if p := testmedia.Problems(rep, c.want); len(p) > 0 {
				t.Error(p)
			}
			if c.kind == "prog" {
				a, _ := os.ReadFile(j.OutputPath)
				b, _ := os.ReadFile(filepath.Join(testmedia.Dir(t), "progressive.mp4"))
				if string(a) != string(b) {
					t.Error("a complete file must be kept byte for byte")
				}
			}
		})
	}
}

// Links stop working in the middle of the transfer. The same format must continue where it stopped.
func TestProviderExpiryRefreshesTheSameFormat(t *testing.T) { // QD-04
	l := providerLab(t)
	files := http.StripPrefix("/media/", http.FileServer(http.Dir(testmedia.Dir(t))))
	var mu sync.Mutex
	uses, ranges := map[string]int{}, map[string]int{}
	l.mux.HandleFunc("/media/src/v360.mp4", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		k := r.URL.Query().Get("t")
		uses[k]++
		n := uses[k]
		if n <= 6 {
			ranges[r.Header.Get("Range")]++
		}
		mu.Unlock()
		if n > 6 {
			w.WriteHeader(403)
			return
		}
		files.ServeHTTP(w, r)
	})
	j := l.wait(l.submit(l.video("wide", "ytdlp-134", "")).ID, domain.Completed)
	mu.Lock()
	defer mu.Unlock()
	if len(uses) < 3 || j.Attempts != 1 {
		t.Errorf("%d links used, %d attempts", len(uses), j.Attempts)
	}
	for r, n := range ranges {
		if n != 1 || r == "" {
			t.Errorf("range %q served %d times", r, n)
		}
	}
}

func TestProviderNeverSubstitutes(t *testing.T) { // QD-03, AC-11
	l := providerLab(t)
	j := l.wait(l.submit(l.video("wide", "ytdlp-271", "")).ID, domain.Failed)
	if j.ErrorCode != "RESELECT_REQUIRED" || len(l.finals()) != 0 {
		t.Errorf("%s %v", j.ErrorCode, l.finals())
	}
	bad := l.video("wide", "ytdlp-137", "")
	bad.Source.URL = "https://www.youtube.com/redirect?q=x"
	if _, err := l.Submit(context.Background(), bad); code(err) != "UNSUPPORTED_MEDIA" {
		t.Errorf("not a video: %v", err)
	}
	if j := l.wait(l.submit(l.video("priv", "ytdlp-137", "")).ID, domain.Failed); j.ErrorCode != "PROVIDER_SIGN_IN" {
		t.Errorf("private: %s", j.ErrorCode)
	}
}
