package media

import (
	"bytes"
	"context"
	"fmt"
	"math"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
)

// Timing states what a manifest says about one section of a stream. A section is a run of segments that share
// a timeline and decoder settings.
type Timing struct {
	Group    int      // sections with the same number share a timeline: an HLS discontinuity or a DASH period
	Origin   *float64 // media time at which the group starts; nil = derived from the media
	Length   float64  // length of the group; 0 = measured
	Declared float64  // sum of the segment durations; 0 = unknown
	Slack    float64  // possible rounding error of Declared
	Segment  float64  // longest segment; 0 = not segmented, gaps are not judged
}

// Section is one downloaded file with its timing.
type Section struct {
	Path string
	Timing
}

const (
	gapLimit  = 0.25 // seconds without a frame or sound inside a section that count as missing data
	leadLimit = 0.1  // sound may start this much before the picture because of encoder priming; it is trimmed
	maxFiles  = 1000 // sections per stream
	tsWrap    = 1 << 33 / 90000.0
	tailLimit = 2.0 // picture and sound may end this far apart if the source itself states it
)

// span is the measured extent of one kind of stream in one file, in the file's own time.
type span struct {
	start, end   float64
	step         float64 // typical distance of packets
	steady       bool    // constant rate
	gap, gapFrom float64 // longest hole
	shape        string  // properties that must not change between sections
}

type scan struct {
	demuxer string
	start   float64 // where ffmpeg considers the file to begin
	kinds   map[string]*span
}

type lines struct {
	rest []byte
	f    func(string)
}

func (l *lines) Write(b []byte) (int, error) {
	l.rest = append(l.rest, b...)
	for {
		i := bytes.IndexByte(l.rest, '\n')
		if i < 0 {
			return len(b), nil
		}
		l.f(strings.TrimRight(string(l.rest[:i]), "\r"))
		l.rest = l.rest[i+1:]
	}
}

// measure reads the timestamps of every packet without decoding.
func (t Tools) measure(ctx context.Context, path string) (*scan, error) {
	dm, err := fileDemuxer(path)
	if err != nil {
		return nil, err
	}
	s := &scan{demuxer: dm, kinds: map[string]*span{}}
	at, long := map[string][]float64{}, map[string]float64{}
	start := math.NaN()
	out := &lines{f: func(line string) {
		section, rest, _ := strings.Cut(line, "|")
		v := map[string]string{}
		for _, f := range strings.Split(rest, "|") {
			k, x, _ := strings.Cut(f, "=")
			v[k] = x
		}
		kind := v["codec_type"]
		switch section {
		case "packet":
			if kind != "video" && kind != "audio" {
				return
			}
			if p, err := strconv.ParseFloat(v["pts_time"], 64); err == nil {
				d, _ := strconv.ParseFloat(v["duration_time"], 64)
				at[kind] = append(at[kind], p)
				long[kind] = max(long[kind], d)
			}
		case "stream":
			if s.kinds[kind] == nil && (kind == "video" || kind == "audio") { // captions and timed metadata are not used
				s.kinds[kind] = &span{shape: strings.Join([]string{v["codec_name"], v["width"], v["height"], v["sample_rate"], v["channels"]}, " ")}
			}
		case "format":
			if p, err := strconv.ParseFloat(v["start_time"], 64); err == nil {
				start = p
			}
		}
	}}
	var errb bytes.Buffer
	cmd := exec.Command(t.FFprobe, "-v", "error", "-protocol_whitelist", "file", "-f", dm, "-of", "compact",
		"-show_entries", "packet=codec_type,pts_time,duration_time:stream=codec_type,codec_name,width,height,sample_rate,channels:format=start_time", "-i", path)
	cmd.Stdout, cmd.Stderr = out, &errb
	if err := platform.Run(ctx, cmd); err != nil {
		if e := toolError("ffprobe", t.FFprobe, err, errb.String()); !hasCode(e, "CORRUPT_MEDIA") {
			return nil, e
		}
		return nil, domain.Err("MERGE_FAILED", "A downloaded stream is not valid media")
	}
	for kind, x := range s.kinds {
		p := at[kind]
		if len(p) == 0 {
			delete(s.kinds, kind)
			continue
		}
		slices.Sort(p)
		steps := make([]float64, 0, len(p))
		for i := 1; i < len(p); i++ {
			steps = append(steps, p[i]-p[i-1])
		}
		x.start, x.step = p[0], long[kind]
		if len(steps) > 0 {
			sorted := slices.Clone(steps)
			slices.Sort(sorted)
			x.step = sorted[len(sorted)/2]
			odd := 0
			for i, d := range steps {
				if d > x.step*1.5 {
					odd++
				}
				if hole := d - x.step; hole > x.gap {
					x.gap, x.gapFrom = hole, p[i]
				}
			}
			x.steady = odd*50 <= len(steps)
		}
		x.end = p[len(p)-1] + x.step
	}
	if s.start = start; math.IsNaN(start) {
		s.start = math.Inf(1)
		for _, x := range s.kinds {
			s.start = min(s.start, x.start)
		}
	}
	return s, nil
}

