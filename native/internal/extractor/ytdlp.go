package extractor

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"net/url"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
)

// yt-dlp makes its own network requests, which netguard cannot police, so it only ever receives addresses that
// CanonicalProviderURL built. It resolves formats; the streams are fetched by the worker's own downloader.
var providerHosts = []string{"youtube.com", "youtu.be", "youtube-nocookie.com"}

var (
	videoIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	videoPath      = regexp.MustCompile(`^/(?:shorts|embed|live)/([^/]+)/?$`)
)

func providerHost(u *url.URL) string {
	h := strings.ToLower(u.Hostname())
	for _, p := range providerHosts {
		if h == p || strings.HasSuffix(h, "."+p) {
			return p
		}
	}
	return ""
}

func IsProviderURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && providerHost(u) != ""
}

// CanonicalProviderURL reduces a watch, Shorts, embed or short link to one address per video. Every other page is refused.
func CanonicalProviderURL(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	id := ""
	switch host := providerHost(u); {
	case host == "":
		return "", false
	case host == "youtu.be":
		id = strings.Trim(u.Path, "/")
	case u.Path == "/watch":
		id = u.Query().Get("v")
	default:
		if m := videoPath.FindStringSubmatch(u.Path); m != nil {
			id = m[1]
		}
	}
	if !videoIDPattern.MatchString(id) {
		return "", false
	}
	return "https://www.youtube.com/watch?v=" + id, true
}

func NotAVideo() error {
	return domain.Err("UNSUPPORTED_MEDIA", "This page is not a single video. Open the video and try again")
}

type YtDlpExtractor struct{ r *Registry }

