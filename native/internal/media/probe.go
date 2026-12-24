// Package media runs ffmpeg and ffprobe on local data only.
package media

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
)

type Stream struct {
	Type          string
	Codec         string
	Width, Height int
	FPS, Duration float64
	Start         float64
	Language      string
}
type Info struct {
	Streams  []Stream
	Duration float64
}

func (i *Info) First(kind string) *Stream {
	for n := range i.Streams {
		if i.Streams[n].Type == kind {
			return &i.Streams[n]
		}
	}
	return nil
}

// Demuxer identifies a real media container by content. Its result is always forced with -f, so untrusted
// data can never make ffmpeg open a playlist or script that references other resources.
func Demuxer(head []byte) string {
	switch {
	case len(head) > 12 && (string(head[4:8]) == "ftyp" || string(head[4:8]) == "styp" || string(head[4:8]) == "moov"):
		return "mov"
	case bytes.HasPrefix(head, []byte{0x1a, 0x45, 0xdf, 0xa3}):
		return "matroska"
	case len(head) > 188 && head[0] == 0x47 && head[188] == 0x47:
		return "mpegts"
	case bytes.HasPrefix(head, []byte("ID3")) || len(head) > 2 && head[0] == 0xff && (head[1]&0xf6 == 0xf0):
		return "aac"
	}
	return ""
}

// IsSegment reports whether data starts like a media or initialization segment.
func IsSegment(head []byte) bool {
	if len(head) >= 8 {
		switch string(head[4:8]) {
		case "ftyp", "styp", "moov", "moof", "sidx", "emsg", "prft", "free", "ssix":
			return true
		}
	}
	return Demuxer(head) != "" || len(head) >= 4 && string(head[:4]) == "\x1f\x43\xb6\x75" // WebM cluster
}

func Rate(s string) float64 {
	n, d, ok := strings.Cut(s, "/")
	a, _ := strconv.ParseFloat(n, 64)
	if !ok {
		return a
	}
	if b, _ := strconv.ParseFloat(d, 64); b > 0 {
		return a / b
	}
	return 0
}

// Probe inspects a local file, or the given bytes when input is not nil.
func Probe(ctx context.Context, ffprobe, demuxer, path string, input io.Reader) (*Info, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	args := []string{"-v", "error", "-protocol_whitelist", "file,pipe", "-print_format", "json", "-show_streams", "-show_format"}
	if demuxer != "" {
		args = append(args, "-f", demuxer)
	}
	if input != nil {
		path = "pipe:0"
	}
	cmd := exec.Command(ffprobe, append(args, "-i", path)...)
	var out, errb bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = input, &out, &errb
	if err := platform.Run(ctx, cmd); err != nil {
		return nil, toolError("ffprobe", ffprobe, err, errb.String())
	}
	var j struct {
		Streams []struct {
			CodecType string            `json:"codec_type"`
			CodecName string            `json:"codec_name"`
			Width     int               `json:"width"`
			Height    int               `json:"height"`
			Avg       string            `json:"avg_frame_rate"`
			Real      string            `json:"r_frame_rate"`
			Duration  string            `json:"duration"`
			Start     string            `json:"start_time"`
			Tags      map[string]string `json:"tags"`
		} `json:"streams"`
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
	}
	if err := json.Unmarshal(out.Bytes(), &j); err != nil {
		return nil, domain.Err("CORRUPT_MEDIA", "ffprobe returned no usable data")
	}
	info := &Info{}
	info.Duration, _ = strconv.ParseFloat(j.Format.Duration, 64)
	for _, s := range j.Streams {
		x := Stream{Type: s.CodecType, Codec: s.CodecName, Width: s.Width, Height: s.Height, FPS: Rate(s.Avg), Language: s.Tags["language"]}
		if x.FPS == 0 {
			x.FPS = Rate(s.Real)
		}
		x.Start, _ = strconv.ParseFloat(s.Start, 64)
		if x.Duration, _ = strconv.ParseFloat(s.Duration, 64); x.Duration == 0 {
			x.Duration = clock(s.Tags["DURATION"])
		}
		info.Streams = append(info.Streams, x)
	}
	return info, nil
}

func clock(s string) (sec float64) { // Matroska stores stream duration as HH:MM:SS.fff
	if s == "" {
		return 0
	}
	for _, p := range strings.Split(s, ":") {
		v, _ := strconv.ParseFloat(p, 64)
		sec = sec*60 + v
	}
	return
}

func toolError(name, path string, err error, stderr string) error {
	if _, ok := err.(*exec.ExitError); ok {
		if i := strings.IndexByte(stderr, '\n'); i > 0 {
			stderr = stderr[:i]
		}
		return &domain.Error{Code: "CORRUPT_MEDIA", Message: name + " rejected the media: " + strings.TrimSpace(stderr), Cause: err}
	}
	if ctxErr(err) {
		return err
	}
	return &domain.Error{Code: "DEPENDENCY_MISSING", Message: name + " could not be started. Run scripts\\setup-tools.ps1 and check the worker's tool directory", Cause: err}
}
func ctxErr(err error) bool { return err == context.Canceled || err == context.DeadlineExceeded }
