package domain

import (
	"strings"
	"testing"
)

func TestTransitions(t *testing.T) {
	ok := [][2]JobState{{Pending, Queued}, {Queued, Extracting}, {Extracting, Downloading}, {Downloading, Merging}, {Downloading, Verifying},
		{Merging, Verifying}, {Verifying, Completed}, {Failed, Queued}, {Cancelled, Queued}, {Downloading, Paused}, {Extracting, Paused}, {Queued, Paused}, {Paused, Queued}, {Downloading, Queued}, {Merging, Failed}}
	for _, p := range ok {
		if !CanTransition(p[0], p[1]) {
			t.Errorf("%s -> %s must be allowed", p[0], p[1])
		}
	}
	bad := [][2]JobState{{Downloading, Completed}, {Merging, Completed}, {Queued, Completed}, {Failed, Completed}, {Completed, Queued}, {Completed, Failed},
		{Completed, Cancelled}, {Cancelled, Verifying}, {Cancelled, Completed}, {Pending, Downloading}, {Merging, Paused}, {Verifying, Paused}, {Paused, Downloading}, {Completed, Paused}}
	for _, p := range bad {
		if CanTransition(p[0], p[1]) {
			t.Errorf("%s -> %s must be rejected", p[0], p[1])
		}
	}
}

func TestSafeFileName(t *testing.T) {
	for in, want := range map[string]string{
		`..\..\Windows\evil`: `Windows evil`, "a/b:c*?\"<>|d": "a b c d", "CON": "_CON", "nul.txt": "_nul.txt", "  trailing. . ": "trailing",
		"": "video", "...": "video", "Tiêu đề phim": "Tiêu đề phim", "a\x00b\nc": "a b c", "abc\u202egpj.exe": "abcgpj.exe",
	} {
		if got := SafeFileName(in); got != want {
			t.Errorf("SafeFileName(%q) = %q, want %q", in, got, want)
		}
	}
	if n := len([]rune(SafeFileName(strings.Repeat("ế", 500)))); n > 120 {
		t.Errorf("name too long: %d", n)
	}
}
