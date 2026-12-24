package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"streamcatch/internal/platform"
)

// unpack extracts the package that stands behind the program in the file exe. The package has one top folder, which is left out.
func unpack(exe, to string) error {
	z, err := zip.OpenReader(exe)
	if err != nil {
		return fmt.Errorf("the installer is incomplete; download it again (%w)", err)
	}
	defer z.Close()
	for _, f := range z.File {
		_, name, ok := strings.Cut(strings.ReplaceAll(f.Name, `\`, "/"), "/")
		if !ok || name == "" || strings.HasSuffix(name, "/") {
			continue
		}
		// A colon would name another drive or a hidden stream of a file.
		if !filepath.IsLocal(filepath.FromSlash(name)) || strings.Contains(name, ":") {
			return fmt.Errorf("the installer contains an invalid name: %q", f.Name)
		}
		if err := extract(f, filepath.Join(to, filepath.FromSlash(name))); err != nil {
			return err
		}
	}
	return nil
}

func extract(f *zip.File, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
		return err
	}
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	w, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, r) // also checks the checksum of the entry
	return errors.Join(err, w.Close())
}

var paramName = regexp.MustCompile(`^-[A-Za-z]+$`)

// command returns PowerShell text that runs a script. Everything but parameter names is passed as literal text.
func command(script string, args ...string) string {
	quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	s := "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & " + quote(script)
	for _, a := range args {
		if !paramName.MatchString(a) {
			a = quote(a)
		}
		s += " " + a
	}
	return s + "; exit $LASTEXITCODE"
}

// problems reads the output of doctor.ps1. A missing Node.js stops only YouTube, so it is told apart.
func problems(text string) (serious []string, node bool) {
	for _, l := range strings.Split(text, "\n") {
		p, ok := strings.CutPrefix(strings.TrimSpace(l), "PROBLEM")
		if p = strings.TrimSpace(p); !ok {
			continue
		}
		if strings.HasPrefix(strings.ToLower(p), "node") {
			node = true
			continue
		}
		serious = append(serious, p)
	}
	return serious, node
}

// options are the parameters of install.ps1 that the installer passes on.
type options struct {
	dir     string
	startup bool
	extra   []string
}

func (o options) updating() bool {
	_, err := os.Stat(filepath.Join(o.dir, "install.json"))
	return err == nil
}

// startsAtSignIn tells what an existing installation does, so that an update does not change the user's choice.
func (o options) startsAtSignIn() bool {
	b, err := os.ReadFile(filepath.Join(o.dir, "install.json"))
	var c struct{ HostName string }
	if err != nil || json.Unmarshal(b, &c) != nil {
		return false
	}
	k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Run`, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	_, _, err = k.GetStringValue(c.HostName)
	return err == nil
}

// installer runs the same scripts that the package offers, so there is one way of installing.
type installer struct {
	options
	log    io.Writer
	status atomic.Value // string, for the window
	final  atomic.Bool  // files of the installation are being changed, so stopping is no longer possible
}

type result struct {
	problems []string
	noNode   bool
	err      error
}

func (i *installer) say(s string) {
	i.status.Store(s)
	fmt.Fprintln(i.log, s)
}

func (i *installer) run(ctx context.Context) (r result) {
	defer func() {
		if r.err != nil {
			fmt.Fprintln(i.log, "Error:", r.err)
		}
	}()
	i.say("Unpacking…")
	exe, err := os.Executable()
	if err != nil {
		return result{err: err}
	}
	tmp, err := os.MkdirTemp("", "StreamCatch-Setup-")
	if err != nil {
		return result{err: err}
	}
	defer remove(tmp)
	if err := unpack(exe, tmp); err != nil {
		return result{err: err}
	}
	i.say("Preparing ffmpeg and yt-dlp…")
	watch, stop := context.WithCancel(ctx)
	go i.progress(watch, filepath.Join(tmp, "tools"))
	_, err = i.script(ctx, filepath.Join(tmp, "scripts", "setup-tools.ps1"), "-From", filepath.Join(i.dir, "tools"))
	stop()
	if err != nil {
		return result{err: fmt.Errorf("ffmpeg and yt-dlp could not be downloaded. Check the internet connection and try again.\n\n%w", err)}
	}
	if ctx.Err() != nil {
		return result{err: ctx.Err()}
	}
	i.final.Store(true)
	i.say("Installing…")
	args := append([]string{"-InstallDir", i.dir}, i.extra...)
	if i.startup {
		args = append(args, "-RegisterStartup")
	}
	if _, err := i.script(context.Background(), filepath.Join(tmp, "scripts", "install.ps1"), args...); err != nil {
		return result{err: err}
	}
	if !i.startup { // install.ps1 keeps the entry of an earlier installation
		if _, err := i.script(context.Background(), filepath.Join(i.dir, "scripts", "worker.ps1"), "-Action", "Unregister", "-InstallDir", i.dir); err != nil {
			return result{err: err}
		}
	}
	i.say("Checking the installation…")
	text, err := i.script(context.Background(), filepath.Join(i.dir, "scripts", "doctor.ps1"), "-InstallDir", i.dir)
	r.problems, r.noNode = problems(text)
	if err != nil && len(r.problems) == 0 && !r.noNode {
		r.err = err
	}
	return r
}

// progress shows the size of the running download.
func (i *installer) progress(ctx context.Context, tools string) {
	for t := time.NewTicker(300 * time.Millisecond); ; {
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
			for name, what := range map[string]string{"yt-dlp.exe.part": "yt-dlp", "ffmpeg.zip.part": "ffmpeg"} {
				if s, err := os.Stat(filepath.Join(tools, name)); err == nil && ctx.Err() == nil {
					i.status.Store(fmt.Sprintf("Downloading %s: %d MB…", what, s.Size()>>20))
				}
			}
		}
	}
}

// script runs a PowerShell script without a window and returns its output. The error holds what the script reported.
func (i *installer) script(ctx context.Context, file string, args ...string) (string, error) {
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		return "", err
	}
	var out, bad bytes.Buffer
	cmd := exec.CommandContext(ctx, filepath.Join(sys, `WindowsPowerShell\v1.0\powershell.exe`), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command(file, args...))
	cmd.Dir = filepath.Dir(file)
	cmd.Stdout, cmd.Stderr = &out, &bad
	err = platform.Run(ctx, cmd)
	fmt.Fprintf(i.log, "%s%s", out.String(), bad.String())
	if ctx.Err() != nil {
		return out.String(), ctx.Err()
	}
	if err != nil {
		if s := message(bad.String()); s != "" {
			err = errors.New(s)
		}
	}
	return out.String(), err
}

// message returns the text of a PowerShell error without the position in the script.
func message(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	if at := strings.Index(s, "\nAt "); at >= 0 {
		s = s[:at]
	}
	return strings.TrimSpace(strings.ReplaceAll(s, "\n", ""))
}

// remove deletes the unpacked files. A virus scan can hold a new program for a moment.
func remove(dir string) {
	for try := 0; try < 25 && os.RemoveAll(dir) != nil; try++ {
		time.Sleep(200 * time.Millisecond)
	}
}
