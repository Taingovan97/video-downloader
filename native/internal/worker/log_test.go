package worker

import (
	"bytes"
	"errors"
	"log/slog"
	"net/url"
	"strings"
	"testing"
)

func TestLogHidesAddresses(t *testing.T) { // section 9: no signed addresses in logs
	var b bytes.Buffer
	l := slog.New(LogHandler(&b))
	l.Error("unexpected error", "error", &url.Error{Op: "Get", URL: "https://cdn.example/secret/path.mp4?sig=abc", Err: errors.New("refused")})
	l.Warn("text https://a.example/x?token=def", "note", "see HTTP://b.example/y?key=ghi")
	s := b.String()
	for _, x := range []string{"secret", "sig=", "abc", "token", "def", "key=", "ghi"} {
		if strings.Contains(s, x) {
			t.Errorf("%q in %s", x, s)
		}
	}
	for _, x := range []string{"cdn.example", "refused", "unexpected error", "b.example"} {
		if !strings.Contains(s, x) {
			t.Errorf("%q missing in %s", x, s)
		}
	}
}
