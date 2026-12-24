// Package extractor turns a source into real, selectable formats and resolves a selected format to fetchable parts.
package extractor

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/media"
	"streamcatch/internal/netguard"
)

type VideoExtractor interface {
	Name() string
	CanHandle(source domain.VideoSource) bool
	Extract(ctx context.Context, source domain.VideoSource) (*VideoMetadata, error)
}

type VideoMetadata struct {
	SourceID    string               `json:"sourceId"`
	Kind        domain.SourceKind    `json:"kind"`
	Title       string               `json:"title"`
	Duration    *float64             `json:"duration"`
	Thumbnail   string               `json:"thumbnail,omitempty"`
	Formats     []domain.VideoFormat `json:"formats"`
	RelatedURLs []string             `json:"relatedUrls"` // child playlists that belong to this asset

	resolve   func(ctx context.Context, formatID string) (*Track, error)
	durations map[string]float64 // exact length per format, where the provider states it
	rounded   bool               // Duration is in whole seconds
}

// Track is one selected stream as an ordered list of parts.
type Track struct {
	FormatID string
	Parts    []Part
	Duration float64
	Size     int64 // 0 = unknown
	// CheckParts asks the downloader to confirm that every part begins like a media segment.
	CheckParts bool
	// Sections divides the parts where the timeline or the decoder settings change. Empty = one section, timing unknown.
	Sections []Section
	Origin   *float64 // of a track without sections, see media.Timing
}

// Section starts at part First and ends before the next section.
type Section struct {
	First int
	media.Timing
}

// Pieces counts the files a track is downloaded to.
func (t *Track) Pieces() int { return max(1, len(t.Sections)) }

// Piece returns one section as a track of its own.
func (t *Track) Piece(i int) *Track {
	if len(t.Sections) < 2 {
		return t
	}
	p, end := *t, len(t.Parts)
	if i+1 < len(t.Sections) {
		end = t.Sections[i+1].First
	}
	p.Parts, p.Size, p.Sections = t.Parts[t.Sections[i].First:end], 0, t.Sections[i:i+1]
	return &p
}

// Timing returns the timing of one section.
func (t *Track) Timing(i int) media.Timing {
	if len(t.Sections) == 0 {
		return media.Timing{Origin: t.Origin}
	}
	return t.Sections[i].Timing
}

type Part struct {
	URL           string
	Offset, Limit int64 // Limit 0 = whole resource
}

type Options struct{ FFprobe, YtDlp, Node string }

// Registry tries extractors in priority order after classifying the source by its content.
type Registry struct {
	client     *http.Client
	opts       Options
	extractors []VideoExtractor
}

func NewRegistry(o Options) *Registry {
	r := &Registry{client: netguard.NewClient(), opts: o}
	r.extractors = []VideoExtractor{&YtDlpExtractor{r}, &HLSExtractor{r}, &DASHExtractor{r}, &DirectMediaExtractor{r}}
	return r
}

const headBytes = 2 << 20

// headOf lets the chosen extractor reuse the bytes that were read to classify the source.
type headKey struct{}
type headOf struct {
	url string
	doc *document
}

func (r *Registry) Extract(ctx context.Context, s domain.VideoSource) (*VideoMetadata, error) {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if err := netguard.CheckURL(s.URL); err != nil {
		return nil, err
	}
	if IsProviderURL(s.URL) {
		s.Kind = domain.KindProvider
	} else {
		doc, err := r.get(ctx, s.URL, 0, headBytes)
		if err != nil {
			return nil, err
		}
		ctx = context.WithValue(ctx, headKey{}, headOf{s.URL, doc})
		if s.Kind = classify(doc.body); s.Kind == domain.KindUnknown {
			return nil, domain.Err("UNSUPPORTED_MEDIA", "The address does not contain a supported video or playlist")
		}
	}
	for _, e := range r.extractors {
		if e.CanHandle(s) {
			m, err := e.Extract(ctx, s)
			if err != nil {
				return nil, err
			}
			if m.Title == "" {
				m.Title = s.Title
			}
			m.Kind = s.Kind
			sortFormats(m.Formats)
			m.listContainers()
			return m, nil
		}
	}
	return nil, domain.Err("UNSUPPORTED_MEDIA", "No extractor supports this source")
}

func classify(b []byte) domain.SourceKind {
	t := bytes.TrimLeft(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), " \r\n\t")
	switch {
	case bytes.HasPrefix(t, []byte("#EXTM3U")):
		return domain.KindHLS
	case bytes.HasPrefix(t, []byte("<")) && bytes.Contains(t[:min(len(t), 4096)], []byte("<MPD")):
		return domain.KindDASH
	case media.Demuxer(b) != "":
		return domain.KindDirect
	}
	return domain.KindUnknown
}

