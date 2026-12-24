//go:build testfixtures

package worker

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/media"
	"streamcatch/internal/testmedia"
)

func (l *lab) ids() (out []string) {
	l.t.Helper()
	for _, j := range l.must("GET_DOWNLOADS", "", nil)["jobs"].([]any) {
		out = append(out, j.(map[string]any)["id"].(string))
	}
	return
}

func TestHistoryRetention(t *testing.T) { // HI-03
	t.Parallel()
	l := newLab(t, nil)
	r := l.req("/progressive.mp4", height(720), "")
	make := func() string {
		r.IdempotencyKey = "retention-" + newID()
		return l.wait(l.submit(r).ID, domain.Completed).ID
	}
	age := func(id string, days int) { // as if the job had ended then
		if _, err := l.repo.Update(id, func(j *domain.Job) error { j.UpdatedAt = time.Now().AddDate(0, 0, -days); return nil }); err != nil {
			t.Fatal(err)
		}
	}
	old, recent := make(), make()
	s := l.slow("/s.mp4", 1<<19, true)
	r.Source.URL, r.IdempotencyKey = l.url+"/s.mp4", "retention-paused"
	paused := l.submit(r).ID
	l.bytesOver(paused, 100<<10)
	l.must("PAUSE_DOWNLOAD", paused, nil)
	age(old, 40)
	age(recent, 5)
	age(paused, 400)
	files := l.finals()
	l.reopen()
	if got := l.ids(); len(got) != 3 {
		t.Fatal("entries are kept without a limit unless the user chose one", got)
	}
	if out := l.must("UPDATE_SETTINGS", "", map[string]any{"historyDays": 30}); out["historyDays"] != 30.0 {
		t.Fatal(out)
	}
	if got := l.ids(); len(got) != 2 || slices.Contains(got, old) {
		t.Error("the change applies at once", got)
	}
	age(recent, 31)
	l.reopen()
	if got := l.ids(); len(got) != 1 || got[0] != paused {
		t.Error("applied at the start; unfinished jobs are never removed", got)
	}
	if !slices.Equal(l.finals(), files) || len(files) != 2 {
		t.Error("files", files, l.finals())
	}
	for _, bad := range []int{-1, 3651} {
		if _, c := l.call("UPDATE_SETTINGS", "", map[string]any{"historyDays": bad}); c != "INVALID_SETTING" {
			t.Error(bad, c)
		}
	}
	l.start(s, 0)
}

func TestAudioConvertedToMP3(t *testing.T) { // AV-01, AV-03: a labelled conversion, never the default
	l := providerLab(t)
	r := l.video("wide", "ytdlp-140-vi", "")
	r.Container = "mp3"
	h := l.req("/hls/master.m3u8", func(f domain.VideoFormat) bool { return !f.HasVideo && *f.AudioLanguage == "vi" }, "")
	h.Container = "mp3"
	for _, id := range []string{l.submit(r).ID, l.submit(h).ID} {
		j := l.wait(id, domain.Completed)
		if filepath.Ext(j.OutputPath) != ".mp3" {
			t.Error(j.OutputPath)
		}
		info, err := media.Probe(t.Context(), testmedia.Tool("ffprobe"), "mp3", j.OutputPath, nil)
		if err != nil || len(info.Streams) != 1 || info.Streams[0].Codec != "mp3" {
			t.Fatalf("%+v %v", info, err)
		}
		rep, err := testmedia.Inspect(j.OutputPath)
		if err != nil {
			t.Fatal(err)
		}
		if p := testmedia.Problems(rep, testmedia.Want{Tone: 880, Dur: 102}); len(p) > 0 {
			t.Error(p)
		}
	}
	v := l.video("wide", "ytdlp-137", "") // picture cannot become an MP3 by accident
	v.Container = "mp3"
	if j := l.wait(l.submit(v).ID, domain.Failed); j.ErrorCode != "INCOMPATIBLE_CONTAINER" || strings.Contains(strings.Join(l.finals(), " "), "1080p") {
		t.Error(j.ErrorCode, l.finals())
	}
}
