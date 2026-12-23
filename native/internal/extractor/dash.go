package extractor

import (
	"context"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/Eyevinn/dash-mpd/mpd"

	"streamcatch/internal/domain"
	"streamcatch/internal/media"
)

type DASHExtractor struct{ r *Registry }

const maxParts = 100_000

func (*DASHExtractor) Name() string                        { return "dash" }
func (*DASHExtractor) CanHandle(s domain.VideoSource) bool { return s.Kind == domain.KindDASH }

func first[T comparable](vs ...T) (v T) {
	for _, x := range vs {
		if x != v {
			return x
		}
	}
	return
}

func (e *DASHExtractor) Extract(ctx context.Context, s domain.VideoSource) (*VideoMetadata, error) {
	d, err := e.r.manifest(ctx, s.URL)
	if err != nil {
		return nil, err
	}
	doc, err := mpd.MPDFromBytes(d.body)
	if err != nil {
		return nil, malformed("The DASH manifest cannot be read")
	}
	if doc.GetType() == "dynamic" {
		return nil, live()
	}
	if len(doc.Periods) == 0 {
		return nil, malformed("The DASH manifest has no periods")
	}
	if len(doc.Periods) > 1 || doc.Periods[0].XlinkHref != "" {
		return nil, domain.Err("UNSUPPORTED_MANIFEST", "Multi-period DASH is not supported yet")
	}
	p := doc.Periods[0]
	dur := 0.0
	if p.Duration != nil {
		dur = p.Duration.Seconds()
	} else if doc.MediaPresentationDuration != nil {
		dur = doc.MediaPresentationDuration.Seconds()
	}
	m := &VideoMetadata{SourceID: hashID(s.URL), Duration: ptr(dur), RelatedURLs: []string{}}
	tracks := map[string]*Track{}
	var audio, video []domain.VideoFormat
	drm := len(doc.ContentProtection)+len(p.ContentProtections) > 0
	sawDRM := false
	for _, as := range p.AdaptationSets {
		for _, rep := range as.Representations {
			mime := first(rep.MimeType, as.MimeType, string(as.ContentType)+"/")
			isVideo, isAudio := strings.HasPrefix(mime, "video"), strings.HasPrefix(mime, "audio")
			if !isVideo && !isAudio {
				continue
			}
			if drm || len(as.ContentProtections)+len(rep.ContentProtections) > 0 {
				sawDRM = true
				continue
			}
			base := d.base
			for _, list := range [][]*mpd.BaseURLType{doc.BaseURL, p.BaseURLs, as.BaseURLs, rep.BaseURLs} {
				if len(list) > 0 {
					if _, base, err = resolveURL(base, string(list[0].Value)); err != nil {
						return nil, err
					}
				}
			}
			t, err := dashTrack(base, p, as, rep, dur)
			if err != nil {
				return nil, err
			}
			vc, ac := codecs(first(rep.Codecs, as.Codecs))
			f := domain.VideoFormat{SourceID: m.SourceID, Protocol: "dash", Available: true, HasVideo: isVideo, HasAudio: isAudio || ac != "", AudioCodec: ptr(ac)}
			f.EstimatedFileSize = ptr(int64(float64(rep.Bandwidth) / 8 * dur))
			suffix := "-r" + slug(rep.Id)
			if isVideo {
				f.Width, f.Height = ptr(int(first(rep.Width, as.Width))), ptr(int(first(rep.Height, as.Height)))
				f.FPS, f.VideoCodec, f.VideoBitrate = ptr(media.Rate(string(first(rep.FrameRate, as.FrameRate)))), ptr(vc), ptr(int64(rep.Bandwidth))
			} else {
				f.AudioLanguage, f.AudioBitrate, f.Container = ptr(strings.TrimPrefix(as.Lang, "und")), ptr(int64(rep.Bandwidth)), ptr("m4a")
			}
			f.ID = videoID("dash", &f, suffix)
			tracks[f.ID] = t
			if isVideo {
				video = append(video, f)
			} else {
				audio = append(audio, f)
			}
		}
	}
	if len(video)+len(audio) == 0 {
		if sawDRM {
			return nil, protected()
		}
		return nil, malformed("The DASH manifest lists no audio or video")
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
	m.resolve = func(_ context.Context, id string) (*Track, error) { return tracks[id], nil }
	return m, nil
}

func dashTrack(base *url.URL, p *mpd.Period, as *mpd.AdaptationSetType, rep *mpd.RepresentationType, dur float64) (*Track, error) {
	if rep.SegmentList != nil || as.SegmentList != nil || p.SegmentList != nil {
		return nil, domain.Err("UNSUPPORTED_MANIFEST", "DASH SegmentList is not supported yet")
	}
	t := &Track{Duration: dur, CheckParts: true}
	// SegmentTemplate attributes inherit field by field from the enclosing elements.
	var media, init string
	var timescale, start, segDur, end *uint32
	var pto *uint64
	var tl *mpd.SegmentTimelineType
	found := false
	for _, s := range []*mpd.SegmentTemplateType{rep.SegmentTemplate, as.SegmentTemplate, p.SegmentTemplate} {
		if s == nil {
			continue
		}
		found = true
		media, init = first(media, s.Media), first(init, s.Initialization)
		timescale, start, segDur, end = first(timescale, s.Timescale), first(start, s.StartNumber), first(segDur, s.Duration), first(end, s.EndNumber)
		pto, tl = first(pto, s.PresentationTimeOffset), first(tl, s.SegmentTimeline)
	}
	if !found { // one self-contained file, optionally indexed by SegmentBase
		if len(rep.BaseURLs) == 0 {
			return nil, malformed("A representation has no media address")
		}
		t.Parts = []Part{{URL: base.String()}}
		return t, nil
	}
	if media == "" {
		return nil, malformed("A segment template has no media pattern")
	}
	scale, number := 1.0, uint64(1)
	if timescale != nil && *timescale > 0 {
		scale = float64(*timescale)
	}
	if start != nil {
		number = uint64(*start)
	}
	add := func(pattern string, num, tm uint64) error {
		if len(t.Parts) >= maxParts {
			return malformed("The DASH manifest lists too many segments")
		}
		s, _, err := resolveURL(base, expand(pattern, rep.Id, uint64(rep.Bandwidth), num, tm))
		t.Parts = append(t.Parts, Part{URL: s})
		return err
	}
	if init != "" {
		if err := add(init, 0, 0); err != nil {
			return nil, err
		}
	}
	switch {
	case tl != nil:
		at, limit := uint64(0), uint64(math.Round(dur*scale))
		if pto != nil {
			limit += *pto
		}
		for i, s := range tl.S {
			if s.T != nil {
				if i > 0 && *s.T > at+uint64(scale/4) {
					return nil, domain.Err("INCOMPLETE_SOURCE", "The DASH timeline has a gap")
				}
				at = *s.T
			}
			if s.D == 0 {
				return nil, malformed("The DASH timeline contains an empty segment")
			}
			n := s.R + 1
			if s.R < 0 { // repeat until the next entry or the end of the period
				stop := limit
				if i+1 < len(tl.S) && tl.S[i+1].T != nil {
					stop = *tl.S[i+1].T
				}
				n = 0
				if stop > at {
					n = int((stop - at + s.D - 1) / s.D)
				}
			}
			for ; n > 0; n-- {
				if err := add(media, number, at); err != nil {
					return nil, err
				}
				number, at = number+1, at+s.D
			}
		}
	case segDur != nil && *segDur > 0 && dur > 0:
		n := uint64(math.Ceil(dur*scale/float64(*segDur) - 1e-6))
		if end != nil && uint64(*end) >= number {
			n = uint64(*end) - number + 1
		}
		for i := uint64(0); i < n; i++ {
			if err := add(media, number+i, i*uint64(*segDur)); err != nil {
				return nil, err
			}
		}
	default:
		return nil, malformed("The DASH manifest does not state segment timing")
	}
	return t, nil
}

var templateVar = regexp.MustCompile(`\$(RepresentationID|Number|Bandwidth|Time)?(%0(\d{1,2})d)?\$`)

func expand(pattern, id string, bandwidth, number, tm uint64) string {
	return templateVar.ReplaceAllStringFunc(pattern, func(s string) string {
		g := templateVar.FindStringSubmatch(s)
		var v uint64
		switch g[1] {
		case "":
			return "$"
		case "RepresentationID":
			return id
		case "Number":
			v = number
		case "Bandwidth":
			v = bandwidth
		case "Time":
			v = tm
		}
		w, _ := strconv.Atoi(g[3])
		return fmt.Sprintf("%0*d", w, v)
	})
}
