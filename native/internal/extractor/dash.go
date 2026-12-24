package extractor

import (
	"context"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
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
	times, err := periodTimes(doc)
	if err != nil {
		return nil, err
	}
	m := &VideoMetadata{SourceID: hashID(s.URL), RelatedURLs: []string{}}
	var formats []*dashFormat
	sawDRM, sound, picture := len(doc.ContentProtection) > 0, false, false
	total := 0.0
	for i, p := range doc.Periods {
		if len(doc.Periods) > 1 && times[i] == 0 {
			continue
		}
		found, drm, err := e.period(doc, p, d.base, times[i])
		if err != nil {
			return nil, err
		}
		sawDRM = sawDRM || drm
		sound = sound || slices.ContainsFunc(found, func(f *dashFormat) bool { return !f.HasVideo })
		picture = picture || slices.ContainsFunc(found, func(f *dashFormat) bool { return f.HasVideo })
		if total == 0 {
			formats = found
		} else {
			formats = follow(formats, found)
		}
		total += times[i]
	}
	if len(formats) == 0 || picture && !slices.ContainsFunc(formats, func(f *dashFormat) bool { return f.HasVideo }) {
		if sawDRM {
			return nil, protected()
		}
		if len(doc.Periods) > 1 {
			return nil, domain.Err("UNSUPPORTED_MANIFEST", "The parts of this video have no quality in common")
		}
		return nil, malformed("The DASH manifest lists no audio or video")
	}
	m.Duration = ptr(total)
	tracks := map[string]*Track{}
	var audio, video []domain.VideoFormat
	for _, x := range formats {
		f := x.VideoFormat
		f.SourceID, f.EstimatedFileSize = m.SourceID, ptr(int64(float64(x.bandwidth)/8*total))
		f.ID = videoID("dash", &f, "-r"+slug(x.rep))
		x.track.Duration = total
		tracks[f.ID] = x.track
		if f.HasVideo {
			video = append(video, f)
		} else {
			audio = append(audio, f)
		}
	}
	for i := range video {
		if video[i].HasAudio {
			continue
		}
		if len(audio) == 0 && sound {
			return nil, domain.Err("UNSUPPORTED_MANIFEST", "Only parts of this video have this sound")
		}
		for _, a := range audio {
			video[i].RequiresMerge = true
			video[i].AudioFormatIDs = append(video[i].AudioFormatIDs, a.ID)
		}
	}
	m.Formats = append(video, audio...)
	m.resolve = func(_ context.Context, id string) (*Track, error) { return tracks[id], nil }
	return m, nil
}

// periodTimes returns the length of every period. 0 = unknown, which only a manifest with a single period may leave open.
func periodTimes(doc *mpd.MPD) ([]float64, error) {
	n := len(doc.Periods)
	out, at := make([]float64, n), 0.0
	for i, p := range doc.Periods {
		if p.XlinkHref != "" {
			return nil, domain.Err("UNSUPPORTED_MANIFEST", "Parts of this video are described elsewhere, which is not supported")
		}
		if p.Start != nil {
			at = p.Start.Seconds()
		}
		switch {
		case i+1 < n && doc.Periods[i+1].Start != nil:
			out[i] = doc.Periods[i+1].Start.Seconds() - at
		case p.Duration != nil:
			out[i] = p.Duration.Seconds()
		case i+1 == n && doc.MediaPresentationDuration != nil:
			out[i] = doc.MediaPresentationDuration.Seconds() - at
		case n > 1:
			return nil, malformed("The DASH manifest does not state how long its periods are")
		}
		if out[i] < 0 {
			return nil, malformed("The periods of the DASH manifest are not in order")
		}
		at += out[i]
	}
	return out, nil
}

// dashFormat is a representation, or several that follow each other in consecutive periods.
type dashFormat struct {
	domain.VideoFormat
	rep       string
	bandwidth uint32
	kind      string // what must stay the same from period to period
	track     *Track
}

