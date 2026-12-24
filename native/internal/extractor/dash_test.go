//go:build testfixtures

package extractor

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"streamcatch/internal/domain"
)

const mpdOpen = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT%dS">`

func set(kind, attrs, reps string) string {
	return fmt.Sprintf(`<AdaptationSet mimeType="%s/mp4" %s>%s</AdaptationSet>`, kind, attrs, reps)
}
func rep(id string, h, bandwidth int) string {
	return fmt.Sprintf(`<Representation id="%s" width="%d" height="%d" frameRate="30" codecs="avc1.42c01f" bandwidth="%d"/>`, id, h*16/9, h, bandwidth)
}

const sound = `<Representation id="s" codecs="mp4a.40.2" bandwidth="128000"/>`
const template = `<SegmentTemplate timescale="1000" duration="2000" startNumber="1" initialization="$RepresentationID$-init.mp4" media="$RepresentationID$-$Number$.m4s"/>`

func dash(t *testing.T, body string) (*VideoMetadata, error) {
	t.Helper()
	s, mux := serve(t)
	mux.HandleFunc("/m/a/x.mpd", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
	return NewRegistry(Options{}).Extract(context.Background(), domain.VideoSource{URL: s.URL + "/m/a/x.mpd"})
}
func paths(t *testing.T, m *VideoMetadata, id string) (out []string) {
	t.Helper()
	tr, err := m.Track(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range tr.Parts {
		s := p.URL[strings.Index(p.URL, "/m/")+3:]
		if p.Limit > 0 {
			s += fmt.Sprintf("@%d+%d", p.Offset, p.Limit)
		}
		out = append(out, s)
	}
	return
}

// Only qualities that exist from beginning to end are offered. An advertisement must not lower the picture unnoticed.
func TestPeriodsOfferOnlyWhatLastsToTheEnd(t *testing.T) { // DS-01, CRITICAL-01
	m, err := dash(t, fmt.Sprintf(mpdOpen, 10)+
		`<Period start="PT0S"><BaseURL>../b/one/</BaseURL>`+template+set("video", "", rep("hi", 1080, 5e6)+rep("mid", 720, 3e6)+rep("mid2", 720, 2e6))+set("audio", `lang="en"`, sound)+set("audio", `lang="vi"`, strings.Replace(sound, `"s"`, `"w"`, 1))+`</Period>`+
		`<Period><BaseURL>/m/two/</BaseURL>`+template+set("video", "", rep("p", 720, 2100000)+rep("q", 720, 2900000))+set("audio", `lang="en"`, sound)+`</Period>`+
		`</MPD>`)
	if err == nil {
		t.Fatal("a period without a start or a length before it must be refused, got ", m.Formats)
	}
	m, err = dash(t, fmt.Sprintf(mpdOpen, 10)+
		`<Period start="PT0S"><BaseURL>../b/one/</BaseURL>`+template+set("video", "", rep("hi", 1080, 5e6)+rep("mid", 720, 3e6)+rep("mid2", 720, 2e6))+set("audio", `lang="en"`, sound)+set("audio", `lang="vi"`, strings.Replace(sound, `"s"`, `"w"`, 1))+`</Period>`+
		`<Period start="PT6S"><BaseURL>/m/two/</BaseURL>`+template+set("video", "", rep("p", 720, 2100000)+rep("q", 720, 2900000))+set("audio", `lang="en"`, sound)+`</Period>`+
		`</MPD>`)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, f := range m.Formats {
		got = append(got, strings.Join(paths(t, m, f.ID), " "))
	}
	want := []string{
		"b/one/mid-init.mp4 b/one/mid-1.m4s b/one/mid-2.m4s b/one/mid-3.m4s two/q-init.mp4 two/q-1.m4s two/q-2.m4s",
		"b/one/mid2-init.mp4 b/one/mid2-1.m4s b/one/mid2-2.m4s b/one/mid2-3.m4s two/p-init.mp4 two/p-1.m4s two/p-2.m4s",
		"b/one/s-init.mp4 b/one/s-1.m4s b/one/s-2.m4s b/one/s-3.m4s two/s-init.mp4 two/s-1.m4s two/s-2.m4s",
	}
	if !slices.Equal(got, want) || *m.Duration != 10 {
		t.Errorf("got  %q\nwant %q, duration %v", got, want, *m.Duration)
	}
}

func TestPeriodsThatCannotBeJoined(t *testing.T) { // AC-08
	first := `<Period duration="PT4S">` + template + set("video", "", rep("a", 720, 3e6)) + set("audio", `lang="en"`, sound) + `</Period>`
	for name, c := range map[string][2]string{
		"no common quality":  {`<Period duration="PT4S">` + template + set("video", "", rep("a", 480, 3e6)) + set("audio", `lang="en"`, sound) + `</Period>`, "UNSUPPORTED_MANIFEST"},
		"sound in one only":  {`<Period duration="PT4S">` + template + set("video", "", rep("a", 720, 3e6)) + `</Period>`, "UNSUPPORTED_MANIFEST"},
		"protected later on": {`<Period duration="PT4S">` + template + set("video", "", `<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>`+rep("a", 720, 3e6)) + `</Period>`, "PROTECTED_CONTENT"},
		"content elsewhere":  {`<Period xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.com/ad.xml"/>`, "UNSUPPORTED_MANIFEST"},
	} {
		_, err := dash(t, fmt.Sprintf(mpdOpen, 8)+first+c[0]+`</MPD>`)
		var d *domain.Error
		if !errors.As(err, &d) || d.Code != c[1] {
			t.Errorf("%s: %v, want %s", name, err, c[1])
		}
	}
}

func TestSegmentList(t *testing.T) { // DS-01
	m, err := dash(t, fmt.Sprintf(mpdOpen, 6)+`<BaseURL>../c/</BaseURL><Period>`+
		set("video", "", strings.Replace(rep("a", 720, 3e6), "/>", `><BaseURL>a/</BaseURL><SegmentList timescale="10" duration="20"><Initialization sourceURL="i.mp4"/><SegmentURL media="1.m4s"/><SegmentURL media="2.m4s"/><SegmentURL media="3.m4s"/></SegmentList></Representation>`, 1))+
		set("audio", "", strings.Replace(sound, "/>", `><BaseURL>one.mp4</BaseURL><SegmentList duration="3"><Initialization range="0-99"/><SegmentURL mediaRange="100-299"/><SegmentURL mediaRange="300-350"/></SegmentList></Representation>`, 1))+
		`</Period></MPD>`)
	if err != nil {
		t.Fatal(err)
	}
	if got := paths(t, m, m.Formats[0].ID); !slices.Equal(got, []string{"c/a/i.mp4", "c/a/1.m4s", "c/a/2.m4s", "c/a/3.m4s"}) {
		t.Error(got)
	}
	if got := paths(t, m, m.Formats[1].ID); !slices.Equal(got, []string{"c/one.mp4@0+100", "c/one.mp4@100+200", "c/one.mp4@300+51"}) {
		t.Error(got)
	}
	// A list that ends early must not pass for the whole video.
	_, err = dash(t, fmt.Sprintf(mpdOpen, 60)+`<Period>`+set("video", "", strings.Replace(rep("a", 720, 3e6), "/>", `><SegmentList duration="2"><SegmentURL media="1.m4s"/></SegmentList></Representation>`, 1))+`</Period></MPD>`)
	var d *domain.Error
	if !errors.As(err, &d) || d.Code != "INCOMPLETE_SOURCE" {
		t.Error(err)
	}
}
