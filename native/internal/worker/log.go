package worker

import (
	"io"
	"log/slog"
	"regexp"
)

var address = regexp.MustCompile(`(?i)(https?://[^/\s"?#]+)[^\s"]*`)

// LogHandler writes JSON lines. Of every address it keeps only the host, because the rest can hold a signature or token.
func LogHandler(w io.Writer) slog.Handler {
	return slog.NewJSONHandler(w, &slog.HandlerOptions{ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
		switch v := a.Value.Any().(type) {
		case string:
			a.Value = slog.StringValue(address.ReplaceAllString(v, "$1/..."))
		case error:
			a.Value = slog.StringValue(address.ReplaceAllString(v.Error(), "$1/..."))
		}
		return a
	}})
}
