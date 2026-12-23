// Command worker is the per-user download worker. It must be started independently of Chrome and of the host.
package main

import (
	"encoding/json"
	"flag"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"streamcatch/internal/downloader"
	"streamcatch/internal/ipc"
	"streamcatch/internal/worker"
)

// config is written next to the executable by scripts\install.ps1. Empty fields use per-user defaults.
type config struct {
	Pipe          string `json:"pipe"`
	DataDir       string `json:"dataDir"`
	DownloadDir   string `json:"downloadDir"`
	ToolsDir      string `json:"toolsDir"`
	Node          string `json:"node"`
	MaxConcurrent int    `json:"maxConcurrent"`
	MaxRetries    *int   `json:"maxRetries"`
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	dir := filepath.Dir(exe)
	path := flag.String("config", filepath.Join(dir, "worker-config.json"), "configuration file")
	flag.Parse()
	var c config
	if b, err := os.ReadFile(*path); err == nil {
		if err := json.Unmarshal(b, &c); err != nil {
			return err
		}
	}
	home, _ := os.UserHomeDir()
	local, _ := os.UserCacheDir()
	def := func(p *string, v string) {
		if *p == "" {
			*p = v
		}
	}
	def(&c.DataDir, filepath.Join(local, "StreamCatch", "data"))
	def(&c.DownloadDir, filepath.Join(home, "Downloads", "StreamCatch"))
	def(&c.ToolsDir, filepath.Join(dir, "tools"))
	if c.Node == "" {
		if p, err := exec.LookPath("node"); err == nil {
			c.Node, _ = filepath.Abs(p)
		}
	}
	if c.Pipe == "" {
		if c.Pipe, err = ipc.DefaultPipe(); err != nil {
			return err
		}
	}
	if c.MaxConcurrent < 1 || c.MaxConcurrent > 8 {
		c.MaxConcurrent = 2
	}
	retries := 4
	if c.MaxRetries != nil && *c.MaxRetries >= 0 && *c.MaxRetries <= 10 {
		retries = *c.MaxRetries
	}
	if err := os.MkdirAll(c.DataDir, 0o700); err != nil {
		return err
	}
	logPath := filepath.Join(c.DataDir, "worker.log")
	if st, err := os.Stat(logPath); err == nil && st.Size() > 5<<20 {
		os.Rename(logPath, logPath+".old")
	}
	if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		defer f.Close()
		slog.SetDefault(slog.New(slog.NewJSONHandler(f, nil)))
	}
	s, err := worker.New(worker.Config{DataDir: c.DataDir, DownloadDir: c.DownloadDir, MaxConcurrent: c.MaxConcurrent, Node: c.Node,
		FFmpeg: filepath.Join(c.ToolsDir, "ffmpeg.exe"), FFprobe: filepath.Join(c.ToolsDir, "ffprobe.exe"), YtDlp: filepath.Join(c.ToolsDir, "yt-dlp.exe"),
		Policy: downloader.Policy{MaxRetries: retries, Base: 500 * time.Millisecond, Max: 30 * time.Second}})
	if err != nil {
		return err
	}
	defer s.Close()
	l, err := ipc.Listen(c.Pipe)
	if err != nil {
		return err
	}
	slog.Info("worker started", "pid", os.Getpid(), "version", worker.Version)
	s.Listen(l, ipc.AdmitClient)
	return nil
}

func main() {
	if err := run(); err != nil {
		slog.Error("worker stopped", "error", err)
		println("streamcatch-worker:", err.Error())
		os.Exit(1)
	}
}