func (*YtDlpExtractor) Name() string                        { return "yt-dlp" }
func (*YtDlpExtractor) CanHandle(s domain.VideoSource) bool { return s.Kind == domain.KindProvider }
func (e *YtDlpExtractor) Extract(ctx context.Context, s domain.VideoSource) (*VideoMetadata, error) {
	address, ok := CanonicalProviderURL(s.URL)
	if !ok {
		return nil, NotAVideo()
	}
	o := e.r.opts
	if o.YtDlp == "" {
		return nil, domain.Err("DEPENDENCY_MISSING", "yt-dlp is not installed. Run scripts\\setup-tools.ps1")
	}
	args := []string{"--ignore-config", "--no-plugin-dirs", "--use-extractors", "youtube", "--no-playlist", "--no-warnings", "--dump-single-json"}
	if o.Node != "" {
		args = append(args, "--js-runtimes", "node:"+o.Node)
	}
	cmd := exec.Command(o.YtDlp, append(args, "--", address)...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := platform.Run(ctx, cmd); err != nil {
		if _, ok := err.(*exec.ExitError); ok {
			return nil, refusal(errb.String())
		}
		if ctx.Err() != nil {
			return nil, err
		}
		return nil, &domain.Error{Code: "DEPENDENCY_MISSING", Message: "yt-dlp could not run", Cause: err}
	}
	return e.parse(out.Bytes(), hashID(address))
}

// refusal turns yt-dlp's message into advice. The message itself is not passed on.
func refusal(stderr string) error {
	s := strings.ToLower(stderr)
	for _, c := range []struct{ code, message, words string }{
		{"PROVIDER_REFUSED", "The provider is refusing automated requests from this connection. Wait a while and try again", "not a bot|http error 429|too many requests"},
		{"UNSUPPORTED_LIVE", "Live and upcoming streams are not supported yet", "live event|premieres in|is offline"},
		{"PROTECTED_CONTENT", "This video is protected by DRM and cannot be downloaded", "drm protected"},
		{"PROVIDER_SIGN_IN", "This video needs an account. StreamCatch does not use your sign-in, so it cannot download it", "private video|sign in|members-only|members on level|join this channel|requires payment"},
		{"PROVIDER_UNAVAILABLE", "The provider says that this video is not available", "video unavailable|not available|has been removed|been terminated|does not exist"},
	} {
		for _, w := range strings.Split(c.words, "|") {
			if strings.Contains(s, w) {
				return domain.Err(c.code, c.message)
			}
		}
	}
	return &domain.Error{Code: "PROVIDER_FAILED", Message: "The provider did not return this video. If this keeps happening, yt-dlp may need an update", Retryable: true}
}

type ytFormat struct {
	ID         string `json:"format_id"`
	URL        string
	Ext        string
	VCodec     string
	ACodec     string
	Width      *int
	Height     *int
	FPS        *float64
	VBR, ABR   *float64
	Language   *string
	Preference float64         `json:"language_preference"` // highest for the original sound
	Channels   int             `json:"audio_channels"`
	Note       string          `json:"format_note"`
	Size       *int64          `json:"filesize"`
	Approx     *float64        `json:"filesize_approx"`
	Range      *string         `json:"dynamic_range"`
	DRM        json.RawMessage `json:"has_drm"`
	Protocol   string
	Options    struct {
		Chunk int64 `json:"http_chunk_size"`
	} `json:"downloader_options"`
}

var trackNumber = regexp.MustCompile(`-\d+$`)

// soundID names a sound format by encoding and language. yt-dlp numbers the tracks of one encoding, and that number
// could belong to another language after a refresh.
func soundID(f *ytFormat) string {
	if val(f.Language) == "" {
		return f.ID
	}
	return trackNumber.ReplaceAllString(f.ID, "") + "-" + *f.Language
}

func (f *ytFormat) hls() bool { return f.Protocol == "m3u8_native" || f.Protocol == "m3u8" }

// seconds is the exact length of the stream, which the provider states in its address.
func (f *ytFormat) seconds() float64 {
	if u, err := url.Parse(f.URL); err == nil {
		if d, err := strconv.ParseFloat(u.Query().Get("dur"), 64); err == nil && d > 0 {
			return d
		}
	}
	return 0
}

const maxChunk = 10 << 20

// track splits a stream into ranges. The provider slows down requests for a whole stream to about playback speed.
func (f *ytFormat) track() *Track {
	t := &Track{Duration: f.seconds(), Origin: new(float64)} // files of one video share a clock that starts at 0
	if val(f.Size) <= 0 {
		t.Parts = []Part{{URL: f.URL}}
		return t
	}
	chunk := f.Options.Chunk
	if chunk < 64<<10 || chunk > maxChunk {
		chunk = maxChunk
	}
	t.Size = *f.Size
	for o := int64(0); o < t.Size; o += chunk {
		t.Parts = append(t.Parts, Part{URL: f.URL, Offset: o, Limit: min(chunk, t.Size-o)})
	}
	return t
}

func (e *YtDlpExtractor) parse(b []byte, id string) (*VideoMetadata, error) {
	var j struct {
		Title     string
		Duration  *float64
		Thumbnail string
		IsLive    bool `json:"is_live"`
		Formats   []ytFormat
	}
	if err := json.Unmarshal(b, &j); err != nil {
		return nil, domain.Err("PROVIDER_FAILED", "yt-dlp returned unreadable data")
	}
	if j.IsLive {
		return nil, live()
	}
	m := &VideoMetadata{SourceID: id, Title: j.Title, Duration: j.Duration, RelatedURLs: []string{}, durations: map[string]float64{}, rounded: true}
	if strings.HasPrefix(j.Thumbnail, "https://") {
		m.Thumbnail = j.Thumbnail
	}
	type entry struct {
		raw *ytFormat
		f   domain.VideoFormat
	}
	var video, audio []entry
	sources := map[string]*ytFormat{}
	drm := false
	bps := func(k *float64) *int64 { return ptr(int64(val(k) * 1000)) }
	// Files come before playlists, so that a playlist can be recognized as a copy of a file.
	slices.SortStableFunc(j.Formats, func(a, b ytFormat) int { return cmp.Compare(btoi(a.hls()), btoi(b.hls())) })
	for i := range j.Formats {
		f := &j.Formats[i]
		hasV, hasA := f.VCodec != "" && f.VCodec != "none", f.ACodec != "" && f.ACodec != "none"
		if !hasV && !hasA {
			continue
		}
		if d := string(f.DRM); d != "" && d != "false" && d != "null" {
			drm = true
			continue
		}
		// Sound with a compressed dynamic range ("DRC") is a processed copy of another entry.
		if f.URL == "" || !f.hls() && f.Protocol != "https" && f.Protocol != "http" || strings.Contains(f.Note, "DRC") || strings.HasSuffix(f.ID, "-drc") {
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
			if f.hls() && slices.ContainsFunc(video, func(x entry) bool {
				return val(x.f.Width) == val(o.Width) && val(x.f.Height) == val(o.Height) && val(x.f.FPS) == val(o.FPS) && val(x.f.VideoCodec) == val(o.VideoCodec) && sdr(x.f.DynamicRange) == sdr(o.DynamicRange)
			}) {
				continue
			}
			video = append(video, entry{f, o})
		} else if f.hls() {
			continue // the same sound is offered as a file
		} else {
			o.ID = "ytdlp-" + soundID(f)
			if slices.ContainsFunc(audio, func(x entry) bool { return x.f.ID == o.ID }) {
				o.ID += "-" + f.ID // two tracks in one language
			}
			audio = append(audio, entry{f, o})
		}
		sources[o.ID], m.durations[o.ID] = f, f.seconds()
	}
	if len(video)+len(audio) == 0 {
		if drm {
			return nil, protected()
		}
		return nil, domain.Err("UNSUPPORTED_MEDIA", "The provider offers no downloadable formats")
	}
	for i := range video {
		v := &video[i].f
		if !v.HasAudio && len(audio) > 0 {
			v.RequiresMerge = true
			fit := "aac"
			if val(v.Container) == "webm" {
				fit = "opus"
			}
			// Best first: original language, a codec that suits the container, stereo, bitrate.
			order := slices.Clone(audio)
			slices.SortStableFunc(order, func(a, b entry) int {
				return cmp.Or(cmp.Compare(b.raw.Preference, a.raw.Preference), cmp.Compare(btoi(val(b.f.AudioCodec) == fit), btoi(val(a.f.AudioCodec) == fit)),
					cmp.Compare(btoi(a.raw.Channels > 2), btoi(b.raw.Channels > 2)), cmp.Compare(val(b.f.AudioBitrate), val(a.f.AudioBitrate)))
			})
			for _, a := range order {
				v.AudioFormatIDs = append(v.AudioFormatIDs, a.f.ID)
			}
		}
		m.Formats = append(m.Formats, *v)
	}
	slices.SortStableFunc(audio, func(a, b entry) int {
		return cmp.Or(cmp.Compare(b.raw.Preference, a.raw.Preference), cmp.Compare(val(a.f.AudioLanguage), val(b.f.AudioLanguage)), cmp.Compare(val(b.f.AudioBitrate), val(a.f.AudioBitrate)))
	})
	for _, a := range audio {
		m.Formats = append(m.Formats, a.f)
	}
	sortFormats(m.Formats)
	m.resolve = func(ctx context.Context, id string) (*Track, error) {
		f := sources[id]
		if f.hls() {
			return (&HLSExtractor{e.r}).track(ctx, f.URL)
		}
		return f.track(), nil
	}
	return m, nil
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

func sdr(r *string) bool { return r == nil || *r == "" || *r == "SDR" }
