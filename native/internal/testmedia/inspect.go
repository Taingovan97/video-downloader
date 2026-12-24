// Package testmedia measures decoded output for tests. It is deliberately independent of internal/media.
package testmedia

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

func Root() string {
	if r := os.Getenv("STREAMCATCH_ROOT"); r != "" {
		return r
	}
	_, f, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(f), "..", "..", "..")
}
func Tool(name string) string { return filepath.Join(Root(), "tools", name+".exe") }
func Dir(t testing.TB) string {
	d := filepath.Join(Root(), "test-fixtures", "media")
	if _, err := os.Stat(filepath.Join(d, ".complete")); err != nil {
		t.Fatal("fixtures missing: run test-fixtures/generator/generate.ps1")
	}
	return d
}

type Report struct {
	Width, Height                          int
	FPS                                    float64
	VideoCodec, AudioCodec                 string
	Duration, VideoDuration, AudioDuration float64
	StartColor, EndColor                   string
	StartTone, MidTone, EndTone            int     // Hz
	ToneRatio                              float64 // weakest dominance of the three
	SyncOffset                             float64 // audio marker transition minus video marker transition
	EndSyncOffset                          float64 // the same at the start of the end marker
}

func (r Report) String() string { b, _ := json.Marshal(r); return string(b) }

func sec(f float64) string { return strconv.FormatFloat(f, 'f', 3, 64) }

func ffmpeg(args ...string) ([]byte, error) {
	var e strings.Builder
	c := exec.Command(Tool("ffmpeg"), append([]string{"-v", "error"}, args...)...)
	c.Stderr = &e
	b, err := c.Output()
	if err != nil {
		err = fmt.Errorf("ffmpeg %v: %w: %s", args, err, e.String())
	}
	return b, err
}

func energy(pcm []byte, f int) float64 {
	k, s1, s2 := 2*math.Cos(2*math.Pi*float64(f)/48000), 0.0, 0.0
	for i := 0; i+1 < len(pcm); i += 2 {
		s1, s2 = float64(int16(binary.LittleEndian.Uint16(pcm[i:])))+k*s1-s2, s1
	}
	return s1*s1 + s2*s2 - k*s1*s2
}
func tone(pcm []byte) (hz int, ratio float64) {
	best, second := 0.0, 1.0
	for _, f := range []int{440, 880, 1000, 2000} {
		if e := energy(pcm, f); e > best {
			best, second, hz = e, math.Max(best, 1), f
		} else if e > second {
			second = e
		}
	}
	return hz, best / second
}
func color(rgb []byte) string {
	r, g, b := int(rgb[0]), int(rgb[1]), int(rgb[2])
	switch {
	case r > 150 && g < 80 && b < 80:
		return "red"
	case b > 150 && r < 80 && g < 80:
		return "blue"
	}
	return fmt.Sprintf("rgb(%d,%d,%d)", r, g, b)
}