// placed is a file with its position in the output.
type placed struct {
	path, demuxer string
	at            float64 // output time of the file's first timestamp
	cut           float64 // file time from which the next section takes over; 0 = none
}

// Lane is one input of the output file: all sections of the picture or of the sound.
type Lane struct {
	files      []placed
	Start, End float64 // of the lane's main stream in the output
}

// Layout places every section of picture and sound on one timeline.
type Layout struct {
	Video, Audio *Lane
	Duration     float64
}

func apart(format string, a ...any) error {
	return domain.Err("UNSUPPORTED_DISCONTINUITY", fmt.Sprintf(format, a...))
}

func clockTime(s float64) string {
	return time.Duration(s * float64(time.Second)).Round(100 * time.Millisecond).String()
}

// Arrange measures the downloaded sections and works out where each belongs. Either list may be empty.
// It refuses material with holes, sections that cannot follow each other without conversion, and sound
// whose relation to the picture is unknown.
func (t Tools) Arrange(ctx context.Context, video, audio []Section) (*Layout, error) {
	if len(video) > maxFiles || len(audio) > maxFiles {
		return nil, apart("The video consists of too many separate sections")
	}
	in := [2][]Section{video, audio}
	kinds := [2]string{"video", "audio"}
	scans := [2][]*scan{make([]*scan, len(video)), make([]*scan, len(audio))}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	slots := make(chan struct{}, 4)
	for l := range in {
		for i, x := range in[l] {
			wg.Add(1)
			go func() {
				defer wg.Done()
				slots <- struct{}{}
				defer func() { <-slots }()
				s, err := t.measure(ctx, x.Path)
				if err == nil {
					err = judge(s, x.Timing, kinds[l])
				}
				if err != nil {
					cancel(err) // the first failure is the cause
				}
				scans[l][i] = s
			}()
		}
	}
	wg.Wait()
	if ctx.Err() != nil {
		return nil, context.Cause(ctx)
	}
	for l := range in {
		for i, s := range scans[l] {
			for kind, x := range s.kinds {
				if first := scans[l][0].kinds[kind]; first == nil || first.shape != x.shape || len(s.kinds) != len(scans[l][0].kinds) {
					return nil, apart("The %s changes its format at section %d and cannot be saved without conversion", map[bool]string{true: "picture", false: "sound"}[kind == "video"], i+1)
				}
			}
		}
	}
	groups := func(s []Section) int { return s[len(s)-1].Group + 1 }
	if len(video) > 0 && len(audio) > 0 && groups(video) != groups(audio) {
		return nil, apart("Picture and sound are divided into different sections")
	}

	out := &Layout{}
	lanes := [2]*Lane{}
	ends := [2][]float64{} // output end of each file, over all its streams
	base := 0.0
	next := [2]int{}
	n := 0
	for l := range in {
		if len(in[l]) > 0 {
			lanes[l] = &Lane{}
			n = groups(in[l])
		}
	}
	for g := range n {
		var from, to [2]int
		for l := range in {
			from[l] = next[l]
			for next[l] < len(in[l]) && in[l][next[l]].Group == g {
				next[l]++
			}
			if to[l] = next[l]; lanes[l] != nil && from[l] == to[l] {
				return nil, apart("Picture and sound are divided into different sections")
			}
		}
		origins, err := origins(in, scans, from, to)
		if err != nil {
			return nil, err
		}
		length := 0.0
		for l := range in {
			for i := from[l]; i < to[l]; i++ {
				s, x := scans[l][i], scans[l][i].kinds[kinds[l]]
				pos := base + x.start - origins[l]
				if i == 0 {
					lanes[l].Start = max(pos, 0)
				}
				lanes[l].End = base + x.end - origins[l]
				last := x.end
				for _, other := range s.kinds {
					last = max(last, other.end)
				}
				lanes[l].files = append(lanes[l].files, placed{path: in[l][i].Path, demuxer: s.demuxer, at: base + s.start - origins[l]})
				ends[l] = append(ends[l], base+last-origins[l])
				if i > 0 {
					if hole := pos - ends[l][i-1]; hole > DurationTolerance {
						return nil, fail("The %s has a gap of %.1f s at %s", kinds[l], hole, clockTime(ends[l][i-1]))
					}
				}
				if l == 0 || lanes[0] == nil {
					length = lanes[l].End - base // sound may run a little longer than the picture
				}
			}
		}
		for l := range in {
			if from[l] < to[l] && in[l][from[l]].Length > 0 {
				length = in[l][from[l]].Length
			}
		}
		base += length
	}
	for l, lane := range lanes {
		if lane == nil {
			continue
		}
		for i := range lane.files[:len(lane.files)-1] {
			f := &lane.files[i]
			if at := lane.files[i+1].at; at <= f.at {
				return nil, apart("The sections of the %s overlap", kinds[l])
			} else if ends[l][i] > at+0.001 {
				f.cut = scans[l][i].start + at - f.at
			}
		}
		out.Duration = max(out.Duration, lane.End)
	}
	out.Video, out.Audio = lanes[0], lanes[1]
	return out, nil
}

