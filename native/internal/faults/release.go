//go:build !testfixtures

// Package faults provides crash points for tests. In release builds it does nothing.
package faults

func Point(string) {}
