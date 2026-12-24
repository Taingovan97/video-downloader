package media

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/testmedia"
)

func tools() Tools { return Tools{testmedia.Tool("ffmpeg"), testmedia.Tool("ffprobe")} }
func plan() *domain.DownloadPlan {
	return &domain.DownloadPlan{Width: 1280, Height: 720, FPS: 30, VideoCodec: "h264", AudioCodec: "aac", ExpectedVideo: true, ExpectedAudio: true, OutputFormat: "mp4", ExpectedDuration: 12, AudioLanguage: "en", RequiresMerge: true}
}
func join(t Tools, ctx context.Context, video, audio string, p *domain.DownloadPlan, out string) error {
	l, err := t.Arrange(ctx, []Section{{Path: video}}, []Section{{Path: audio}})
	if err != nil {
		return err
	}
	return t.Mux(ctx, l, p, out)
}
func code(err error) string {
	var e *domain.Error
	if errors.As(err, &e) {
		return e.Code
	}
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestMuxKeepsPictureSoundAndSync(t *testing.T) { // AV-02
	d, out := testmedia.Dir(t), filepath.Join(t.TempDir(), "o.mp4")
	if err := join(tools(), context.Background(), d+"/src/p720.mp4", d+"/src/a_en_12.m4a", plan(), out); err != nil {
		t.Fatal(err)
	}
	if err := tools().Verify(context.Background(), out, plan()); err != nil {
		t.Fatal(err)
	}
	r, err := testmedia.Inspect(out)
	if err != nil {
		t.Fatal(err)
	}
	if p := testmedia.Problems(r, testmedia.Want{W: 1280, H: 720, FPS: 30, VCodec: "h264", Tone: 440, Dur: 12}); len(p) > 0 {
		t.Fatal(p)
	}
}

func TestVerifyRejectsWrongOutput(t *testing.T) { // AV-03, AV-04
	d, tmp := testmedia.Dir(t), t.TempDir()
	full, _ := os.ReadFile(d + "/progressive.mp4")
	cut, garbage, damaged := tmp+"/cut.mp4", tmp+"/garbage.mp4", tmp+"/damaged.mp4"
	os.WriteFile(cut, full[:len(full)/2], 0o600)
	os.WriteFile(garbage, []byte("not a video"), 0o600)
	bad := append([]byte{}, full...)
	for i := len(bad) / 2; i < len(bad)/2+200_000; i++ {
		bad[i] = 0xAA
	}
	os.WriteFile(damaged, bad, 0o600)
	mod := func(f func(*domain.DownloadPlan)) *domain.DownloadPlan { p := plan(); f(p); return p }
	for name, c := range map[string]struct {
		file string
		p    *domain.DownloadPlan
		ok   bool
	}{
		"valid":            {d + "/progressive.mp4", plan(), true},
		"truncated":        {cut, plan(), false},
		"garbage":          {garbage, plan(), false},
		"damaged payload":  {damaged, plan(), false},
		"missing audio":    {d + "/silent.mp4", plan(), false},
		"genuinely silent": {d + "/silent.mp4", mod(func(p *domain.DownloadPlan) { p.ExpectedAudio = false }), true},
		"unexpected audio": {d + "/progressive.mp4", mod(func(p *domain.DownloadPlan) { p.ExpectedAudio = false }), false},
		"wrong size":       {d + "/progressive.mp4", mod(func(p *domain.DownloadPlan) { p.Width, p.Height = 1920, 1080 }), false},
		"wrong codec":      {d + "/progressive.mp4", mod(func(p *domain.DownloadPlan) { p.VideoCodec = "vp9" }), false},
		"wrong fps":        {d + "/progressive.mp4", mod(func(p *domain.DownloadPlan) { p.FPS = 60 }), false},
		"too short":        {d + "/progressive.mp4", mod(func(p *domain.DownloadPlan) { p.ExpectedDuration = 13 }), false},
	} {
		err := tools().Verify(context.Background(), c.file, c.p)
		if (err == nil) != c.ok {
			t.Errorf("%s: %v", name, err)
		}
		if !c.ok && err != nil && code(err) != "VERIFICATION_FAILED" {
			t.Errorf("%s: code %s", name, code(err))
		}
	}
}

func TestMuxFailures(t *testing.T) { // AV-04
	d, tmp := testmedia.Dir(t), t.TempDir()
	v, a := d+"/src/p720.mp4", d+"/src/a_en_12.m4a"
	junk := tmp + "/junk"
	os.WriteFile(junk, []byte("junk junk junk junk"), 0o600)
	ctx := context.Background()
	if err := join(tools(), ctx, junk, a, plan(), tmp+"/1.mp4"); code(err) != "MERGE_FAILED" {
		t.Errorf("corrupt input: %v", err)
	}
	if err := join(tools(), ctx, v, a, plan(), tmp+"/no/such/dir/1.mp4"); code(err) != "MERGE_FAILED" {
		t.Errorf("nonzero exit: %v", err)
	}
	if err := join(Tools{tmp + "/ffmpeg.exe", testmedia.Tool("ffprobe")}, ctx, v, a, plan(), tmp+"/2.mp4"); code(err) != "DEPENDENCY_MISSING" {
		t.Errorf("missing ffmpeg: %v", err)
	}
	cctx, cancel := context.WithTimeout(ctx, 30*time.Millisecond)
	defer cancel()
	if err := join(tools(), cctx, d+"/src/v1080.mp4", d+"/src/a_en_102.m4a", plan(), tmp+"/3.mp4"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("cancel: %v", err)
	}
	if err := os.Remove(tmp + "/3.mp4"); err != nil && !os.IsNotExist(err) {
		t.Errorf("ffmpeg still holds the output after cancellation: %v", err)
	}
}

func TestVerifyUsesTheLengthOfEachStream(t *testing.T) { // CRITICAL-02
	d, out := testmedia.Dir(t), filepath.Join(t.TempDir(), "o.mp4")
	p := plan() // 8 s of picture with 12 s of sound
	if err := join(tools(), context.Background(), d+"/src/s30.mp4", d+"/src/a_en_12.m4a", p, out); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		video, audio, slack float64
		ok                  bool
	}{{8, 12, 0, true}, {12, 12, 0, false}, {8, 8, 0, false}, {0, 0, 0, false}, {7.2, 12, 0, false}, {7.2, 12, 0.5, true}} {
		p.VideoDuration, p.AudioDuration, p.DurationSlack = c.video, c.audio, c.slack
		if err := tools().Verify(context.Background(), out, p); (err == nil) != c.ok {
			t.Errorf("%+v: %v", c, err)
		}
	}
}