func (m *VideoMetadata) Track(ctx context.Context, id string) (*Track, error) {
	if m.format(id) == nil {
		return nil, reselect()
	}
	t, err := m.resolve(ctx, id)
	if err == nil {
		t.FormatID = id
		for _, p := range t.Parts {
			if err := netguard.CheckURL(p.URL); err != nil {
				return nil, err
			}
		}
	}
	return t, err
}

func (m *VideoMetadata) format(id string) *domain.VideoFormat {
	if i := slices.IndexFunc(m.Formats, func(f domain.VideoFormat) bool { return f.ID == id && f.Available }); i >= 0 {
		return &m.Formats[i]
	}
	return nil
}

func reselect() error {
	return domain.Err("RESELECT_REQUIRED", "The chosen format is no longer offered by the source. Choose a format again")
}

// Plan fixes exactly what will be downloaded. It never substitutes another variant.
func (m *VideoMetadata) Plan(formatID, audioID, container string) (*domain.DownloadPlan, error) {
	f := m.format(formatID)
	if f == nil {
		return nil, reselect()
	}
	p := &domain.DownloadPlan{Width: val(f.Width), Height: val(f.Height), FPS: val(f.FPS), VideoCodec: val(f.VideoCodec), AudioCodec: val(f.AudioCodec),
		ExpectedVideo: f.HasVideo, ExpectedAudio: f.HasAudio, AudioLanguage: val(f.AudioLanguage), ExpectedDuration: val(m.Duration),
		MetadataUnknown: f.HasVideo && f.Height == nil}
	if f.HasVideo {
		p.VideoFormatID = f.ID
	} else {
		p.AudioFormatID = f.ID
	}
	if f.RequiresMerge && audioID == "" && len(f.AudioFormatIDs) > 0 {
		audioID = f.AudioFormatIDs[0]
	}
	if audioID != "" && audioID != f.ID {
		a := m.format(audioID)
		if a == nil || !slices.Contains(f.AudioFormatIDs, audioID) {
			return nil, reselect()
		}
		p.AudioFormatID, p.RequiresMerge, p.ExpectedAudio = a.ID, true, true
		p.AudioCodec, p.AudioLanguage = val(a.AudioCodec), val(a.AudioLanguage)
	}
	p.VideoDuration, p.AudioDuration = m.durations[p.VideoFormatID], m.durations[p.AudioFormatID]
	if exact := max(p.VideoDuration, p.AudioDuration); exact > 0 {
		p.ExpectedDuration = exact
	} else if m.rounded {
		p.DurationSlack = 1
	}
	native := val(f.Container)
	p.Convert = container == "mp3" && !f.HasVideo && f.HasAudio && native != "mp3"
	p.KeepOriginal = m.Kind == domain.KindDirect && !p.Convert || m.Kind == domain.KindProvider && f.HasVideo && f.HasAudio && !p.RequiresMerge && strings.HasPrefix(f.Protocol, "http") && (container == "" || container == native)
	out, err := chooseContainer(p, native, p.KeepOriginal, container)
	if p.OutputFormat = out; p.Convert {
		p.AudioCodec = "mp3"
	}
	return p, err
}

// listContainers states for each format which file types a plan accepts with every sound it can have.
func (m *VideoMetadata) listContainers() {
	for i := range m.Formats {
		f := &m.Formats[i]
		if usual, err := m.Plan(f.ID, "", ""); err == nil {
			for _, c := range []string{usual.OutputFormat, "mp4", "webm", "mkv", "m4a", "mp3"} {
				fails := func(audio string) bool { _, err := m.Plan(f.ID, audio, c); return err != nil }
				if !slices.Contains(f.Containers, c) && !fails("") && !slices.ContainsFunc(f.AudioFormatIDs, fails) {
					f.Containers = append(f.Containers, c)
				}
			}
		}
	}
}

var fits = map[string][2][]string{
	"mp4":  {{"h264", "hevc", "av1", "vp9"}, {"aac", "mp3", "ac3", "eac3", "opus"}},
	"webm": {{"vp8", "vp9", "av1"}, {"opus", "vorbis"}},
	"m4a":  {{}, {"aac"}},
}

func compatible(c string, p *domain.DownloadPlan) bool {
	switch c {
	case "mkv":
		return true
	case "mp3":
		return p.Convert || !p.ExpectedVideo && p.AudioCodec == "mp3"
	}
	return (!p.ExpectedVideo || slices.Contains(fits[c][0], p.VideoCodec)) && (!p.ExpectedAudio || slices.Contains(fits[c][1], p.AudioCodec))
}

