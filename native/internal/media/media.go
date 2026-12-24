package media

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
)

type Tools struct{ FFmpeg, FFprobe string }

var muxers = map[string]string{"mp4": "mp4", "webm": "webm", "mkv": "matroska", "m4a": "ipod", "mp3": "mp3"}
var demuxers = map[string]string{"mp4": "mov", "m4a": "mov", "webm": "matroska", "mkv": "matroska", "ts": "mpegts", "aac": "aac", "mp3": "mp3"}

// DurationTolerance covers one frame, encoder priming and MPEG-TS start offsets.
const DurationTolerance = 0.5

// startTolerance is stricter, because a wrong start is heard as sound that does not fit the picture.
const startTolerance = 0.1

func fileDemuxer(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", domain.Err("MERGE_FAILED", "A downloaded stream is missing")
	}
	defer f.Close()
	b := make([]byte, 512)
	n, _ := f.Read(b)
	if d := Demuxer(b[:n]); d != "" {
		return d, nil
	}
	return "", domain.Err("MERGE_FAILED", "A downloaded stream is not valid media")
}

// demuxerNames is what the list reader may open. The type of each file has been checked before.
const demuxerNames = "concat,mov,mp4,m4a,3gp,3g2,mj2,mpegts,matroska,webm,aac"

// input returns the ffmpeg arguments that read a lane as one stream at its position in the output.
func (l *Lane) input(name, dir string) ([]string, error) {
	first := l.files[0]
	args := []string{"-itsoffset", strconv.FormatFloat(first.at, 'f', 6, 64), "-protocol_whitelist", "file"}
	if len(l.files) == 1 {
		return append(args, "-f", first.demuxer, "-i", first.path), nil
	}
	var b strings.Builder
	b.WriteString("ffconcat version 1.0\n")
	for i, f := range l.files {
		if filepath.Dir(f.path) != dir {
			return nil, domain.Err("MERGE_FAILED", "The sections are not in one folder")
		}
		fmt.Fprintf(&b, "file %s\n", filepath.Base(f.path))
		if i+1 < len(l.files) {
			fmt.Fprintf(&b, "duration %.6f\n", l.files[i+1].at-f.at)
		}
		if f.cut > 0 {
			fmt.Fprintf(&b, "outpoint %.6f\n", f.cut)
		}
	}
	list := filepath.Join(dir, name+".ffconcat")
	if err := os.WriteFile(list, []byte(b.String()), 0o600); err != nil {
		return nil, &domain.Error{Code: "STORAGE_ERROR", Message: "The download folder cannot be written", Cause: err}
	}
	return append(args, "-format_whitelist", demuxerNames, "-f", "concat", "-safe", "1", "-i", list), nil
}

// Mux copies the arranged streams into the output container.
// With no separate audio input, audio inside the video input is kept when the plan expects it.
func (t Tools) Mux(ctx context.Context, in *Layout, p *domain.DownloadPlan, out string) error {
	args := []string{"-hide_banner", "-nostdin", "-v", "error", "-y"}
	var maps []string
	n, joined := 0, false
	for _, x := range []struct {
		lane *Lane
		name string
		maps []string
	}{{in.Video, "video", []string{"v:0"}}, {in.Audio, "audio", []string{"a:0"}}} {
		if x.lane == nil {
			continue
		}
		more, err := x.lane.input(x.name, filepath.Dir(x.lane.files[0].path))
		if err != nil {
			return err
		}
		args = append(args, more...)
		if x.name == "video" && in.Audio == nil && p.ExpectedAudio {
			x.maps = append(x.maps, "a:0")
		}
		for _, m := range x.maps {
			maps = append(maps, "-map", fmt.Sprintf("%d:%s", n, m))
		}
		joined = joined || len(x.lane.files) > 1
		n++
	}
	if !joined { // where sections meet, ffmpeg may have to move a decoding time by a tick and reports that as an error
		args = append(args, "-xerror")
	}
	args = append(append(args, maps...), "-c", "copy", "-map_metadata", "-1")
	if p.Convert {
		args = append(args, "-c:a", "libmp3lame", "-q:a", "2")
	}
	if p.AudioLanguage != "" && p.ExpectedAudio {
		args = append(args, "-metadata:s:a:0", "language="+p.AudioLanguage)
	}
	if p.OutputFormat == "mp4" || p.OutputFormat == "m4a" {
		args = append(args, "-movflags", "+faststart")
	}
	args = append(args, "-f", muxers[p.OutputFormat], out)
	var errb bytes.Buffer
	cmd := exec.Command(t.FFmpeg, args...)
	cmd.Stderr = &errb
	if err := platform.Run(ctx, cmd); err != nil {
		if e := toolError("ffmpeg", t.FFmpeg, err, errb.String()); hasCode(e, "CORRUPT_MEDIA") {
			return &domain.Error{Code: "MERGE_FAILED", Message: "The streams could not be combined", Cause: e}
		} else {
			return e
		}
	}
	return nil
}

