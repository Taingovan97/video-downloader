//go:build testfixtures

package extractor

import (
	"encoding/json"
	"slices"
	"testing"
)

// The menu shows the type of the file before the download, so the offered types must be exactly those that a plan accepts.
func TestOfferedContainersAreThoseThatWork(t *testing.T) { // AV-04
	s, _ := serve(t)
	for path, first := range map[string][2]string{"/hls/master.m3u8": {"mp4", "m4a"}, "/variants/master.m3u8": {"mp4", "m4a"}, "/progressive.webm": {"webm", ""}, "/progressive.mp4": {"mp4", ""}} {
		m := extract(t, s.URL+path)
		b, _ := json.Marshal(m)
		var got struct {
			Formats []struct {
				ID             string
				HasVideo       bool
				Containers     []string
				AudioFormatIDs []string
			}
		}
		json.Unmarshal(b, &got)
		for _, f := range got.Formats {
			want := first[0]
			if !f.HasVideo {
				want = first[1]
			}
			if len(f.Containers) == 0 || f.Containers[0] != want {
				t.Errorf("%s %s: %v, want %s first", path, f.ID, f.Containers, want)
			}
			for _, a := range append([]string{""}, f.AudioFormatIDs...) {
				for _, c := range []string{"mp4", "webm", "mkv", "m4a", "mp3"} {
					p, err := m.Plan(f.ID, a, c)
					if slices.Contains(f.Containers, c) != (err == nil) {
						t.Errorf("%s %s with %q as %s: offered %v, plan %v", path, f.ID, a, c, f.Containers, err)
					} else if err == nil && p.OutputFormat != c {
						t.Errorf("%s became %s", c, p.OutputFormat)
					}
				}
			}
		}
	}
}
