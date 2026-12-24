package testmedia

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// ProviderID builds an 11-character video ID that tells the stand-in for yt-dlp which case to play and on which
// port the fixture server listens. Kinds have four characters.
func ProviderID(kind string, port int) string { return fmt.Sprintf("%s_%05d_", kind, port) }

var refusals = map[string]string{
	"priv": "ERROR: [youtube] x: Private video. Sign in if you've been granted access to this video",
	"aged": "ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.",
	"bots": "ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.",
	"gone": "ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader",
	"soon": "ERROR: [youtube] x: This live event will begin in 3 hours.",
	"down": "ERROR: [youtube] x: Unable to download API page: HTTP Error 503: Service Unavailable",
}

// FakeYtDlp answers like yt-dlp --dump-single-json, with addresses of local fixture files. It refuses calls that lack the
// options which keep user configuration, plugins and other extractors out.
func FakeYtDlp(args []string) int {
	fail := func(m string) int { fmt.Fprintln(os.Stderr, m); return 1 }
	if slices.Contains(args, "--version") {
		fmt.Println("fixture")
		return 0
	}
	for _, need := range []string{"--ignore-config", "--no-plugin-dirs", "--no-playlist", "--dump-single-json"} {
		if !slices.Contains(args, need) {
			return fail("missing option " + need)
		}
	}
	if i := slices.Index(args, "--use-extractors"); i < 0 || args[i+1] != "youtube" {
		return fail("extractors are not limited")
	}
	id, ok := strings.CutPrefix(args[len(args)-1], "https://www.youtube.com/watch?v=")
	if !ok || len(id) != 11 || args[len(args)-2] != "--" {
		return fail("not a canonical video address: " + args[len(args)-1])
	}
	kind := id[:4]
	if m := refusals[kind]; m != "" {
		return fail(m)
	}
	port, err := strconv.Atoi(id[5:10])
	if err != nil {
		return fail("bad fixture id")
	}
	stamp := time.Now().UnixNano() // addresses differ on every call, like signed ones
	type obj = map[string]any
	file := func(id, name, ext string, dur float64, o obj) obj {
		st, err := os.Stat(filepath.Join(Root(), "test-fixtures", "media", filepath.FromSlash(name)))
		if err != nil {
			panic(err)
		}
		f := obj{"format_id": id, "ext": ext, "protocol": "https", "vcodec": "none", "acodec": "none", "filesize": st.Size(), "has_drm": false,
			"url": fmt.Sprintf("http://127.0.0.1:%d/media/%s?dur=%.3f&t=%d", port, name, dur, stamp), "downloader_options": obj{"http_chunk_size": 1 << 20}}
		for k, v := range o {
			f[k] = v
		}
		return f
	}
	video := func(id, name, ext, codec string, w, h, fps int, dur float64) obj {
		return file(id, name, ext, dur, obj{"width": w, "height": h, "fps": fps, "vcodec": codec, "vbr": float64(h) * 3, "dynamic_range": "SDR"})
	}
	audio := func(id, name, ext, codec, lang string, pref int, abr, dur float64) obj {
		return file(id, name, ext, dur, obj{"acodec": codec, "language": lang, "language_preference": pref, "abr": abr, "audio_channels": 2, "format_note": "medium"})
	}
	hls := func(id, name, codec string, w, h int) obj {
		return obj{"format_id": id, "ext": "mp4", "protocol": "m3u8_native", "width": w, "height": h, "fps": 30, "vcodec": codec, "acodec": "none", "vbr": 900.0,
			"url": fmt.Sprintf("http://127.0.0.1:%d/media/%s?t=%d", port, name, stamp)}
	}
	const avc, vp9, aac = "avc1.64002A", "vp9", "mp4a.40.2"
	storyboard := obj{"format_id": "sb0", "ext": "mhtml", "protocol": "mhtml", "vcodec": "none", "acodec": "none", "width": 48, "height": 27, "url": "https://i.ytimg.com/sb"}
	out := obj{"id": id, "title": "Fixture " + kind, "is_live": false, "thumbnail": "https://i.ytimg.com/vi/x/hq720.jpg"}
	switch kind {
	case "wide": // separate streams in two languages, repeated as HLS; 1440p does not exist
		out["duration"] = 103 // whole seconds and rounded up, as the provider reports it
		vi := audio("140-1", "src/a_vi_102.m4a", "m4a", aac, "vi", -1, 129, 102)
		en := audio("140-0", "src/a_en_102.m4a", "m4a", aac, "en", 10, 129, 102)
		drc := audio("140-drc", "src/a_en_102.m4a", "m4a", aac, "en", 10, 129, 102)
		drc["format_note"] = "medium, DRC"
		out["formats"] = []obj{storyboard, vi, drc, en, hls("231", "hls/v480/index.m3u8", avc, 854, 480),
			video("134", "src/v360.mp4", "mp4", avc, 640, 360, 30, 102), video("135", "src/v480.mp4", "mp4", avc, 854, 480, 30, 102),
			video("136", "src/v720.mp4", "mp4", avc, 1280, 720, 30, 102), video("137", "src/v1080.mp4", "mp4", avc, 1920, 1080, 30, 102)}
	case "hls_": // a quality that exists only as HLS
		out["duration"] = 102
		out["formats"] = []obj{audio("140", "src/a_en_102.m4a", "m4a", aac, "en", -1, 129, 102), hls("230", "hls/v360/index.m3u8", avc, 640, 360)}
	case "tall": // a Short
		out["duration"] = 12
		out["formats"] = []obj{audio("140", "src/a_en_12.m4a", "m4a", aac, "en", -1, 129, 12), audio("251", "src/a_en_12.webm", "webm", "opus", "en", -1, 140, 12),
			video("134", "src/t640.mp4", "mp4", avc, 360, 640, 30, 12), video("137", "src/t1920.mp4", "mp4", avc, 1080, 1920, 30, 12)}
	case "webm": // the sound that suits the picture's container is not the first one listed
		out["duration"] = 12
		out["formats"] = []obj{audio("258", "src/a_en_12.m4a", "m4a", aac, "en", -1, 388, 12), audio("251", "src/a_en_12.webm", "webm", "opus", "en", -1, 140, 12),
			video("247", "src/p720.webm", "webm", vp9, 1280, 720, 30, 12)}
	case "vars": // three variants of one height
		out["duration"] = 8
		out["formats"] = []obj{audio("140", "src/a_en_8.m4a", "m4a", aac, "en", -1, 129, 8), video("136", "src/s30.mp4", "mp4", avc, 1280, 720, 30, 8),
			video("298", "src/s60.mp4", "mp4", avc, 1280, 720, 60, 8), video("247", "src/svp9.webm", "webm", vp9, 1280, 720, 30, 8)}
	case "prog": // one complete file
		f := video("22", "progressive.mp4", "mp4", avc, 1280, 720, 30, 12)
		f["acodec"], f["language"] = aac, "en"
		delete(f, "filesize")
		out["duration"], out["formats"] = 12, []obj{f}
	case "live":
		out["is_live"], out["formats"] = true, []obj{}
	case "drm_":
		out["formats"] = []obj{{"format_id": "1", "width": 1280, "height": 720, "vcodec": avc, "acodec": "none", "has_drm": true, "protocol": "https", "url": "https://x/"}}
	default:
		return fail("unknown fixture")
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		return 1
	}
	return 0
}