// judge compares one file with what the manifest promised for it.
func judge(s *scan, w Timing, kind string) error {
	x := s.kinds[kind]
	if x == nil {
		return fail("A section contains no %s", kind)
	}
	if w.Declared > 0 && math.Abs(x.end-x.start-w.Declared) > DurationTolerance+w.Slack {
		return fail("A section of the %s lasts %.2f s, expected %.2f s", kind, x.end-x.start, w.Declared)
	}
	if w.Segment > 0 {
		for name, y := range s.kinds {
			limit := gapLimit
			if name == "video" && !y.steady { // slides and screen recordings: every segment still has a frame
				limit += w.Segment
			}
			if y.gap > limit {
				return fail("The %s has a gap of %.1f s at %s", name, y.gap, clockTime(y.gapFrom-y.start))
			}
		}
	}
	return nil
}

// origins finds the media time at which a group starts, for picture and sound.
func origins(in [2][]Section, scans [2][]*scan, from, to [2]int) (o [2]float64, err error) {
	var start [2]float64
	var known [2]bool
	for l, kind := range [2]string{"video", "audio"} {
		if from[l] < to[l] {
			start[l] = scans[l][from[l]].kinds[kind].start
			if g := in[l][from[l]].Origin; g != nil {
				o[l], known[l] = *g, true
			} else {
				o[l] = start[l]
			}
		}
	}
	if from[0] == to[0] || from[1] == to[1] || known[0] || known[1] {
		return o, nil
	}
	// Both follow one clock. MPEG-TS counts to about 26.5 hours and starts again, possibly between the two.
	shift := 0.0
	if d := start[1] - start[0]; scans[0][from[0]].demuxer == "mpegts" && scans[1][from[1]].demuxer == "mpegts" && math.Abs(d) > tsWrap/2 {
		shift = math.Copysign(tsWrap, d)
	}
	lead := start[0] - (start[1] - shift)
	extent := max(scans[0][to[0]-1].kinds["video"].end-start[0], scans[1][to[1]-1].kinds["audio"].end-start[1])
	if math.Abs(lead) >= extent {
		return o, domain.Err("UNSUPPORTED_TIMELINE", "Picture and sound of this stream use unrelated clocks and cannot be combined reliably")
	}
	if lead > leadLimit { // the sound really starts first
		o[0] = start[1] - shift
	}
	o[1] = o[0] + shift
	return o, nil
}

// Apply compares the layout with the length of the video and records what the output must look like.
// Sections come from manifests. The lengths of other streams are already part of the plan.
func (l *Layout) Apply(p *domain.DownloadPlan, video, audio []Section) error {
	segmented, slack, longest := false, p.DurationSlack, false
	for _, s := range slices.Concat(video, audio) {
		segmented = segmented || s.Declared > 0
	}
	for _, list := range [][]Section{video, audio} {
		sum := 0.0
		for _, s := range list {
			sum += s.Slack
		}
		slack = max(slack, sum)
	}
	p.Arranged = true
	for _, x := range []struct {
		lane       *Lane
		list       []Section
		start, end *float64
	}{{l.Video, video, &p.VideoStart, &p.VideoDuration}, {l.Audio, audio, &p.AudioStart, &p.AudioDuration}} {
		if x.lane == nil {
			continue
		}
		*x.start = x.lane.Start
		if x.list[0].Declared > 0 {
			// Every section was compared with its stated length before. Some sources state a different end for each track.
			declared := 0.0
			for _, s := range x.list {
				declared += s.Declared
			}
			asStated := math.Abs(declared-(x.lane.End-x.lane.Start)) <= gapLimit
			if short := l.Duration - x.lane.End; short > DurationTolerance && !(asStated && short <= tailLimit) {
				return fail("One stream ends at %.2f s, the other at %.2f s", x.lane.End, l.Duration)
			}
			*x.end = x.lane.End
			longest = longest || asStated && x.lane.End == l.Duration
		}
	}
	if segmented {
		// The expected length is that of the picture. A longer track counts if its own playlist states its length.
		over := l.Duration - p.ExpectedDuration
		if p.ExpectedDuration > 0 && math.Abs(over) > DurationTolerance+slack && !(longest && over > 0 && over <= tailLimit) {
			return fail("Duration is %.2f s, expected %.2f s", l.Duration, p.ExpectedDuration)
		}
		p.ExpectedDuration = l.Duration
	}
	return nil
}