// follow appends the matching representation of the next period to each format. Formats without an unmistakable
// successor are dropped: offering them would mean switching the picture or sound without telling.
func follow(formats, next []*dashFormat) (out []*dashFormat) {
	used := map[*dashFormat]bool{}
	for _, f := range formats {
		var best *dashFormat
		tie := false
		for _, x := range next {
			if x.kind != f.kind || used[x] {
				continue
			}
			if x.rep == f.rep {
				best, tie = x, false
				break
			}
			d := func(y *dashFormat) float64 { return math.Abs(float64(y.bandwidth) - float64(f.bandwidth)) }
			if best == nil || d(x) < d(best) {
				best, tie = x, false
			} else if d(x) == d(best) {
				tie = true
			}
		}
		if best == nil || tie {
			continue
		}
		used[best] = true
		t := f.track
		for _, s := range best.track.Sections {
			s.First, s.Group = s.First+len(t.Parts), len(t.Sections)
			t.Sections = append(t.Sections, s)
		}
		t.Parts = append(t.Parts, best.track.Parts...)
		out = append(out, f)
	}
	return
}

func (e *DASHExtractor) period(doc *mpd.MPD, p *mpd.Period, root *url.URL, dur float64) (out []*dashFormat, sawDRM bool, err error) {
	for _, as := range p.AdaptationSets {
		for _, rep := range as.Representations {
			mime := first(rep.MimeType, as.MimeType, string(as.ContentType)+"/")
			isVideo, isAudio := strings.HasPrefix(mime, "video"), strings.HasPrefix(mime, "audio")
			if !isVideo && !isAudio {
				continue
			}
			if len(doc.ContentProtection)+len(p.ContentProtections)+len(as.ContentProtections)+len(rep.ContentProtections) > 0 {
				sawDRM = true
				continue
			}
			base := root
			for _, list := range [][]*mpd.BaseURLType{doc.BaseURL, p.BaseURLs, as.BaseURLs, rep.BaseURLs} {
				if len(list) > 0 {
					if _, base, err = resolveURL(base, string(list[0].Value)); err != nil {
						return nil, false, err
					}
				}
			}
			t, err := dashTrack(base, p, as, rep, dur)
			if err != nil {
				return nil, false, err
			}
			vc, ac := codecs(first(rep.Codecs, as.Codecs))
			f := domain.VideoFormat{Protocol: "dash", Available: true, HasVideo: isVideo, HasAudio: isAudio || ac != "", AudioCodec: ptr(ac)}
			var roles []string
			for _, r := range as.Roles {
				roles = append(roles, r.Value)
			}
			slices.Sort(roles)
			if isVideo {
				f.Width, f.Height = ptr(int(first(rep.Width, as.Width))), ptr(int(first(rep.Height, as.Height)))
				f.FPS, f.VideoCodec, f.VideoBitrate = ptr(media.Rate(string(first(rep.FrameRate, as.FrameRate)))), ptr(vc), ptr(int64(rep.Bandwidth))
			} else {
				f.AudioLanguage, f.AudioBitrate, f.Container = ptr(strings.TrimPrefix(as.Lang, "und")), ptr(int64(rep.Bandwidth)), ptr("m4a")
			}
			kind := fmt.Sprintf("%v %dx%d %.0f %s %s %s %v", isVideo, val(f.Width), val(f.Height), val(f.FPS), vc, ac, val(f.AudioLanguage), roles)
			out = append(out, &dashFormat{VideoFormat: f, rep: rep.Id, bandwidth: rep.Bandwidth, kind: kind, track: t})
		}
	}
	return out, sawDRM, nil
}

