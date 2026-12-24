package media

import (
	"context"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"streamcatch/internal/domain"
	"streamcatch/internal/testmedia"
)

func make1(t *testing.T, name string, args ...string) string {
	t.Helper()
	out := filepath.Join(t.TempDir(), name)
	if b, err := exec.Command(testmedia.Tool("ffmpeg"), append(append([]string{"-v", "error", "-y"}, args...), out)...).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, b)
	}
	return out
}
func declared(path string, d, segment float64) []Section {
	return []Section{{Path: path, Timing: Timing{Declared: d, Segment: segment}}}
}

func TestSoundAndPictureKeepTheirDistance(t *testing.T) { // AV-02
	d := testmedia.Dir(t)
	clock := func(name, in string, at string) string {
		return make1(t, name, "-i", d+in, "-c", "copy", "-muxdelay", "0", "-output_ts_offset", at, "-f", "mpegts")
	}
	for _, c := range []struct {
		name, video, audio string // start times
		want               [2]float64
	}{
		{"together", "0", "0", [2]float64{0, 0}},
		{"sound two seconds later", "5", "7", [2]float64{0, 2}},
		{"sound two seconds earlier", "7", "5", [2]float64{2, 0}},
	} {
		l, err := tools().Arrange(context.Background(), declared(clock("v.ts", "/src/p720.mp4", c.video), 12, 1), declared(clock("a.ts", "/src/a_en_12.m4a", c.audio), 12, 1))
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if math.Abs(l.Video.Start-c.want[0]) > .05 || math.Abs(l.Audio.Start-c.want[1]) > .05 {
			t.Errorf("%s: picture at %.3f, sound at %.3f", c.name, l.Video.Start, l.Audio.Start)
		}
	}
}

func TestClockThatStartsAgain(t *testing.T) { // the 33-bit clock of MPEG-TS overflows between the starts of sound and picture
	mk := func(kind string, start float64) *scan {
		return &scan{demuxer: "mpegts", start: start, kinds: map[string]*span{kind: {start: start, end: start + 10}}}
	}
	in := [2][]Section{{{}}, {{}}}
	for _, c := range [][3]float64{{tsWrap - 1, 1, 2}, {1, tsWrap - 1, -2}, {100, 101, 1}} {
		o, err := origins(in, [2][]*scan{{mk("video", c[0])}, {mk("audio", c[1])}}, [2]int{0, 0}, [2]int{1, 1})
		if err != nil {
			t.Fatal(err)
		}
		if got := (c[1] - o[1]) - (c[0] - o[0]); math.Abs(got-c[2]) > 1e-6 {
			t.Errorf("%v: sound is %.3f s after the picture, want %.0f", c, got, c[2])
		}
	}
}

func TestHolesAreFound(t *testing.T) { // HD-03
	d := testmedia.Dir(t)
	drop := func(name, expr string) string {
		return make1(t, name, "-i", d+"/src/p720.mp4", "-vf", "select='"+expr+"'", "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-f", "mpegts")
	}
	for _, c := range []struct {
		name, file string
		ok         bool
	}{
		{"complete", drop("a.ts", "1"), true},
		{"half a second missing", drop("b.ts", "not(between(t,5,5.45))"), false},
		{"slides with uneven steps", drop("c.ts", "eq(n,0)+eq(n,20)+eq(n,50)+eq(n,95)+eq(n,120)+eq(n,150)+eq(n,170)+eq(n,210)+eq(n,240)+eq(n,290)+eq(n,330)+eq(n,359)"), true},
		{"slides with a missing segment", drop("d.ts", "eq(n,0)+eq(n,20)+eq(n,50)+eq(n,95)+eq(n,120)+eq(n,240)+eq(n,290)+eq(n,330)+eq(n,359)"), false},
	} {
		_, err := tools().Arrange(context.Background(), declared(c.file, 12, 2), nil)
		if c.name[0] == 's' && err != nil && c.ok { // the last slide has no length of its own
			_, err = tools().Arrange(context.Background(), []Section{{Path: c.file, Timing: Timing{Declared: 12, Slack: 1, Segment: 2}}}, nil)
		}
		if (err == nil) != c.ok {
			t.Errorf("%s: %v", c.name, err)
		}
		if !c.ok && code(err) != "VERIFICATION_FAILED" {
			t.Errorf("%s: %v", c.name, err)
		}
	}
}

func TestExtraTracksDoNotMatter(t *testing.T) { // captions or timed metadata may exist in some sections only
	d := testmedia.Dir(t)
	text := filepath.Join(t.TempDir(), "s.srt")
	os.WriteFile(text, []byte("1\n00:00:01,000 --> 00:00:20,000\nText\n"), 0o600)
	plain := make1(t, "a.mp4", "-i", d+"/src/d_v360_0.mp4", "-c", "copy")
	extra := make1(t, "b.mp4", "-i", d+"/src/d_v360_1.mp4", "-i", text, "-map", "0:v", "-map", "1:s", "-c:v", "copy", "-c:s", "mov_text")
	l, err := tools().Arrange(context.Background(), []Section{{Path: plain}, {Path: extra, Timing: Timing{Group: 1}}}, nil)
	if err != nil || math.Abs(l.Duration-8) > .05 {
		t.Errorf("%+v %v", l, err)
	}
}

func TestTracksMayEndApartIfTheSourceSaysSo(t *testing.T) { // HD-02: a real Vimeo video, picture 887.25 s, sound 888.01 s
	for _, c := range []struct {
		name            string
		declared, sound float64
		ok              bool
	}{
		{"stated by its own playlist", 887.25, 887.25, true},
		{"playlist states more than there is", 888.01, 887.25, false},
		{"much shorter, though stated", 885, 885, false},
	} {
		section := func(d float64) []Section { return []Section{{Timing: Timing{Declared: d}}} }
		l := Layout{Video: &Lane{End: 888.01}, Audio: &Lane{End: c.sound}, Duration: 888.01}
		p := domain.DownloadPlan{ExpectedDuration: 888.01}
		err := l.Apply(&p, section(888.01), section(c.declared))
		if (err == nil) != c.ok {
			t.Errorf("%s: %v", c.name, err)
		}
		if err == nil && (p.VideoDuration != 888.01 || p.AudioDuration != c.sound || p.ExpectedDuration != 888.01) {
			t.Errorf("%s: plan %+v", c.name, p)
		}
		// The other way round: the length of the video comes from the playlist of the shorter picture.
		l = Layout{Video: &Lane{End: c.sound}, Audio: &Lane{End: 888.01}, Duration: 888.01}
		p = domain.DownloadPlan{ExpectedDuration: c.declared}
		if err := l.Apply(&p, section(c.declared), section(888.01)); (err == nil) != c.ok {
			t.Errorf("%s, shorter picture: %v", c.name, err)
		}
	}
}
