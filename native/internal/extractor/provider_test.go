//go:build testfixtures

package extractor

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	"streamcatch/internal/domain"
	"streamcatch/internal/testmedia"
)

func TestMain(m *testing.M) {
	if os.Getenv("FAKE_YTDLP") != "" {
		os.Exit(testmedia.FakeYtDlp(os.Args[1:]))
	}
	os.Setenv("FAKE_YTDLP", "1") // for child processes
	os.Exit(m.Run())
}

func provider(t *testing.T, kind string) (*VideoMetadata, error) {
	t.Helper()
	mux := http.NewServeMux()
	mux.Handle("/media/", http.StripPrefix("/media/", http.FileServer(http.Dir(testmedia.Dir(t)))))
	s := httptest.NewServer(mux)
	t.Cleanup(s.Close)
	u, _ := url.Parse(s.URL)
	port, _ := strconv.Atoi(u.Port())
	exe, _ := os.Executable()
	r := NewRegistry(Options{FFprobe: testmedia.Tool("ffprobe"), YtDlp: exe})
	return r.Extract(context.Background(), domain.VideoSource{URL: "https://www.youtube.com/watch?v=" + testmedia.ProviderID(kind, port), Title: "page title"})
}
func mustProvide(t *testing.T, kind string) *VideoMetadata {
	t.Helper()
	m, err := provider(t, kind)
	if err != nil {
		t.Fatal(err)
	}
	return m
}
func ids(m *VideoMetadata) (s []string) {
	for _, f := range m.Formats {
		s = append(s, f.ID)
	}
	return
}

func TestProviderAddresses(t *testing.T) {
	const want = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
	for _, u := range []string{want, "https://www.youtube.com/watch?list=PL1&v=aqz-KE-bpKQ&t=3", "https://m.youtube.com/watch?v=aqz-KE-bpKQ", "https://youtu.be/aqz-KE-bpKQ?si=x",
		"https://www.youtube.com/shorts/aqz-KE-bpKQ", "https://www.youtube.com/embed/aqz-KE-bpKQ?rel=0", "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ"} {
		if got, ok := CanonicalProviderURL(u); got != want || !ok || !IsProviderURL(u) {
			t.Errorf("%s -> %q %v", u, got, ok)
		}
	}
	for _, u := range []string{"https://www.youtube.com/", "https://www.youtube.com/redirect?q=http://10.0.0.1/", "https://www.youtube.com/playlist?list=PL1", "https://www.youtube.com/watch?v=short",
		"https://www.youtube.com/watch?v=aqz-KE-bpKQ%0a--exec", "https://www.youtube.com/shorts/aqz-KE-bpKQ/x", "https://www.youtube.com/@name"} {
		if got, ok := CanonicalProviderURL(u); ok {
			t.Errorf("%s accepted as %q", u, got)
		}
		if _, err := registry().Extract(context.Background(), domain.VideoSource{URL: u}); code(err) != "UNSUPPORTED_MEDIA" {
			t.Errorf("%s: %v", u, err)
		}
	}
	for _, u := range []string{"https://notyoutube.com/watch?v=aqz-KE-bpKQ", "https://youtube.com.evil.example/watch?v=aqz-KE-bpKQ"} {
		if IsProviderURL(u) {
			t.Errorf("%s treated as the provider", u)
		}
	}
}

func TestProviderListsRealFormatsOnce(t *testing.T) { // QD-01, QD-05
	m := mustProvide(t, "wide")
	if got := heights(m); !slices.Equal(got, []int{1080, 720, 480, 360}) {
		t.Errorf("heights %v", got) // the HLS copy of 480p is the same choice
	}
	for _, id := range ids(m) {
		if strings.Contains(id, "drc") || strings.Contains(id, "sb") || id == "ytdlp-231" {
			t.Errorf("must not be offered: %s", id)
		}
	}
	if m.Title != "Fixture wide" || m.Thumbnail == "" {
		t.Errorf("title %q thumbnail %q", m.Title, m.Thumbnail)
	}
	if got := heights(mustProvide(t, "hls_")); !slices.Equal(got, []int{360}) {
		t.Errorf("a quality offered only as HLS is missing: %v", got)
	}
	if m := mustProvide(t, "tall"); *m.Formats[0].Width != 1080 || *m.Formats[0].Height != 1920 {
		t.Errorf("portrait size %+v", m.Formats[0])
	}
}

