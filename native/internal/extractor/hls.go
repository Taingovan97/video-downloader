package extractor

import (
	"bytes"
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/Eyevinn/hls-m3u8/m3u8"

	"streamcatch/internal/domain"
	"streamcatch/internal/media"
)

type HLSExtractor struct{ r *Registry }

func (*HLSExtractor) Name() string                        { return "hls" }
func (*HLSExtractor) CanHandle(s domain.VideoSource) bool { return s.Kind == domain.KindHLS }

func checkKeys(keys []m3u8.Key) error {
	for _, k := range keys {
		switch {
		case k.Method == "" || k.Method == "NONE":
		case k.Method == "AES-128" && (k.Keyformat == "" || k.Keyformat == "identity"):
			return domain.Err("UNSUPPORTED_ENCRYPTION", "Encrypted HLS streams are not supported")
		default:
			return protected()
		}
	}
	return nil
}

var mapRange = regexp.MustCompile(`(?m)^(#EXT-X-MAP:.*BYTERANGE=)"(\d+)(@\d+)?"`)

// plainRanges removes the quotes around the byte range of EXT-X-MAP. The standard demands them, but the parser
// cannot read them and drops the whole tag without an error.
func plainRanges(body []byte) []byte {
	return mapRange.ReplaceAllFunc(body, func(b []byte) []byte {
		g := mapRange.FindSubmatch(b)
		if len(g[3]) == 0 {
			g[3] = []byte("@0")
		}
		return slices.Concat(g[1], g[2], g[3])
	})
}

func (e *HLSExtractor) playlist(ctx context.Context, url string) (m3u8.Playlist, *document, error) {
	d, err := e.r.manifest(ctx, url)
	if err != nil {
		return nil, nil, err
	}
	p, _, err := m3u8.DecodeFrom(bytes.NewReader(plainRanges(d.body)), false)
	if err != nil {
		return nil, nil, malformed("The HLS playlist cannot be read")
	}
	return p, d, nil
}

func (e *HLSExtractor) track(ctx context.Context, url string) (*Track, error) {
	p, d, err := e.playlist(ctx, url)
	if err != nil {
		return nil, err
	}
	mp, ok := p.(*m3u8.MediaPlaylist)
	if !ok {
		return nil, malformed("Expected a media playlist")
	}
	return mediaTrack(mp, d)
}

var exactDurations = regexp.MustCompile(`(?m)^#EXTINF:\s*\d*\.\d`)

func mediaTrack(p *m3u8.MediaPlaylist, d *document) (*Track, error) {
	if err := checkKeys(p.Keys); err != nil {
		return nil, err
	}
	t := &Track{CheckParts: true}
	// Without decimals the durations are rounded to whole seconds.
	slack := 0.5
	if exactDurations.Match(d.body) {
		slack = 0
	}
	var current *m3u8.Map
	offsets := map[string]int64{}
	add := func(uri string, offset, limit int64) error {
		s, _, err := resolveURL(d.base, uri)
		t.Parts = append(t.Parts, Part{URL: s, Offset: offset, Limit: limit})
		return err
	}
	group := 0
	for i, s := range p.Segments {
		if s == nil {
			continue
		}
		if err := checkKeys(s.Keys); err != nil {
			return nil, err
		}
		if s.Gap {
			return nil, domain.Err("INCOMPLETE_SOURCE", "The playlist declares missing segments")
		}
		m := s.Map
		if m == nil && i == 0 {
			m = p.Map
		}
		if m == nil { // initialization data stays valid until it is replaced
			m = current
		}
		if s.Discontinuity && len(t.Sections) > 0 {
			group++
		}
		changed := m != nil && (current == nil || !m.Equal(current))
		if len(t.Sections) == 0 || changed || t.Sections[len(t.Sections)-1].Group != group {
			t.Sections = append(t.Sections, Section{First: len(t.Parts), Timing: media.Timing{Group: group}})
			if current = m; m != nil {
				if err := add(m.URI, m.Offset, m.Limit); err != nil {
					return nil, err
				}
			}
		}
		off := s.Offset
		if s.Limit > 0 {
			if off == 0 { // an omitted offset continues after the previous range of the same resource
				off = offsets[s.URI]
			}
			offsets[s.URI] = off + s.Limit
		}
		if err := add(s.URI, off, s.Limit); err != nil {
			return nil, err
		}
		x := &t.Sections[len(t.Sections)-1]
		x.Declared, x.Slack, x.Segment = x.Declared+s.Duration, x.Slack+slack, max(x.Segment, s.Duration)
		t.Duration += s.Duration
	}
	if current == nil && bytes.Contains(d.body, []byte("\n#EXT-X-MAP:")) {
		return nil, malformed("The playlist describes its initialization data in an unknown way")
	}
	if !p.Closed {
		return nil, live()
	}
	if t.Duration <= 0 {
		return nil, malformed("The playlist has no segments")
	}
	return t, nil
}

