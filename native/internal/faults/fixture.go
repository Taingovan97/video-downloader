//go:build testfixtures

// Package faults provides crash points for tests. In release builds it does nothing.
package faults

import "os"

// Hook lets in-process tests observe a point. Out of process, STREAMCATCH_CRASH_AT kills the worker there.
var Hook func(string)

func Point(name string) {
	if os.Getenv("STREAMCATCH_CRASH_AT") == name {
		os.Exit(99)
	}
	if Hook != nil {
		Hook(name)
	}
}
