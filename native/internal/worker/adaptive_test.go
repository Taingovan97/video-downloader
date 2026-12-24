//go:build testfixtures

package worker

import (
	"bytes"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/testmedia"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(testmedia.Dir(t), filepath.FromSlash(name)))
	if err != nil {
		t.Fatal(err)
	}
	return b
}
func serve(body []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { w.Write(body) }
}

// segments lists 1 s of HLS fixture media per number.
func segments(dir string, seconds float64, numbers ...int) (s string) {
	for _, n := range numbers {
		s += fmt.Sprintf("#EXTINF:%f,\n/hls/%s/seg_%04d.ts\n", seconds, dir, n)
	}
	return
}
func span(a, b int) (n []int) {
	for ; a <= b; a++ {
		n = append(n, a)
	}
	return
}

const (
	listHead   = "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-PLAYLIST-TYPE:VOD\n"
	listEnd    = "#EXT-X-ENDLIST\n"
	breakTag   = "#EXT-X-DISCONTINUITY\n"
	splitTrack = "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",DEFAULT=YES,LANGUAGE=\"en\",URI=\"audio.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=640x360,CODECS=\"avc1.42c01e,mp4a.40.2\",AUDIO=\"a\"\nvideo.m3u8\n"
)

func (l *lab) split(video, audio string) {
	l.mux.HandleFunc("/x/master.m3u8", serve([]byte(splitTrack)))
	l.mux.HandleFunc("/x/video.m3u8", serve([]byte(listHead+video+listEnd)))
	l.mux.HandleFunc("/x/audio.m3u8", serve([]byte(listHead+audio+listEnd)))
}
func (l *lab) check(path string, h int, lang string, want testmedia.Want) testmedia.Report {
	l.t.Helper()
	j := l.wait(l.submit(l.req(path, height(h), lang)).ID, domain.Completed)
	r, err := testmedia.Inspect(j.OutputPath)
	if err != nil {
		l.t.Fatal(err)
	}
	if p := testmedia.Problems(r, want); len(p) > 0 {
		l.t.Error(p)
	}
	l.t.Log(r)
	return r
}
func want(w, h, tone int, dur float64) testmedia.Want {
	return testmedia.Want{W: w, H: h, FPS: 30, VCodec: "h264", Tone: tone, Dur: dur}
}

func TestSectionsWithTheirOwnTimeline(t *testing.T) { // HL-01, DS-01, HD-02
	for _, c := range []struct {
		name, path string
		h          int
		lang       string
		want       testmedia.Want
	}{
		{"hls ts 720 en", "/disc/ts/master.m3u8", 720, "en", want(1280, 720, 440, 12)},
		{"hls ts 360 vi", "/disc/ts/master.m3u8", 360, "vi", want(640, 360, 880, 12)},
		{"hls mp4 720 vi", "/disc/mp4/master.m3u8", 720, "vi", want(1280, 720, 880, 12)},
		{"hls mp4 360 en", "/disc/mp4/master.m3u8", 360, "en", want(640, 360, 440, 12)},
		{"dash periods 720 en", "/periods/manifest.mpd", 720, "en", want(1280, 720, 440, 12)},
		{"dash periods 360 vi", "/periods/manifest.mpd", 360, "vi", want(640, 360, 880, 12)},
	} {
		t.Run(c.name, func(t *testing.T) { t.Parallel(); newLab(t, nil).check(c.path, c.h, c.lang, c.want) })
	}
	t.Run("time jumps forward", func(t *testing.T) {
		t.Parallel()
		l := newLab(t, nil)
		l.split(segments("v360", 1, span(0, 3)...)+breakTag+segments("v360", 1, span(98, 101)...),
			segments("a_en", 1.002667, span(0, 3)...)+breakTag+segments("a_en", 1.002667, span(98, 101)...))
		l.check("/x/master.m3u8", 360, "en", want(640, 360, 440, 8))
	})
}

func TestSoundThatStartsLateStaysInPlace(t *testing.T) { // AV-02, HD-02
	l := newLab(t, nil)
	j := l.wait(l.submit(l.req("/late/master.m3u8", height(360), "en")).ID, domain.Completed)
	r, err := testmedia.Inspect(j.OutputPath)
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(r.Duration-102) > .25 || math.Abs(r.EndSyncOffset) > .1 || r.StartColor != "red" || r.EndColor != "blue" || r.EndTone != 2000 || r.StartTone != 0 || r.MidTone != 440 {
		t.Error(r)
	}
}