func (e *HLSExtractor) Extract(ctx context.Context, s domain.VideoSource) (*VideoMetadata, error) {
	p, d, err := e.playlist(ctx, s.URL)
	if err != nil {
		return nil, err
	}
	m := &VideoMetadata{SourceID: hashID(s.URL), RelatedURLs: []string{}}
	uris := map[string]string{}
	m.resolve = func(ctx context.Context, id string) (*Track, error) { return e.track(ctx, uris[id]) }

	master, ok := p.(*m3u8.MasterPlaylist)
	if !ok {
		t, err := mediaTrack(p.(*m3u8.MediaPlaylist), d)
		if err != nil {
			return nil, err
		}
		f := domain.VideoFormat{SourceID: m.SourceID, Protocol: "hls", Available: true}
		if err := e.probe(ctx, t, &f); err != nil {
			return nil, err
		}
		f.ID = videoID("hls", &f, "")
		uris[f.ID], m.Duration, m.Formats = s.URL, ptr(t.Duration), []domain.VideoFormat{f}
		return m, nil
	}

	for _, k := range master.SessionKeys {
		if err := checkKeys([]m3u8.Key{*k}); err != nil {
			return nil, err
		}
	}
	type group struct {
		ids   []string
		muxed bool
		def   string
	}
	groups := map[string]*group{}
	var audio, video []domain.VideoFormat
	related := func(uri string) (string, error) {
		u, _, err := resolveURL(d.base, uri)
		if !slices.Contains(m.RelatedURLs, u) {
			m.RelatedURLs = append(m.RelatedURLs, u)
		}
		return u, err
	}
	for _, v := range master.Variants {
		if v == nil || v.Iframe {
			continue
		}
		_, ac := codecs(v.Codecs)
		for _, a := range v.Alternatives {
			if a.Type != "AUDIO" {
				continue
			}
			g := groups[a.GroupId]
			if g == nil {
				g = &group{}
				groups[a.GroupId] = g
			}
			if a.URI == "" {
				g.muxed = true
				continue
			}
			u, err := related(a.URI)
			if err != nil {
				return nil, err
			}
			id := "hls-a-" + slug(a.GroupId+"-"+a.Language+"-"+a.Name)
			if slices.Contains(g.ids, id) {
				continue
			}
			g.ids = append(g.ids, id)
			if a.Default && g.def == "" {
				g.def = id
			}
			uris[id] = u
			audio = append(audio, domain.VideoFormat{ID: id, SourceID: m.SourceID, AudioLanguage: ptr(a.Language), AudioCodec: ptr(ac), Container: ptr("m4a"), HasAudio: true, Protocol: "hls", Available: true})
		}
	}
	for _, v := range master.Variants {
		if v == nil || v.Iframe {
			continue
		}
		u, err := related(v.URI)
		if err != nil {
			return nil, err
		}
		vc, ac := codecs(v.Codecs)
		bw := int64(v.AverageBandwidth)
		if bw == 0 {
			bw = int64(v.Bandwidth)
		}
		f := domain.VideoFormat{SourceID: m.SourceID, VideoCodec: ptr(vc), FPS: ptr(v.FrameRate), VideoBitrate: ptr(bw), DynamicRange: ptr(v.VideoRange),
			HasVideo: v.Resolution != "" || vc != "" || v.Codecs == "", Protocol: "hls", Available: true}
		var w, h int
		if n, _ := fmt.Sscanf(v.Resolution, "%dx%d", &w, &h); n == 2 {
			f.Width, f.Height = &w, &h
		}
		if g := groups[v.Audio]; g != nil && len(g.ids) > 0 && !g.muxed && f.HasVideo {
			f.RequiresMerge = true
			f.AudioFormatIDs = slices.Clone(g.ids)
			if i := slices.Index(f.AudioFormatIDs, g.def); i > 0 {
				f.AudioFormatIDs = slices.Insert(slices.Delete(f.AudioFormatIDs, i, i+1), 0, g.def)
			}
		} else {
			f.HasAudio, f.AudioCodec = ac != "", ptr(ac)
		}
		f.ID = u // temporary; replaced once facts are complete
		video = append(video, f)
	}
	if len(video) == 0 {
		return nil, malformed("The master playlist lists no variants")
	}
	first, err := e.track(ctx, video[0].ID)
	if err != nil {
		return nil, err
	}
	m.Duration = ptr(first.Duration)
	if err := e.fillGaps(ctx, video); err != nil {
		return nil, err
	}
	for _, f := range video {
		u := f.ID
		f.ID = videoID("hls", &f, "")
		if f.EstimatedFileSize == nil && f.VideoBitrate != nil {
			f.EstimatedFileSize = ptr(int64(float64(*f.VideoBitrate) / 8 * first.Duration))
		}
		if _, dup := uris[f.ID]; !dup { // redundant streams repeat identical attributes
			uris[f.ID] = u
			m.Formats = append(m.Formats, f)
		}
	}
	m.Formats = append(m.Formats, audio...)
	return m, nil
}