func hasCode(err error, code string) bool {
	var d *domain.Error
	return errors.As(err, &d) && d.Code == code
}

func fail(format string, a ...any) error {
	return domain.Err("VERIFICATION_FAILED", fmt.Sprintf(format, a...))
}

// Verify checks the finished file against the plan and decodes every frame and sample.
func (t Tools) Verify(ctx context.Context, path string, p *domain.DownloadPlan) error {
	dm := demuxers[p.OutputFormat]
	info, err := Probe(ctx, t.FFprobe, dm, path, nil)
	if err != nil {
		if hasCode(err, "CORRUPT_MEDIA") {
			return fail("The file is not valid media")
		}
		return err
	}
	v, a := info.First("video"), info.First("audio")
	if !p.MetadataUnknown {
		if (v != nil) != p.ExpectedVideo {
			return fail("Picture present: %v, expected: %v", v != nil, p.ExpectedVideo)
		}
		if (a != nil) != p.ExpectedAudio {
			return fail("Sound present: %v, expected: %v", a != nil, p.ExpectedAudio)
		}
	}
	if v == nil && a == nil {
		return fail("The file has no picture or sound")
	}
	if v != nil {
		if p.Height > 0 && (v.Width != p.Width || v.Height != p.Height) {
			return fail("Size is %dx%d, expected %dx%d", v.Width, v.Height, p.Width, p.Height)
		}
		if p.VideoCodec != "" && v.Codec != p.VideoCodec {
			return fail("Video codec is %s, expected %s", v.Codec, p.VideoCodec)
		}
		if p.FPS > 0 && math.Abs(v.FPS-p.FPS) > 0.5 {
			return fail("Frame rate is %.2f, expected %.2f", v.FPS, p.FPS)
		}
	}
	if a != nil && p.AudioCodec != "" && a.Codec != p.AudioCodec {
		return fail("Audio codec is %s, expected %s", a.Codec, p.AudioCodec)
	}
	want, tolerance := p.ExpectedDuration, DurationTolerance+p.DurationSlack
	if want == 0 {
		want = info.Duration
	}
	if math.Abs(info.Duration-want) > tolerance {
		return fail("Duration is %.2f s, expected %.2f s", info.Duration, want)
	}
	lengths := map[string]float64{} // of the streams that must decode completely
	for _, x := range []struct {
		m           string
		s           *Stream
		want, start float64
	}{{"0:v:0", v, p.VideoDuration, p.VideoStart}, {"0:a:0", a, p.AudioDuration, p.AudioStart}} {
		if x.s == nil {
			continue
		}
		if x.want == 0 {
			x.want = want
		}
		if end := x.s.Start + x.s.Duration; x.s.Duration > 0 && math.Abs(end-x.want) > tolerance {
			return fail("The %s stream ends at %.2f s, expected %.2f s", x.s.Type, end, x.want)
		}
		if p.Arranged && math.Abs(x.s.Start-x.start) > startTolerance {
			return fail("The %s stream starts at %.2f s, expected %.2f s", x.s.Type, x.s.Start, x.start)
		}
		lengths[x.m] = x.want
	}
	return t.decode(ctx, path, dm, lengths, tolerance)
}

// decode runs one pass per stream so that the decoded length of each is known.
func (t Tools) decode(ctx context.Context, path, dm string, lengths map[string]float64, tolerance float64) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	run := func(m string, want float64) error {
		var out, errb bytes.Buffer
		cmd := exec.Command(t.FFmpeg, "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file", "-f", dm, "-i", path,
			"-map", m, "-f", "null", "-progress", "pipe:1", "-")
		cmd.Stdout, cmd.Stderr = &out, &errb
		if err := platform.Run(ctx, cmd); err != nil {
			if e := toolError("ffmpeg", t.FFmpeg, err, errb.String()); !hasCode(e, "CORRUPT_MEDIA") {
				return e
			}
			return fail("The file does not decode completely")
		}
		s := out.String()
		if i := strings.LastIndex(s, "out_time_us="); i >= 0 {
			us, _ := strconv.ParseFloat(strings.TrimSpace(strings.SplitN(s[i+12:], "\n", 2)[0]), 64)
			if math.Abs(us/1e6-want) <= tolerance {
				return nil
			}
			return fail("Only %.2f s of %.2f s could be decoded", us/1e6, want)
		}
		return fail("The decoder reported no output")
	}
	errs := make(chan error, 2)
	for m, want := range lengths {
		go func() { errs <- run(m, want) }()
	}
	var first error
	for range lengths {
		if err := <-errs; err != nil && first == nil {
			first = err
			cancel()
		}
	}
	return first
}