func TestIncompleteAdaptiveSourcesAreRejected(t *testing.T) { // HD-03
	half := func(t *testing.T, name string) []byte { b := fixture(t, name); return b[:len(b)/2/188*188] }
	for name, c := range map[string]struct {
		path  string
		setup func(*testing.T, *lab)
		want  string
	}{
		"hls: a segment repeats the previous one": {"/hls/master.m3u8", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/hls/v360/seg_0050.ts", serve(fixture(t, "hls/v360/seg_0049.ts")))
		}, "VERIFICATION_FAILED"},
		"hls: half a picture segment": {"/hls/master.m3u8", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/hls/v360/seg_0050.ts", serve(half(t, "hls/v360/seg_0050.ts")))
		}, "VERIFICATION_FAILED"},
		"hls: sound segment of another time": {"/hls/master.m3u8", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/hls/a_en/seg_0050.ts", serve(fixture(t, "hls/a_en/seg_0049.ts")))
		}, "VERIFICATION_FAILED"},
		"dash: a chunk repeats the previous one": {"/dash/manifest.mpd", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/dash/seg/chunk_0_00050.m4s", serve(fixture(t, "dash/seg/chunk_0_00049.m4s")))
		}, "VERIFICATION_FAILED"},
		"dash: missing chunk": {"/dash/manifest.mpd", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/dash/seg/chunk_0_00050.m4s", http.NotFound)
		}, "HTTP_404"},
		"dash: missing chunk in a later period": {"/periods/manifest.mpd", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/periods/p2/chunk_0_00003.m4s", http.NotFound)
		}, "HTTP_404"},
		"dash: refused for good": {"/dash/manifest.mpd", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/dash/seg/chunk_0_00050.m4s", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(403) })
		}, "EXPIRED_OR_FORBIDDEN"},
		"hls: chosen quality is shorter than the video": {"/hls/master.m3u8", func(t *testing.T, l *lab) {
			l.mux.HandleFunc("/hls/v360/index.m3u8", serve([]byte(listHead+segments("v360", 1, span(0, 49)...)+listEnd)))
		}, "VERIFICATION_FAILED"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t, nil)
			r := l.req(c.path, height(360), "")
			c.setup(t, l)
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

func TestSectionsThatCannotBeJoinedAreRejected(t *testing.T) { // HD-03, AC-08
	for name, c := range map[string]struct{ video, audio, want string }{
		"another picture size": {segments("v360", 1, span(0, 3)...) + breakTag + segments("v480", 1, span(98, 101)...),
			segments("a_en", 1.002667, span(0, 3)...) + breakTag + segments("a_en", 1.002667, span(98, 101)...), "UNSUPPORTED_DISCONTINUITY"},
		"breaks in the picture only": {segments("v360", 1, span(0, 3)...) + breakTag + segments("v360", 1, span(98, 101)...),
			segments("a_en", 1.002667, span(0, 7)...), "UNSUPPORTED_DISCONTINUITY"},
		"unrelated clocks": {segments("v360", 1, span(0, 7)...), segments("a_en", 1.002667, span(60, 67)...), "UNSUPPORTED_TIMELINE"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t, nil)
			l.split(c.video, c.audio)
			j := l.wait(l.submit(l.req("/x/master.m3u8", height(360), "")).ID, domain.Failed)
			if j.ErrorCode != c.want || len(l.finals()) != 0 {
				t.Errorf("code %s (%s), want %s; files %v", j.ErrorCode, j.ErrorMessage, c.want, l.finals())
			}
			if _, err := os.Stat(l.staging(j.ID)); !os.IsNotExist(err) {
				t.Error("data that cannot be used was left behind")
			}
		})
	}
}