func TestProviderDefaultSound(t *testing.T) { // AV-03
	for kind, want := range map[string]string{
		"wide": "ytdlp-140-en", // the original language, although another is listed first
		"webm": "ytdlp-251-en", // Opus fits WebM, although AAC has more bits
		"tall": "ytdlp-140-en", // AAC fits MP4
	} {
		m := mustProvide(t, kind)
		p, err := m.Plan(m.Formats[0].ID, "", "")
		if err != nil || p.AudioFormatID != want {
			t.Errorf("%s: %+v %v, want %s", kind, p, err, want)
		}
		if out := map[string]string{"webm": "webm"}[kind]; out != "" && p.OutputFormat != out {
			t.Errorf("%s: container %s", kind, p.OutputFormat)
		}
	}
}

func TestProviderPlanUsesExactDurations(t *testing.T) {
	m := mustProvide(t, "wide")
	p, err := m.Plan("ytdlp-137", "ytdlp-140-vi", "")
	if err != nil {
		t.Fatal(err)
	}
	if p.ExpectedDuration != 102 || p.VideoDuration != 102 || p.AudioDuration != 102 || p.AudioLanguage != "vi" || !p.RequiresMerge || p.KeepOriginal {
		t.Errorf("%+v", p) // the page says 103
	}
	if p, _ := mustProvide(t, "prog").Plan("ytdlp-22", "", ""); p == nil || !p.KeepOriginal || p.RequiresMerge {
		t.Errorf("complete file: %+v", p)
	}
}

func TestProviderTracksAreRanges(t *testing.T) { // whole-stream requests are throttled by the provider
	m := mustProvide(t, "wide")
	tr, err := m.Track(context.Background(), "ytdlp-134")
	if err != nil {
		t.Fatal(err)
	}
	var sum int64
	for i, p := range tr.Parts {
		if p.Offset != sum || p.Limit < 1 || p.Limit > 1<<20 {
			t.Fatalf("part %d %+v", i, p)
		}
		sum += p.Limit
	}
	st, _ := os.Stat(testmedia.Dir(t) + "/src/v360.mp4")
	if sum != st.Size() || tr.Size != sum || len(tr.Parts) < 10 {
		t.Errorf("%d parts, %d bytes, size %d, want %d", len(tr.Parts), sum, tr.Size, st.Size())
	}
}

func TestProviderRefusals(t *testing.T) { // AC-08
	for kind, want := range map[string]string{"priv": "PROVIDER_SIGN_IN", "aged": "PROVIDER_SIGN_IN", "bots": "PROVIDER_REFUSED", "gone": "PROVIDER_UNAVAILABLE", "soon": "UNSUPPORTED_LIVE",
		"live": "UNSUPPORTED_LIVE", "drm_": "PROTECTED_CONTENT", "down": "PROVIDER_FAILED"} {
		_, err := provider(t, kind)
		if code(err) != want {
			t.Errorf("%s: %v, want %s", kind, err, want)
			continue
		}
		if r := err.(*domain.Error).Retryable; r != (kind == "down") {
			t.Errorf("%s: retryable %v", kind, r)
		}
	}
}

// yt-dlp numbers the sound tracks of one encoding. The number may move to another language between two requests.
func TestProviderSoundIDsNameTheLanguage(t *testing.T) { // AV-03
	list := func(first, second string) *VideoMetadata {
		m, err := (&YtDlpExtractor{}).parse([]byte(`{"title":"x","duration":5,"formats":[{"format_id":"140-0","ext":"m4a","acodec":"mp4a.40.2","vcodec":"none","protocol":"https","url":"https://a/1","language":"`+first+`"},
{"format_id":"140-1","ext":"m4a","acodec":"mp4a.40.2","vcodec":"none","protocol":"https","url":"https://a/2","language":"`+second+`"}]}`), "s")
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	before, after := list("en", "vi"), list("vi", "en")
	for _, f := range before.Formats {
		p, err := after.Plan(f.ID, "", "")
		if code(err) == "RESELECT_REQUIRED" {
			continue
		}
		if err != nil || p.AudioLanguage != *f.AudioLanguage {
			t.Errorf("%s was %s and became %+v %v", f.ID, *f.AudioLanguage, p, err)
		}
	}
}
