// Package protocol implements the framing and envelope shared by Chrome Native Messaging and the worker pipe.
package protocol

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	Version    = 1
	MaxMessage = 1 << 20 // Chrome refuses larger messages from a host
)

type Error struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

type Envelope struct {
	V         int             `json:"v"`
	Type      string          `json:"type"`
	RequestID string          `json:"requestId"`
	JobID     string          `json:"jobId,omitempty"`
	Revision  int64           `json:"revision,omitempty"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	Error     *Error          `json:"error,omitempty"`
}

// Source and StartDownload mirror shared/protocol/schema.json.
type Source struct {
	URL       string `json:"url"`
	Kind      string `json:"kind"`
	PageURL   string `json:"pageUrl,omitempty"`
	Title     string `json:"title,omitempty"`
	Thumbnail string `json:"thumbnail,omitempty"`
}
type StartDownload struct {
	IdempotencyKey string `json:"idempotencyKey"`
	Source         Source `json:"source"`
	FormatID       string `json:"formatId"`
	AudioFormatID  string `json:"audioFormatId,omitempty"`
	Container      string `json:"container,omitempty"`
}

var Requests = []string{"GET_STATUS", "CHECK_DEPENDENCIES", "EXTRACT_VIDEO", "LIST_FORMATS", "START_DOWNLOAD", "PAUSE_DOWNLOAD", "RESUME_DOWNLOAD",
	"CANCEL_DOWNLOAD", "RETRY_DOWNLOAD", "REMOVE_DOWNLOAD", "CLEAR_COMPLETED", "GET_DOWNLOADS", "GET_DOWNLOAD_DETAILS", "GET_SETTINGS", "UPDATE_SETTINGS", "OPEN_FILE", "OPEN_FOLDER"}
var Events = []string{"DOWNLOAD_PROGRESS", "DOWNLOAD_STATUS_CHANGED", "DOWNLOAD_REMOVED", "WORKER_CONNECTION_CHANGED"}

// ReadFrame returns io.EOF only at a clean message boundary.
func ReadFrame(r io.Reader) ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(h[:])
	if n == 0 || n > MaxMessage {
		return nil, fmt.Errorf("invalid frame length %d", n)
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		if err == io.EOF {
			err = io.ErrUnexpectedEOF
		}
		return nil, err
	}
	if !utf8.Valid(b) {
		return nil, errors.New("frame is not valid UTF-8")
	}
	return b, nil
}

func WriteFrame(w io.Writer, b []byte) error {
	if len(b) == 0 || len(b) > MaxMessage {
		return fmt.Errorf("invalid frame length %d", len(b))
	}
	_, err := w.Write(append(binary.LittleEndian.AppendUint32(make([]byte, 0, len(b)+4), uint32(len(b))), b...))
	return err
}

// Strict decodes one JSON value and rejects unknown fields and trailing data.
func Strict(b []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return err
	}
	if d.More() {
		return errors.New("trailing data")
	}
	return nil
}

func bad(msg string) *Error { return &Error{Code: "INVALID_MESSAGE", Message: msg} }

func ParseEnvelope(b []byte) (*Envelope, *Error) {
	var e Envelope
	if err := Strict(b, &e); err != nil {
		return nil, bad("Message does not match the protocol")
	}
	if e.V != Version {
		return &e, &Error{Code: "UNSUPPORTED_PROTOCOL", Message: fmt.Sprintf("Protocol version %d is not supported; expected %d", e.V, Version)}
	}
	if len(e.RequestID) > 128 || len(e.JobID) > 64 {
		return &e, bad("Identifier too long")
	}
	if !slices.Contains(Requests, e.Type) && !slices.Contains(Events, e.Type) {
		return &e, bad("Unknown message type")
	}
	if e.Type == "START_DOWNLOAD" && e.Error == nil && e.JobID == "" {
		if _, perr := ParseStart(e.Payload); perr != nil {
			return &e, perr
		}
	}
	return &e, nil
}

func ParseStart(p json.RawMessage) (*StartDownload, *Error) {
	var s StartDownload
	if len(p) == 0 || Strict(p, &s) != nil {
		return nil, bad("Invalid START_DOWNLOAD payload")
	}
	if n := len(s.IdempotencyKey); n < 8 || n > 128 {
		return nil, bad("idempotencyKey must have 8 to 128 characters")
	}
	if !strings.HasPrefix(s.Source.URL, "https://") && !strings.HasPrefix(s.Source.URL, "http://") || len(s.Source.URL) > 8192 {
		return nil, bad("source.url must be an http(s) URL")
	}
	if t := s.Source.Thumbnail; len(s.Source.PageURL) > 8192 || utf8.RuneCountInString(s.Source.Title) > 1000 || len(t) > 2048 || t != "" && !strings.HasPrefix(t, "https://") && !strings.HasPrefix(t, "http://") {
		return nil, bad("Invalid page address, title or thumbnail")
	}
	if !slices.Contains([]string{"unknown", "direct", "hls", "dash", "provider"}, s.Source.Kind) || s.FormatID == "" ||
		!slices.Contains([]string{"", "mp4", "webm", "mkv", "m4a", "mp3"}, s.Container) {
		return nil, bad("Invalid source kind, format or container")
	}
	return &s, nil
}
