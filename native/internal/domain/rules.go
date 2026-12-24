package domain

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
)

var transitions = map[JobState][]JobState{
	Pending:     {Queued, Cancelled, Failed},
	Queued:      {Extracting, Paused, Cancelled, Failed},
	Extracting:  {Downloading, Paused, Queued, Cancelled, Failed},
	Downloading: {Merging, Verifying, Paused, Queued, Cancelled, Failed},
	Paused:      {Queued, Cancelled},
	Merging:     {Verifying, Queued, Cancelled, Failed},
	Verifying:   {Completed, Queued, Cancelled, Failed},
	Failed:      {Queued, Cancelled},
	Cancelled:   {Queued},
}

// CanTransition is the only definition of the job lifecycle. Active states may return to QUEUED for crash recovery.
func CanTransition(from, to JobState) bool { return slices.Contains(transitions[from], to) }

var (
	reserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$`)
	spaces   = regexp.MustCompile(`\s+`)
)

// SafeFileName turns an untrusted title into a single Windows path component.
func SafeFileName(title string) string {
	s := strings.Map(func(r rune) rune {
		switch {
		case unicode.Is(unicode.Cf, r) || r == unicode.ReplacementChar:
			return -1
		case unicode.IsControl(r) || strings.ContainsRune(`<>:"/\|?*`, r):
			return ' '
		}
		return r
	}, title)
	s = strings.Trim(spaces.ReplaceAllString(s, " "), " .")
	if r := []rune(s); len(r) > 120 {
		s = strings.TrimRight(string(r[:120]), " .")
	}
	if s == "" {
		return "video"
	}
	if reserved.MatchString(s) {
		return "_" + s
	}
	return s
}