func chooseContainer(p *domain.DownloadPlan, native string, direct bool, want string) (string, error) {
	if direct { // the original file is kept byte for byte
		if want != "" && want != native {
			return "", domain.Err("INCOMPATIBLE_CONTAINER", "This file is only available as "+native)
		}
		return native, nil
	}
	if want != "" {
		if !compatible(want, p) {
			return "", domain.Err("INCOMPATIBLE_CONTAINER", fmt.Sprintf("%s cannot hold %s without conversion", want, strings.TrimSpace(p.VideoCodec+" "+p.AudioCodec)))
		}
		return want, nil
	}
	order := []string{"mp4", "webm", "mkv"}
	if !p.ExpectedVideo {
		order = []string{"m4a", "webm", "mkv"}
	} else if p.AudioCodec == "opus" || p.AudioCodec == "vorbis" {
		order = []string{"webm", "mkv"}
	}
	for _, c := range order {
		if compatible(c, p) {
			return c, nil
		}
	}
	return "mkv", nil
}

// --- shared helpers ---

func ptr[T comparable](v T) *T {
	var zero T
	if v == zero {
		return nil
	}
	return &v
}
func val[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return
}

func sortFormats(fs []domain.VideoFormat) {
	slices.SortStableFunc(fs, func(a, b domain.VideoFormat) int {
		if a.HasVideo != b.HasVideo {
			if a.HasVideo {
				return -1
			}
			return 1
		}
		if !a.HasVideo {
			return 0
		}
		return cmp.Or(cmp.Compare(val(b.Height), val(a.Height)), cmp.Compare(val(b.FPS), val(a.FPS)), cmp.Compare(val(b.VideoBitrate), val(a.VideoBitrate)))
	})
}

func hashID(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:8]) }

func codecs(list string) (video, audio string) {
	for _, c := range strings.Split(strings.ToLower(list), ",") {
		switch c, _, _ := strings.Cut(strings.TrimSpace(c), "."); c {
		case "avc1", "avc3":
			video = "h264"
		case "hvc1", "hev1", "dvh1", "dvhe":
			video = "hevc"
		case "vp09", "vp9":
			video = "vp9"
		case "vp08", "vp8":
			video = "vp8"
		case "av01":
			video = "av1"
		case "mp4a":
			audio = "aac"
		case "opus", "ac-3", "ec-3", "vorbis", "mp3":
			audio = map[string]string{"ac-3": "ac3", "ec-3": "eac3"}[c]
			if audio == "" {
				audio = c
			}
		}
	}
	return
}

type document struct {
	base   *url.URL
	body   []byte
	header http.Header
	total  int64
}

// StatusError maps an HTTP status to a structured error. Statuses that signed URLs return after expiry share one code.
func StatusError(status int) *domain.Error {
	switch {
	case status == 401 || status == 403 || status == 410:
		return &domain.Error{Code: "EXPIRED_OR_FORBIDDEN", Message: fmt.Sprintf("The server refused access (HTTP %d). The link may have expired", status)}
	default:
		return &domain.Error{Code: "HTTP_" + strconv.Itoa(status), Message: fmt.Sprintf("The server answered HTTP %d", status),
			Retryable: status == 408 || status == 425 || status == 429 || status >= 500}
	}
}

func NetError(err error) error {
	var d *domain.Error
	if errors.As(err, &d) {
		return d
	}
	if errors.Is(err, context.Canceled) {
		return err
	}
	return &domain.Error{Code: "NETWORK_ERROR", Message: "The connection failed", Retryable: true, Cause: err}
}