// fillGaps probes a segment when the manifest omits facts needed to label a variant or tell two variants apart.
func (e *HLSExtractor) fillGaps(ctx context.Context, fs []domain.VideoFormat) error {
	heights := map[int]int{}
	for _, f := range fs {
		heights[val(f.Height)]++
	}
	var wg sync.WaitGroup
	sem, errs := make(chan struct{}, 4), make([]error, len(fs))
	for i := range fs {
		f := &fs[i]
		if !f.HasVideo || f.Height != nil && f.VideoCodec != nil && (f.FPS != nil || heights[*f.Height] < 2) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			t, err := e.track(ctx, f.ID)
			if err == nil {
				err = e.probe(ctx, t, f)
			}
			errs[i] = err
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func (e *HLSExtractor) probe(ctx context.Context, t *Track, f *domain.VideoFormat) error {
	info, err := e.r.probeParts(ctx, t.Parts)
	if err != nil {
		return err
	}
	if v := info.First("video"); v != nil {
		f.HasVideo, f.Width, f.Height, f.FPS, f.VideoCodec = true, ptr(v.Width), ptr(v.Height), ptr(v.FPS), ptr(v.Codec)
	} else {
		f.HasVideo = false
	}
	if a := info.First("audio"); a != nil {
		f.HasAudio, f.AudioCodec = true, ptr(a.Codec)
	}
	return nil
}

func videoID(kind string, f *domain.VideoFormat, extra string) string {
	if !f.HasVideo {
		return fmt.Sprintf("%s-a-%s-%s-%d%s", kind, val(f.AudioLanguage), val(f.AudioCodec), val(f.VideoBitrate)+val(f.AudioBitrate), extra)
	}
	return fmt.Sprintf("%s-v-%dx%d-%.0f-%s-%d%s", kind, val(f.Width), val(f.Height), val(f.FPS), val(f.VideoCodec), val(f.VideoBitrate), extra)
}

func slug(s string) string {
	return strings.Trim(strings.Map(func(r rune) rune {
		if r < 128 && (r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_') {
			return r
		}
		return '-'
	}, s), "-")
}
