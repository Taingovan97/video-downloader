// Command server is the loopback-only fixture server. It counts bytes per route and client, so tests can
// observe transfers without asking the software under test.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type counter struct {
	Requests int      `json:"requests"`
	Bytes    int64    `json:"bytes"`
	Ranges   []string `json:"ranges"`
}

var (
	mu     sync.Mutex
	stats  = map[string]*counter{}
	tokens = map[string]int{} // remaining uses
	serial int
	broken atomic.Bool // slow transfers stop and new ones are refused
)

type meter struct {
	http.ResponseWriter
	key  string
	rate int64 // bytes per second, 0 = unlimited
	from time.Time
	sent int64
}

func (m *meter) Write(b []byte) (n int, err error) {
	for len(b) > 0 {
		c := b[:min(len(b), 32<<10)]
		k, err := m.ResponseWriter.Write(c)
		mu.Lock()
		stats[m.key].Bytes += int64(k)
		mu.Unlock()
		n, m.sent = n+k, m.sent+int64(k)
		if m.rate > 0 && broken.Load() {
			panic(http.ErrAbortHandler)
		}
		if err != nil {
			return n, err
		}
		if b = b[k:]; m.rate > 0 {
			if f, ok := m.ResponseWriter.(http.Flusher); ok {
				f.Flush()
			}
			time.Sleep(time.Until(m.from.Add(time.Duration(float64(m.sent) / float64(m.rate) * float64(time.Second)))))
		}
	}
	return n, nil
}

var uriLine = regexp.MustCompile(`(?m)^([^#\s].*)$`)

