// Command host is the Chrome Native Messaging endpoint. stdout carries protocol frames only.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"

	"streamcatch/internal/host"
	"streamcatch/internal/ipc"
)

// config is written next to the executable by scripts\install.ps1.
type config struct {
	AllowedOrigins []string `json:"allowedOrigins"`
	Pipe           string   `json:"pipe"`
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "host-config.json"))
	if err != nil {
		return fmt.Errorf("host-config.json is missing; run scripts\\install.ps1: %w", err)
	}
	var c config
	if err := json.Unmarshal(b, &c); err != nil {
		return err
	}
	if err := host.CheckOrigin(os.Args[1:], c.AllowedOrigins); err != nil {
		return err
	}
	if c.Pipe == "" {
		if c.Pipe, err = ipc.DefaultPipe(); err != nil {
			return err
		}
	}
	h := &host.Host{Dial: func(ctx context.Context) (net.Conn, error) { return ipc.Dial(ctx, c.Pipe) }}
	return h.Run(os.Stdin, os.Stdout)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "streamcatch-host:", err)
		os.Exit(1)
	}
}