// Inspect fully decodes the file with -xerror and measures markers, tones and synchronization.
func Inspect(file string) (r Report, err error) {
	out, err := exec.Command(Tool("ffprobe"), "-v", "error", "-show_streams", "-show_format", "-of", "json", file).Output()
	if err != nil {
		return r, fmt.Errorf("ffprobe: %w", err)
	}
	var j struct {
		Streams []struct {
			Type string `json:"codec_type"`
			Name string `json:"codec_name"`
			W    int    `json:"width"`
			H    int    `json:"height"`
			Rate string `json:"avg_frame_rate"`
			Dur  string `json:"duration"`
		}
		Format struct{ Duration string }
	}
	if err = json.Unmarshal(out, &j); err != nil {
		return r, err
	}
	r.Duration, _ = strconv.ParseFloat(j.Format.Duration, 64)
	for _, s := range j.Streams {
		d, _ := strconv.ParseFloat(s.Dur, 64)
		if s.Type == "video" {
			r.Width, r.Height, r.VideoCodec, r.VideoDuration = s.W, s.H, s.Name, d
			var a, b float64
			fmt.Sscanf(s.Rate, "%f/%f", &a, &b)
			r.FPS = a / math.Max(b, 1)
		} else if s.Type == "audio" {
			r.AudioCodec, r.AudioDuration = s.Name, d
		}
	}
	if _, err = ffmpeg("-xerror", "-i", file, "-map", "0:v?", "-map", "0:a?", "-f", "null", "-"); err != nil {
		return r, err
	}
	videoChange := 0.0
	if r.VideoCodec != "" {
		frames, err := ffmpeg("-i", file, "-t", "1.5", "-map", "0:v:0", "-vf", "fps=100,scale=1:1:flags=area", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if err != nil || len(frames) < 300 {
			return r, fmt.Errorf("no start frames: %v", err)
		}
		r.StartColor = color(frames[150:])
		for i := 0; i+2 < len(frames) && color(frames[i:]) == "red"; i += 3 {
			videoChange = float64(i/3+1) / 100
		}
		end, err := ffmpeg("-ss", sec(r.Duration-0.5), "-i", file, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=1:1:flags=area", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if err != nil || len(end) < 3 {
			return r, fmt.Errorf("no end frame: %v", err)
		}
		r.EndColor = color(end)
	}
	if r.AudioCodec != "" {
		pcm := func(at, dur float64) ([]byte, error) {
			return ffmpeg("-ss", sec(at), "-i", file, "-t", sec(dur), "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-")
		}
		r.ToneRatio = math.Inf(1)
		for _, m := range []struct {
			at float64
			hz *int
		}{{0.25, &r.StartTone}, {r.Duration / 2, &r.MidTone}, {r.Duration - 0.7, &r.EndTone}} {
			b, err := pcm(m.at, 0.4)
			if err == nil && len(b) == 0 && m.hz == &r.StartTone { // the sound starts later: reported as tone 0
				continue
			}
			if err != nil || len(b) < 30000 {
				return r, fmt.Errorf("no audio at %.1f s: %v (%d bytes)", m.at, err, len(b))
			}
			var q float64
			*m.hz, q = tone(b)
			r.ToneRatio = math.Min(r.ToneRatio, q)
		}
		if r.VideoCodec != "" {
			b, err := pcm(0, 1.5)
			if err != nil {
				return r, err
			}
			const win = 960 * 2 // 20 ms
			for i := 0; i+win <= len(b); i += win / 2 {
				if energy(b[i:i+win], 1000) < energy(b[i:i+win], r.MidTone) {
					r.SyncOffset = float64(i/2+480)/48000 - videoChange
					break
				}
			}
		}
	}
	if r.VideoCodec != "" && r.AudioCodec != "" {
		from := r.Duration - 1.6
		frames, err := ffmpeg("-ss", sec(from), "-i", file, "-map", "0:v:0", "-vf", "fps=100,scale=1:1:flags=area", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if err != nil {
			return r, err
		}
		// aresample puts silence where the file has none, so positions count from the seek point.
		b, err := ffmpeg("-ss", sec(from), "-i", file, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-")
		if err != nil {
			return r, err
		}
		blue, high := -1.0, -1.0
		for i := 0; i+2 < len(frames) && blue < 0; i += 3 {
			if color(frames[i:]) == "blue" {
				blue = float64(i/3) / 100
			}
		}
		const win = 960 * 2
		for i := 0; i+win <= len(b) && high < 0; i += win / 2 {
			if energy(b[i:i+win], 2000) > energy(b[i:i+win], r.MidTone) {
				high = float64(i/2+480) / 48000
			}
		}
		if blue < 0 || high < 0 {
			return r, fmt.Errorf("end marker not found: picture %.2f, sound %.2f", blue, high)
		}
		r.EndSyncOffset = high - blue
	}
	return r, nil
}

type Want struct {
	W, H   int // 0 = no video expected
	FPS    float64
	VCodec string
	Tone   int // 0 = no audio expected
	Dur    float64
}

// Problems compares a report with independently defined expectations.
func Problems(r Report, w Want) (p []string) {
	bad := func(f string, a ...any) { p = append(p, fmt.Sprintf(f, a...)) }
	near := func(a, b, tol float64) bool { return math.Abs(a-b) <= tol }
	if r.Width != w.W || r.Height != w.H {
		bad("size %dx%d, want %dx%d", r.Width, r.Height, w.W, w.H)
	}
	if !near(r.Duration, w.Dur, .25) {
		bad("duration %.3f, want %.1f", r.Duration, w.Dur)
	}
	if w.H > 0 {
		if r.StartColor != "red" || r.EndColor != "blue" {
			bad("markers %s..%s", r.StartColor, r.EndColor)
		}
		if w.FPS > 0 && !near(r.FPS, w.FPS, .01) {
			bad("fps %.3f, want %.0f", r.FPS, w.FPS)
		}
		if w.VCodec != "" && r.VideoCodec != w.VCodec {
			bad("codec %s, want %s", r.VideoCodec, w.VCodec)
		}
	}
	if (w.Tone > 0) != (r.AudioCodec != "") {
		bad("audio codec %q, want tone %d", r.AudioCodec, w.Tone)
	} else if w.Tone > 0 {
		if r.StartTone != 1000 || r.MidTone != w.Tone || r.EndTone != 2000 || r.ToneRatio < 10 {
			bad("tones %d/%d/%d ratio %.1f, want 1000/%d/2000", r.StartTone, r.MidTone, r.EndTone, r.ToneRatio, w.Tone)
		}
		if w.H > 0 && !near(r.SyncOffset, 0, .1) {
			bad("sync offset %.3f", r.SyncOffset)
		}
		if w.H > 0 && !near(r.EndSyncOffset, 0, .1) {
			bad("sync offset at the end %.3f", r.EndSyncOffset)
		}
	}
	return
}
