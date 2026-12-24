//go:build testfixtures

package extractor

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"streamcatch/internal/domain"
	"streamcatch/internal/testmedia"
)

func serve(t *testing.T) (*httptest.Server, *http.ServeMux) {
	mux := http.NewServeMux()
	mux.Handle("/", http.FileServer(http.Dir(testmedia.Dir(t))))
	s := httptest.NewServer(mux)
	t.Cleanup(s.Close)
	return s, mux
}
func text(mux *http.ServeMux, path, ctype, body string) {
	mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", ctype)
		fmt.Fprint(w, body)
	})
}
func registry() *Registry { return NewRegistry(Options{FFprobe: testmedia.Tool("ffprobe")}) }
func extract(t *testing.T, url string) *VideoMetadata {
	t.Helper()
	m, err := registry().Extract(context.Background(), domain.VideoSource{URL: url, Kind: domain.KindUnknown})
	if err != nil {
		t.Fatal(err)
	}
	return m
}
func heights(m *VideoMetadata) (h []int) {
	for _, f := range m.Formats {
		if f.HasVideo {
			h = append(h, *f.Height)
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

func TestAdaptiveSourcesListExactlyTheRealQualities(t *testing.T) { // QD-01, HL-01, DS-01
	s, _ := serve(t)
	for _, c := range []struct{ path, proto string }{{"/hls/master.m3u8", "hls"}, {"/dash/manifest.mpd", "dash"}} {
		m := extract(t, s.URL+c.path)
		if got := heights(m); !slices.Equal(got, []int{1080, 720, 480, 360}) {
			t.Fatalf("%s: heights %v", c.proto, got)
		}
		if m.Duration == nil || *m.Duration < 101.75 || *m.Duration > 102.25 {
			t.Errorf("%s: duration %v", c.proto, m.Duration)
		}
		var langs []string
		for _, f := range m.Formats {
			if !f.HasVideo {
				langs = append(langs, *f.AudioLanguage)
			} else if f.HasAudio || !f.RequiresMerge || len(f.AudioFormatIDs) != 2 {
				t.Errorf("%s: split video misdescribed: %+v", c.proto, f)
			}
		}
		if !slices.Equal(langs, []string{"en", "vi"}) {
			t.Errorf("%s: languages %v", c.proto, langs)
		}
		tr, err := m.Track(context.Background(), m.Formats[0].ID)
		if err != nil || len(tr.Parts) < 102 {
			t.Fatalf("%s: parts %v %v", c.proto, tr, err)
		}
		for _, p := range tr.Parts {
			res, err := http.Head(p.URL)
			if err != nil || res.StatusCode != 200 {
				t.Fatalf("%s: unresolvable part %s", c.proto, p.URL)
			}
		}
	}
}

func TestVariantsSharingHeightStayDistinct(t *testing.T) { // QD-04
	s, _ := serve(t)
	got := map[string]bool{}
	for _, f := range extract(t, s.URL+"/variants/master.m3u8").Formats {
		if f.HasVideo {
			if f.FPS == nil {
				t.Fatalf("fps unknown for %s", f.ID)
			}
			got[fmt.Sprintf("%d/%.0f/%s", *f.Height, *f.FPS, *f.VideoCodec)] = true
		}
	}
	if len(got) != 3 || !got["720/30/h264"] || !got["720/60/h264"] || !got["720/30/vp9"] {
		t.Fatalf("got %v", got)
	}
}

func TestDirectMedia(t *testing.T) { // QD-03, AV-01
	s, mux := serve(t)
	mux.HandleFunc("/watch/123", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		http.ServeFile(w, r, filepath.Join(testmedia.Dir(t), "progressive.mp4"))
	})
	for path, want := range map[string]string{"/progressive.mp4": "h264 mp4 true", "/watch/123": "h264 mp4 true", "/progressive.webm": "vp9 webm true", "/silent.mp4": "h264 mp4 false"} {
		m := extract(t, s.URL+path)
		if len(m.Formats) != 1 || !slices.Equal(heights(m), []int{720}) {
			t.Fatalf("%s: %+v", path, m.Formats)
		}
		f := m.Formats[0]
		if f.AudioLanguage != nil && *f.AudioLanguage == "und" {
			t.Errorf("%s: an undetermined language must be reported as unknown", path)
		}
		if got := fmt.Sprintf("%s %s %v", *f.VideoCodec, *f.Container, f.HasAudio); got != want || f.RequiresMerge || f.FileSize == nil {
			t.Errorf("%s: got %q %+v", path, got, f)
		}
	}
}

func TestRejectedManifests(t *testing.T) { // BL-04, HD-03
	s, mux := serve(t)
	const m3 = "application/vnd.apple.mpegurl"
	seg := "#EXTINF:1,\n/hls/v360/seg_0000.ts\n"
	head := "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n"
	cases := map[string][3]string{
		"/aes.m3u8":      {m3, head + "#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n" + seg + "#EXT-X-ENDLIST\n", "UNSUPPORTED_ENCRYPTION"},
		"/drm.m3u8":      {m3, head + "#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://k\",KEYFORMAT=\"com.apple.streamingkeydelivery\"\n" + seg + "#EXT-X-ENDLIST\n", "PROTECTED_CONTENT"},
		"/live.m3u8":     {m3, head + seg, "UNSUPPORTED_LIVE"},
		"/empty.m3u8":    {m3, head + "#EXT-X-ENDLIST\n", "MALFORMED_MANIFEST"},
		"/bad.mpd":       {"application/dash+xml", "<MPD><Period>", "MALFORMED_MANIFEST"},
		"/live.mpd":      {"application/dash+xml", `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic"><Period/></MPD>`, "UNSUPPORTED_LIVE"},
		"/drm.mpd":       {"application/dash+xml", `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT5S"><Period><AdaptationSet mimeType="video/mp4"><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/><Representation id="1" bandwidth="1" width="640" height="360" codecs="avc1.42c01e"><BaseURL>x.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`, "PROTECTED_CONTENT"},
		"/page.html":     {"text/html", "<html>", "UNSUPPORTED_MEDIA"},
		"/localseg.m3u8": {m3, head + "#EXTINF:1,\nfile:///c:/windows/win.ini\n#EXT-X-ENDLIST\n", "BLOCKED_DESTINATION"},
	}
	for p, c := range cases {
		text(mux, p, c[0], c[1])
	}
	for p, c := range cases {
		_, err := registry().Extract(context.Background(), domain.VideoSource{URL: s.URL + p})
		if code(err) != c[2] {
			t.Errorf("%s: got %s, want %s", p, code(err), c[2])
		}
	}
	if _, err := registry().Extract(context.Background(), domain.VideoSource{URL: s.URL + "/missing.m3u8"}); code(err) != "HTTP_404" {
		t.Errorf("404: %v", err)
	}
	if _, err := registry().Extract(context.Background(), domain.VideoSource{URL: "blob:" + s.URL + "/x"}); code(err) != "BLOCKED_DESTINATION" {
		t.Errorf("blob: %v", err)
	}
}

func TestDASHNestedBaseURLAndDurationTemplate(t *testing.T) { // DS-01
	s, mux := serve(t)
	text(mux, "/n/deep/x.mpd", "application/dash+xml", `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT9.5S"><BaseURL>../a/</BaseURL><Period><BaseURL>b/</BaseURL>
<AdaptationSet mimeType="video/mp4" codecs="avc1.42c01e" width="640" height="360" frameRate="30000/1001"><BaseURL>c/</BaseURL><SegmentTemplate timescale="1000" duration="2000" startNumber="5" media="$RepresentationID$/$Number%03d$-$Bandwidth$-$$.m4s" initialization="$RepresentationID$/i.mp4"/>
<Representation id="v" bandwidth="77"><BaseURL>d/</BaseURL></Representation></AdaptationSet></Period></MPD>`)
	m := extract(t, s.URL+"/n/deep/x.mpd")
	tr, err := m.Track(context.Background(), m.Formats[0].ID)
	if err != nil || len(tr.Parts) != 6 {
		t.Fatalf("%+v %v", tr, err)
	}
	if tr.Parts[0].URL != s.URL+"/n/a/b/c/d/v/i.mp4" || tr.Parts[1].URL != s.URL+"/n/a/b/c/d/v/005-77-$.m4s" || tr.Parts[5].URL != s.URL+"/n/a/b/c/d/v/009-77-$.m4s" {
		t.Errorf("parts %+v", tr.Parts)
	}
	if f := *m.Formats[0].FPS; f < 29.96 || f > 29.98 {
		t.Errorf("fps %v", f)
	}
}

func TestStandaloneMediaPlaylistIsProbed(t *testing.T) {
	s, _ := serve(t)
	m := extract(t, s.URL+"/hls/v720/index.m3u8")
	if !slices.Equal(heights(m), []int{720}) || m.Formats[0].HasAudio || m.Formats[0].RequiresMerge {
		t.Fatalf("%+v", m.Formats)
	}
}

func TestPlanKeepsTheExactSelection(t *testing.T) { // QD-02, AV-02, AV-03, AV-04
	s, _ := serve(t)
	m := extract(t, s.URL+"/hls/master.m3u8")
	v := m.Formats[3] // 360p
	p, err := m.Plan(v.ID, v.AudioFormatIDs[1], "")
	if err != nil || p.Height != 360 || p.AudioLanguage != "vi" || !p.RequiresMerge || !p.ExpectedAudio || p.OutputFormat != "mp4" {
		t.Fatalf("%+v %v", p, err)
	}
	if _, err := m.Plan(strings.Replace(v.ID, "360", "1440", 1), "", ""); code(err) != "RESELECT_REQUIRED" {
		t.Errorf("unknown id: %v", err)
	}
	if _, err := m.Plan(v.ID, "nope", ""); code(err) != "RESELECT_REQUIRED" {
		t.Errorf("unknown audio: %v", err)
	}
	if _, err := m.Plan(v.ID, "", "webm"); code(err) != "INCOMPATIBLE_CONTAINER" {
		t.Errorf("container: %v", err)
	}
	a, err := m.Plan(v.AudioFormatIDs[0], "", "")
	if err != nil || a.ExpectedVideo || !a.ExpectedAudio || a.OutputFormat != "m4a" {
		t.Errorf("audio only: %+v %v", a, err)
	}
}

func TestYtDlpJSON(t *testing.T) { // QD-05 parsing only
	b, err := os.ReadFile("testdata/ytdlp.json")
	if err != nil {
		t.Fatal(err)
	}
	m, err := (&YtDlpExtractor{}).parse(b, "src")
	if err != nil {
		t.Fatal(err)
	}
	if got := heights(m); !slices.Equal(got, []int{1080, 360}) {
		t.Fatalf("heights %v", got)
	}
	if !m.Formats[0].RequiresMerge || m.Formats[1].RequiresMerge || !m.Formats[1].HasAudio {
		t.Errorf("%+v", m.Formats)
	}
	if _, err := (&YtDlpExtractor{}).parse([]byte(`{"title":"x","formats":[{"format_id":"1","height":720,"width":1280,"vcodec":"avc1","acodec":"none","has_drm":true}]}`), "s"); code(err) != "PROTECTED_CONTENT" {
		t.Errorf("drm: %v", err)
	}
}