func main() {
	root := flag.String("root", ".", "repository root")
	port := flag.Int("port", 0, "port, 0 picks one")
	flag.Parse()
	media := filepath.Join(*root, "test-fixtures", "media")
	mux := http.NewServeMux()
	files := func(prefix string) http.Handler { return http.StripPrefix(prefix, http.FileServer(http.Dir(media))) }
	mux.Handle("/media/", files("/media/"))
	mux.HandleFunc("/slow/{rate}/{file...}", func(w http.ResponseWriter, r *http.Request) { // rate in KiB/s
		if broken.Load() {
			w.WriteHeader(503)
			return
		}
		k, _ := strconv.ParseInt(r.PathValue("rate"), 10, 64)
		if r.Header.Get("Range") != "bytes=0-2097151" { // the format inspection is not the transfer under test
			w.(*meter).rate = k << 10
		}
		w.Header().Set("ETag", `"fixture-1"`)
		http.ServeFile(w, r, filepath.Join(media, filepath.FromSlash(r.PathValue("file"))))
	})
	mux.HandleFunc("/norange/{rate}/{file...}", func(w http.ResponseWriter, r *http.Request) { // always sends the whole file
		k, _ := strconv.ParseInt(r.PathValue("rate"), 10, 64)
		w.(*meter).rate = k << 10
		f, err := os.Open(filepath.Join(media, filepath.FromSlash(r.PathValue("file"))))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		st, _ := f.Stat()
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		io.Copy(w, f)
	})
	mux.HandleFunc("/ctl/broken/{on}", func(_ http.ResponseWriter, r *http.Request) { broken.Store(r.PathValue("on") == "true") })
	mux.HandleFunc("/delay/{ms}/{file...}", func(w http.ResponseWriter, r *http.Request) { // answers late
		ms, _ := strconv.Atoi(r.PathValue("ms"))
		time.Sleep(time.Duration(min(ms, 10_000)) * time.Millisecond)
		http.ServeFile(w, r, filepath.Join(media, filepath.FromSlash(r.PathValue("file"))))
	})
	mux.HandleFunc("/watch/{id}", func(w http.ResponseWriter, r *http.Request) { // extensionless
		w.Header().Set("Content-Type", "video/mp4")
		http.ServeFile(w, r, filepath.Join(media, "progressive.mp4"))
	})
	mux.HandleFunc("/signed/{file...}", func(w http.ResponseWriter, r *http.Request) { // links that stop working after 40 uses
		f := filepath.Join(media, "hls", filepath.FromSlash(r.PathValue("file")))
		if strings.HasSuffix(f, ".m3u8") {
			b, err := os.ReadFile(f)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			mu.Lock()
			serial++
			t := strconv.Itoa(serial)
			tokens[t] = 40
			mu.Unlock()
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			w.Header().Set("Cache-Control", "no-store")
			fmt.Fprint(w, uriLine.ReplaceAllString(string(b), "${1}?token="+t))
			return
		}
		mu.Lock()
		t := r.URL.Query().Get("token")
		tokens[t]--
		ok := tokens[t] >= 0
		mu.Unlock()
		if !ok {
			w.WriteHeader(403)
			return
		}
		http.ServeFile(w, r, f)
	})
	mux.HandleFunc("/drm/master.m3u8", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		fmt.Fprint(w, "#EXTM3U\n#EXT-X-VERSION:5\n#EXT-X-TARGETDURATION:1\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://fixture\",KEYFORMAT=\"com.apple.streamingkeydelivery\",KEYFORMATVERSIONS=\"1\"\n#EXTINF:1,\n/media/hls/v360/seg_0000.ts\n#EXT-X-ENDLIST\n")
	})
	mux.HandleFunc("/stream/play", func(w http.ResponseWriter, r *http.Request) { // a playlist whose address does not reveal its type
		b, err := os.ReadFile(filepath.Join(media, "hls", "master.m3u8"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		fmt.Fprint(w, strings.ReplaceAll(uriLine.ReplaceAllString(string(b), "/media/hls/${1}"), `URI="`, `URI="/media/hls/`))
	})
	mux.HandleFunc("/opaque/{name}", func(w http.ResponseWriter, r *http.Request) { // DASH chunks without a manifest or a telling name
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeFile(w, r, filepath.Join(media, "dash", "seg", filepath.Base(r.PathValue("name"))+".m4s"))
	})
	mux.HandleFunc("/test/{page}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		http.ServeFile(w, r, filepath.Join(*root, "test-fixtures", "pages", filepath.Base(r.PathValue("page"))+".html"))
	})
	mux.HandleFunc("/lib/{name}", func(w http.ResponseWriter, r *http.Request) {
		p := map[string]string{"hls.js": "hls.js/dist/hls.min.js", "dash.js": "dashjs/dist/modern/umd/dash.all.min.js",
			"video.js": "video.js/dist/video.min.js", "video-js.css": "video.js/dist/video-js.min.css", "plyr.js": "plyr/dist/plyr.min.js", "plyr.css": "plyr/dist/plyr.css",
			"shaka.js": "shaka-player/dist/shaka-player.compiled.js"}[r.PathValue("name")]
		http.ServeFile(w, r, filepath.Join(*root, "tests", "node_modules", filepath.FromSlash(p)))
	})
	mux.HandleFunc("/ctl/stats", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		json.NewEncoder(w).Encode(stats)
	})
	mux.HandleFunc("/ctl/reset", func(http.ResponseWriter, *http.Request) { mu.Lock(); clear(stats); mu.Unlock() })

	l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("http://%s\n", l.Addr())
	log.Fatal(http.Serve(l, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/ctl/") {
			mux.ServeHTTP(w, r)
			return
		}
		who := "worker "
		if strings.Contains(r.UserAgent(), "Mozilla") {
			who = "browser "
		}
		key := who + r.URL.Path
		w.Header().Set("Access-Control-Allow-Origin", "*") // the server also plays the part of a separate media host
		mu.Lock()
		if stats[key] == nil {
			stats[key] = &counter{}
		}
		stats[key].Requests++
		stats[key].Ranges = append(stats[key].Ranges, r.Header.Get("Range"))
		mu.Unlock()
		mux.ServeHTTP(&meter{ResponseWriter: w, key: key, from: time.Now()}, r)
	})))
}