func dashTrack(base *url.URL, p *mpd.Period, as *mpd.AdaptationSetType, rep *mpd.RepresentationType, dur float64) (*Track, error) {
	t := &Track{Duration: dur, CheckParts: true}
	// Attributes inherit field by field from the enclosing elements.
	var media, init string
	var timescale, start, segDur, end *uint32
	var pto *uint64
	var tl *mpd.SegmentTimelineType
	var list []*mpd.SegmentURLType
	var listInit *mpd.URLType
	found := false
	timing := func(s *mpd.MultipleSegmentBaseType) {
		found = true
		timescale, start, segDur, end = first(timescale, s.Timescale), first(start, s.StartNumber), first(segDur, s.Duration), first(end, s.EndNumber)
		pto, tl = first(pto, s.PresentationTimeOffset), first(tl, s.SegmentTimeline)
	}
	for _, s := range []*mpd.SegmentTemplateType{rep.SegmentTemplate, as.SegmentTemplate, p.SegmentTemplate} {
		if s != nil {
			timing(&s.MultipleSegmentBaseType)
			media, init = first(media, s.Media), first(init, s.Initialization)
		}
	}
	if !found {
		for _, s := range []*mpd.SegmentListType{rep.SegmentList, as.SegmentList, p.SegmentList} {
			if s != nil {
				if s.XlinkHref != "" {
					return nil, domain.Err("UNSUPPORTED_MANIFEST", "Parts of this video are described elsewhere, which is not supported")
				}
				timing(&s.MultipleSegmentBaseType)
				listInit = first(listInit, s.Initialization)
				if list == nil {
					list = s.SegmentURL
				}
			}
		}
	}
	section := func(declared, longest float64) *Track {
		scale := 1.0
		if timescale != nil && *timescale > 0 {
			scale = float64(*timescale)
		}
		origin := 0.0
		if pto != nil {
			origin = float64(*pto) / scale
		}
		t.Sections = []Section{{Timing: timed(origin, dur, declared, longest)}}
		return t
	}
	if !found { // one self-contained file, optionally indexed by SegmentBase
		if len(rep.BaseURLs) == 0 {
			return nil, malformed("A representation has no media address")
		}
		for _, s := range []*mpd.SegmentBaseType{rep.SegmentBase, as.SegmentBase, p.SegmentBase} {
			if s != nil {
				timescale, pto = first(timescale, s.Timescale), first(pto, s.PresentationTimeOffset)
			}
		}
		t.Parts = []Part{{URL: base.String()}}
		return section(dur, 0), nil
	}
	if media == "" && list == nil {
		return nil, malformed("A segment template has no media pattern")
	}
	scale, number := 1.0, uint64(1)
	if timescale != nil && *timescale > 0 {
		scale = float64(*timescale)
	}
	if start != nil {
		number = uint64(*start)
	}
	add := func(ref string, bytes string) error {
		if len(t.Parts) >= maxParts {
			return malformed("The DASH manifest lists too many segments")
		}
		part := Part{}
		if bytes != "" {
			var a, b int64
			if n, _ := fmt.Sscanf(bytes, "%d-%d", &a, &b); n != 2 || a < 0 || b < a {
				return malformed("The DASH manifest contains an invalid byte range")
			}
			part.Offset, part.Limit = a, b-a+1
		}
		var err error
		if part.URL = base.String(); ref != "" {
			part.URL, _, err = resolveURL(base, ref)
		}
		t.Parts = append(t.Parts, part)
		return err
	}
	pattern := func(s string, num, tm uint64) string {
		return expand(s, rep.Id, uint64(rep.Bandwidth), num, tm)
	}
	index := 0
	segment := func(num, tm uint64) error {
		if list == nil {
			return add(pattern(media, num, tm), "")
		}
		if index >= len(list) {
			return domain.Err("INCOMPLETE_SOURCE", "The DASH manifest lists fewer segments than the video needs")
		}
		s := list[index]
		index++
		return add(string(s.Media), string(s.MediaRange))
	}
	if init != "" {
		if err := add(pattern(init, 0, 0), ""); err != nil {
			return nil, err
		}
	} else if listInit != nil {
		if err := add(string(listInit.SourceURL), listInit.Range); err != nil {
			return nil, err
		}
	}
	switch {
	case tl != nil:
		at, limit := uint64(0), uint64(math.Round(dur*scale))
		if pto != nil {
			limit += *pto
		}
		sum, longest := uint64(0), uint64(0)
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
				if err := segment(number, at); err != nil {
					return nil, err
				}
				number, at, sum, longest = number+1, at+s.D, sum+s.D, max(longest, s.D)
			}
		}
		return section(float64(sum)/scale, float64(longest)/scale), nil
	case segDur != nil && *segDur > 0 && dur > 0:
		each := float64(*segDur) / scale
		n := uint64(math.Ceil(dur/each - 1e-6))
		if end != nil && uint64(*end) >= number {
			n = uint64(*end) - number + 1
		}
		for i := uint64(0); i < n; i++ {
			if err := segment(number+i, i*uint64(*segDur)); err != nil {
				return nil, err
			}
		}
		return section(dur, each), nil
	}
	return nil, malformed("The DASH manifest does not state segment timing")
}

func timed(origin, length, declared, longest float64) media.Timing {
	return media.Timing{Origin: &origin, Length: length, Declared: declared, Segment: longest}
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