func TestWholeSecondDurationsInOldPlaylists(t *testing.T) { // HL-01: before version 3, durations are rounded to whole seconds
	l := newLab(t, nil)
	b := regexp.MustCompile(`#EXTINF:[\d.]+,`).ReplaceAllString(string(fixture(t, "hls/a_en/index.m3u8")), "#EXTINF:1,")
	b = regexp.MustCompile(`#EXT-X-(VERSION|INDEPENDENT)[^\n]*\n`).ReplaceAllString(b, "")
	l.mux.HandleFunc("/hls/a_en/index.m3u8", serve([]byte(b)))
	v := strings.ReplaceAll(string(fixture(t, "hls/v360/index.m3u8")), "#EXTINF:1.000000,", "#EXTINF:2,")
	v = regexp.MustCompile(`#EXT-X-(VERSION|INDEPENDENT)[^\n]*\n`).ReplaceAllString(v, "")
	l.mux.HandleFunc("/hls/v360/index.m3u8", serve([]byte(strings.Replace(v, "TARGETDURATION:1", "TARGETDURATION:2", 1))))
	// 1 s segments announced as 2 s are more than rounding explains.
	if j := l.wait(l.submit(l.req("/hls/master.m3u8", height(360), "en")).ID, domain.Failed); j.ErrorCode != "VERIFICATION_FAILED" {
		t.Error(j.ErrorCode, j.ErrorMessage)
	}
	r := newLab(t, nil)
	r.split(strings.ReplaceAll(segments("v360", 1, span(0, 101)...), "1.000000", "1"), strings.ReplaceAll(segments("a_en", 1, span(0, 101)...), "1.000000", "1"))
	r.check("/x/master.m3u8", 360, "en", want(640, 360, 440, 102))
}

func TestSectionsResumeAfterFailure(t *testing.T) { // HD-03, AC-12
	l := newLab(t, nil)
	r := l.req("/periods/manifest.mpd", height(360), "en")
	broken, first := atomic.Bool{}, atomic.Int64{}
	broken.Store(true)
	file := func(name string, before func(http.ResponseWriter) bool) {
		l.mux.HandleFunc("/periods/"+name, func(w http.ResponseWriter, q *http.Request) {
			if before(w) {
				http.ServeFile(w, q, filepath.Join(testmedia.Dir(t), "periods", filepath.FromSlash(name)))
			}
		})
	}
	file("p0/chunk_0_00002.m4s", func(http.ResponseWriter) bool { first.Add(1); return true })
	file("p1/chunk_0_00002.m4s", func(w http.ResponseWriter) bool {
		if broken.Load() {
			w.WriteHeader(503)
		}
		return !broken.Load()
	})
	j := l.wait(l.submit(r).ID, domain.Failed)
	broken.Store(false)
	if _, err := l.Retry(j.ID); err != nil {
		t.Fatal(err)
	}
	if k := l.wait(j.ID, domain.Completed); first.Load() != 1 || k.Attempts != 2 {
		t.Errorf("the finished section was fetched %d times in %d attempts", first.Load(), k.Attempts)
	}
}

// One file per quality, addressed by byte ranges, as PeerTube and Apple's packager write it.
func TestByteRangesInOneFile(t *testing.T) { // HL-01, HD-02
	l := newLab(t, nil)
	pack := func(name string) (file []byte, list string) {
		file = fixture(t, "disc/mp4/"+name+"_0_init.mp4")
		list = fmt.Sprintf("#EXT-X-MAP:URI=\"%s.mp4\",BYTERANGE=\"%d@0\"\n", name, len(file))
		for i := range 4 {
			b := fixture(t, fmt.Sprintf("disc/mp4/%s_0_%02d.m4s", name, i))
			at := fmt.Sprintf("@%d", len(file))
			if i == 2 { // may be left out if the range follows the previous one
				at = ""
			}
			list += fmt.Sprintf("#EXTINF:1.0,\n#EXT-X-BYTERANGE:%d%s\n%s.mp4\n", len(b), at, name)
			file = append(file, b...)
		}
		return
	}
	v, vl := pack("v360")
	a, al := pack("a_en")
	l.split(vl, al)
	for name, b := range map[string][]byte{"v360": v, "a_en": a} {
		l.mux.HandleFunc("/x/"+name+".mp4", func(w http.ResponseWriter, r *http.Request) {
			http.ServeContent(w, r, name+".mp4", time.Time{}, bytes.NewReader(b))
		})
	}
	j := l.wait(l.submit(l.req("/x/master.m3u8", height(360), "en")).ID, domain.Completed)
	r, err := testmedia.Inspect(j.OutputPath)
	if err == nil || !strings.Contains(err.Error(), "end marker") { // the piece ends before the end marker
		t.Fatal(r, err)
	}
	if math.Abs(r.Duration-4) > .25 || r.Width != 640 || r.StartColor != "red" || r.StartTone != 1000 || r.MidTone != 440 || math.Abs(r.SyncOffset) > .1 {
		t.Error(r)
	}
}