// get reads at most limit bytes starting at offset.
func (r *Registry) get(ctx context.Context, raw string, offset, limit int64) (*document, error) {
	if err := netguard.CheckURL(raw); err != nil {
		return nil, err
	}
	if h, ok := ctx.Value(headKey{}).(headOf); ok && h.url == raw && offset == 0 && (limit == headBytes || int64(len(h.doc.body)) < headBytes) {
		return h.doc, nil
	}
	req, err := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if err != nil {
		return nil, domain.Err("BLOCKED_DESTINATION", "Invalid URL")
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", offset, offset+limit-1))
	res, err := r.client.Do(req)
	if err != nil {
		return nil, NetError(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 206 {
		return nil, StatusError(res.StatusCode)
	}
	d := &document{base: res.Request.URL, header: res.Header, total: res.ContentLength}
	if res.StatusCode == 206 {
		d.total = -1
		if _, t, ok := strings.Cut(res.Header.Get("Content-Range"), "/"); ok {
			if n, err := strconv.ParseInt(t, 10, 64); err == nil {
				d.total = n
			}
		}
	} else if offset > 0 {
		if _, err := io.CopyN(io.Discard, res.Body, offset); err != nil {
			return nil, NetError(err)
		}
	}
	if d.body, err = io.ReadAll(io.LimitReader(res.Body, limit)); err != nil {
		return nil, NetError(err)
	}
	return d, nil
}

const maxManifest = 16 << 20

func (r *Registry) manifest(ctx context.Context, raw string) (*document, error) {
	d, err := r.get(ctx, raw, 0, maxManifest)
	if err == nil && len(d.body) == maxManifest {
		return nil, malformed("The playlist is too large")
	}
	return d, err
}
func malformed(msg string) error { return domain.Err("MALFORMED_MANIFEST", msg) }
func protected() error {
	return domain.Err("PROTECTED_CONTENT", "This video is protected by DRM and cannot be downloaded")
}
func live() error {
	return domain.Err("UNSUPPORTED_LIVE", "Live streams are not supported yet")
}

func resolveURL(base *url.URL, ref string) (string, *url.URL, error) {
	u, err := base.Parse(strings.TrimSpace(ref))
	if err != nil {
		return "", nil, malformed("Invalid address in the playlist")
	}
	return u.String(), u, netguard.CheckURL(u.String())
}

// probeParts reads the beginning of a track to learn facts the manifest omits.
func (r *Registry) probeParts(ctx context.Context, parts []Part) (*media.Info, error) {
	var buf []byte
	for _, p := range parts[:min(2, len(parts))] {
		limit := int64(headBytes * 2)
		if p.Limit > 0 {
			limit = min(limit, p.Limit)
		}
		d, err := r.get(ctx, p.URL, p.Offset, limit)
		if err != nil {
			return nil, err
		}
		buf = append(buf, d.body...)
	}
	dm := media.Demuxer(buf)
	if dm == "" {
		return nil, domain.Err("UNSUPPORTED_MEDIA", "The segments use an unknown container")
	}
	return media.Probe(ctx, r.opts.FFprobe, dm, "", bytes.NewReader(buf))
}

// --- direct files ---

type DirectMediaExtractor struct{ r *Registry }

func (*DirectMediaExtractor) Name() string                        { return "direct" }
func (*DirectMediaExtractor) CanHandle(s domain.VideoSource) bool { return s.Kind == domain.KindDirect }
func (e *DirectMediaExtractor) Extract(ctx context.Context, s domain.VideoSource) (*VideoMetadata, error) {
	d, err := e.r.get(ctx, s.URL, 0, headBytes)
	if err != nil {
		return nil, err
	}
	dm := media.Demuxer(d.body)
	container := map[string]string{"mov": "mp4", "matroska": "webm", "mpegts": "ts", "aac": "aac"}[dm]
	if dm == "matroska" && !bytes.Contains(d.body[:min(64, len(d.body))], []byte("webm")) {
		container = "mkv"
	}
	id := hashID(s.URL)
	f := domain.VideoFormat{SourceID: id, Container: &container, Protocol: "https", Available: true, HasVideo: true}
	if d.total > 0 {
		f.FileSize = &d.total
	}
	m := &VideoMetadata{SourceID: id, RelatedURLs: []string{}}
	if info, err := media.Probe(ctx, e.r.opts.FFprobe, dm, "", bytes.NewReader(d.body)); err == nil {
		m.Duration = ptr(info.Duration)
		v, a := info.First("video"), info.First("audio")
		if f.HasVideo = v != nil; v != nil {
			f.Width, f.Height, f.FPS, f.VideoCodec = ptr(v.Width), ptr(v.Height), ptr(v.FPS), ptr(v.Codec)
		}
		if f.HasAudio = a != nil; a != nil {
			f.AudioCodec, f.AudioLanguage = ptr(a.Codec), ptr(strings.TrimPrefix(a.Language, "und"))
		}
	} else if errors.Is(err, context.Canceled) || dependency(err) {
		return nil, err
	} // otherwise the index is at the end of the file: facts stay unknown until the download is verified
	f.ID = fmt.Sprintf("direct-%dx%d-%s", val(f.Width), val(f.Height), container)
	m.Formats = []domain.VideoFormat{f}
	m.resolve = func(context.Context, string) (*Track, error) {
		return &Track{Parts: []Part{{URL: s.URL}}, Duration: val(m.Duration)}, nil
	}
	return m, nil
}
func dependency(err error) bool {
	var d *domain.Error
	return errors.As(err, &d) && d.Code == "DEPENDENCY_MISSING"
}

// Size returns the exact size of a format, or 0 if the source did not state it.
func (m *VideoMetadata) Size(id string) int64 {
	if f := m.format(id); f != nil {
		return val(f.FileSize)
	}
	return 0
}
