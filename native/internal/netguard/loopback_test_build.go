//go:build testfixtures

package netguard

// Fixture builds may reach 127.0.0.1. Release builds never compile this file.
const loopbackAllowed = true
