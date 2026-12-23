package extractor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os/exec"
	"strings"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
)

// yt-dlp makes its own network requests, which netguard cannot police, so it only ever receives these hosts.
var providerHosts = []string{"youtube.com", "youtu.be"}

func IsProviderURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	for _, p := range providerHosts {
		if h == p || strings.HasSuffix(h, "."+p) {
			return true
		}
	}
	return false
}

type YtDlpExtractor struct{ o Options }

func (*YtDlpExtractor) Name() string                        { return "yt-dlp" }
func (*YtDlpExtractor) CanHandle(s domain.VideoSource) bool { return s.Kind == domain.KindProvider }
func (e *YtDlpExtractor) Extract(ctx context.Context, s domain.VideoSource) (*VideoMetadata, error) {
	if e.o.YtDlp == "" {
		return nil, domain.Err("DEPENDENCY_MISSING", "yt-dlp is not installed. Run scripts\\setup-tools.ps1")
	}
	args := []string{"--ignore-config", "--no-playlist", "--no-warnings", "--dump-single-json"}
	if e.o.Node != "" {
		args = append(args, "--js-runtimes", "node:"+e.o.Node)
	}
	cmd := exec.Command(e.o.YtDlp, append(args, "--", s.URL)...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := platform.Run(ctx, cmd); err != nil {
		if _, ok := err.(*exec.ExitError); ok {
			return nil, &domain.Error{Code: "PROVIDER_FAILED", Message: "The provider did not return this video. It may be private, restricted or removed, or yt-dlp may need an update", Retryable: true, Cause: err}
		}
		return nil, &domain.Error{Code: "DEPENDENCY_MISSING", Message: "yt-dlp could not run", Cause: err}
	}
	return parseYtDlp(out.Bytes(), hashID(s.URL))
}

func parseYtDlp(b []byte, id string) (*VideoMetadata, error) {
	var j struct {
		Title    string
		Duration *float64
		IsLive   bool `json:"is_live"`
		Formats  []struct {
			ID       string `json:"format_id"`
			Ext      string
			VCodec   string
			ACodec   string
			Width    *int
			Height   *int
			FPS      *float64
			VBR, ABR *float64
			Language *string
			Size     *int64          `json:"filesize"`
			Approx   *float64        `json:"filesize_approx"`
			Range    *string         `json:"dynamic_range"`
			DRM      json.RawMessage `json:"has_drm"`
			Protocol string
		}
	}
	if err := json.Unmarshal(b, &j); err != nil {
		return nil, domain.Err("PROVIDER_FAILED", "yt-dlp returned unreadable data")
	}
	if j.IsLive {
		return nil, live()
	}
	m := &VideoMetadata{SourceID: id, Title: j.Title, Duration: j.Duration, RelatedURLs: []string{}}
	var video, audio []domain.VideoFormat
	drm := false
	bps := func(k *float64) *int64 { return ptr(int64(val(k) * 1000)) }
	for _, f := range j.Formats {
		hasV, hasA := f.VCodec != "" && f.VCodec != "none", f.ACodec != "" && f.ACodec != "none"
		if !hasV && !hasA {
			continue
		}
		if d := string(f.DRM); d != "" && d != "false" && d != "null" {
			drm = true
			continue
		}
		vc, _ := codecs(f.VCodec)
		_, ac := codecs(f.ACodec)
		o := domain.VideoFormat{ID: "ytdlp-" + f.ID, SourceID: id, Container: ptr(f.Ext), HasVideo: hasV, HasAudio: hasA, FileSize: f.Size,
			EstimatedFileSize: ptr(int64(val(f.Approx))), Protocol: f.Protocol, Available: true}
		if hasA {
			o.AudioCodec, o.AudioBitrate, o.AudioLanguage = ptr(first(ac, f.ACodec)), bps(f.ABR), f.Language
		}
		if hasV {
			o.Width, o.Height, o.FPS, o.VideoCodec, o.VideoBitrate, o.DynamicRange = f.Width, f.Height, f.FPS, ptr(first(vc, f.VCodec)), bps(f.VBR), f.Range
			video = append(video, o)
		} else {
			audio = append(audio, o)
		}
	}
	if len(video)+len(audio) == 0 {
		if drm {
			return nil, protected()
		}
		return nil, domain.Err("UNSUPPORTED_MEDIA", "The provider offers no downloadable formats")
	}
	for i := range video {
		if !video[i].HasAudio && len(audio) > 0 {
			video[i].RequiresMerge = true
			for _, a := range audio {
				video[i].AudioFormatIDs = append(video[i].AudioFormatIDs, a.ID)
			}
		}
	}
	m.Formats = append(video, audio...)
	sortFormats(m.Formats)
	m.resolve = func(context.Context, string) (*Track, error) {
		return nil, domain.Err("NOT_IMPLEMENTED", fmt.Sprintf("Downloading from this provider arrives in phase 3"))
	}
	return m, nil
}
