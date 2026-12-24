// Package domain holds types and rules that do not depend on transport, storage or processes.
package domain

import "time"

type SourceKind string

const (
	KindUnknown  SourceKind = "unknown"
	KindDirect   SourceKind = "direct"
	KindHLS      SourceKind = "hls"
	KindDASH     SourceKind = "dash"
	KindProvider SourceKind = "provider"
)

type VideoSource struct {
	URL     string     `json:"url"`
	Kind    SourceKind `json:"kind"`
	PageURL string     `json:"pageUrl,omitempty"`
	Title   string     `json:"title,omitempty"`
	// Thumbnail is a picture address stated by the page. Only the user interface loads it.
	Thumbnail string `json:"thumbnail,omitempty"`
}

type VideoFormat struct {
	ID                string   `json:"id"`
	SourceID          string   `json:"sourceId"`
	Width             *int     `json:"width"`
	Height            *int     `json:"height"`
	FPS               *float64 `json:"fps"`
	Container         *string  `json:"container"`
	VideoCodec        *string  `json:"videoCodec"`
	AudioCodec        *string  `json:"audioCodec"`
	VideoBitrate      *int64   `json:"videoBitrate"`
	AudioBitrate      *int64   `json:"audioBitrate"`
	AudioLanguage     *string  `json:"audioLanguage"`
	DynamicRange      *string  `json:"dynamicRange"`
	HasVideo          bool     `json:"hasVideo"`
	HasAudio          bool     `json:"hasAudio"`
	RequiresMerge     bool     `json:"requiresMerge"`
	FileSize          *int64   `json:"fileSize"`
	EstimatedFileSize *int64   `json:"estimatedFileSize"`
	Protocol          string   `json:"protocol"`
	Available         bool     `json:"available"`
	// AudioFormatIDs lists audio formats this video can be merged with, default first.
	AudioFormatIDs []string `json:"audioFormatIds,omitempty"`
	// Containers lists the file types that work with every one of these sounds, the usual one first. "mp3" means a conversion.
	Containers []string `json:"containers,omitempty"`
}

type DownloadPlan struct {
	VideoFormatID    string  `json:"videoFormatId"`
	AudioFormatID    string  `json:"audioFormatId"`
	RequiresMerge    bool    `json:"requiresMerge"`
	OutputFormat     string  `json:"outputFormat"`
	Width            int     `json:"width"`
	Height           int     `json:"height"`
	FPS              float64 `json:"fps"`
	VideoCodec       string  `json:"videoCodec"`
	AudioCodec       string  `json:"audioCodec"`
	ExpectedVideo    bool    `json:"expectedVideo"`
	ExpectedAudio    bool    `json:"expectedAudio"`
	AudioLanguage    string  `json:"audioLanguage"`
	ExpectedDuration float64 `json:"expectedDuration"`
	MetadataUnknown  bool    `json:"metadataUnknown,omitempty"` // the source did not reveal its streams before download
	// Where each stream ends. The provider may state it, otherwise it is measured. 0 = same as ExpectedDuration.
	VideoDuration float64 `json:"videoDuration,omitempty"`
	AudioDuration float64 `json:"audioDuration,omitempty"`
	DurationSlack float64 `json:"durationSlack,omitempty"` // added to the tolerance when only a rounded length is known
	Convert       bool    `json:"convert,omitempty"`       // the sound is encoded again, as the user asked
	KeepOriginal  bool    `json:"keepOriginal,omitempty"`  // one complete file, saved without repackaging
	// Measured after the transfer: where each stream starts in the output. Not stored.
	Arranged               bool    `json:"-"`
	VideoStart, AudioStart float64 `json:"-"`
}

type JobState string

const (
	Pending     JobState = "PENDING"
	Extracting  JobState = "EXTRACTING"
	Queued      JobState = "QUEUED"
	Downloading JobState = "DOWNLOADING"
	Paused      JobState = "PAUSED"
	Merging     JobState = "MERGING"
	Verifying   JobState = "VERIFYING"
	Completed   JobState = "COMPLETED"
	Failed      JobState = "FAILED"
	Cancelled   JobState = "CANCELLED"
)

type Job struct {
	ID             string       `json:"id"`
	IdempotencyKey string       `json:"-"`
	Fingerprint    string       `json:"-"`
	Source         VideoSource  `json:"source"`
	FormatID       string       `json:"formatId"`
	AudioFormatID  string       `json:"audioFormatId"`
	Container      string       `json:"container"`
	State          JobState     `json:"state"`
	Attempts       int          `json:"attempts"`
	BytesDone      int64        `json:"bytesDone"`
	BytesTotal     int64        `json:"bytesTotal"` // 0 = unknown
	ErrorCode      string       `json:"errorCode,omitempty"`
	ErrorMessage   string       `json:"errorMessage,omitempty"`
	Retryable      bool         `json:"retryable"`
	Stage          string       `json:"stage,omitempty"`        // "video" or "audio" while DOWNLOADING
	Speed          int64        `json:"speed,omitempty"`        // bytes per second while DOWNLOADING
	PauseBlocked   bool         `json:"pauseBlocked,omitempty"` // the server cannot continue a partial file
	Dir            string       `json:"dir,omitempty"`          // download folder at the time of the request, empty = configured default
	Plan           DownloadPlan `json:"plan"`
	OutputPath     string       `json:"outputPath,omitempty"`
	OutputSize     int64        `json:"outputSize,omitempty"`
	OutputSHA256   string       `json:"outputSha256,omitempty"`
	CreatedAt      time.Time    `json:"createdAt"`
	UpdatedAt      time.Time    `json:"updatedAt"`
	Revision       int64        `json:"revision"`
}

// Error is a failure with a stable code that a user interface can act on.
type Error struct {
	Code      string
	Message   string
	Retryable bool
	Cause     error
}

func (e *Error) Error() string {
	if e.Cause != nil {
		return e.Code + ": " + e.Message + ": " + e.Cause.Error()
	}
	return e.Code + ": " + e.Message
}
func (e *Error) Unwrap() error { return e.Cause }

func Err(code, msg string) *Error { return &Error{Code: code, Message: msg} }
