// Command setup is StreamCatch-Setup.exe. The release package stands behind the program in the same file (see package.ps1).
// It needs no administrator rights: everything is installed for the current user.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func main() {
	os.Exit(start())
}

func start() int {
	dir, err := os.UserCacheDir() // %LOCALAPPDATA%
	if err != nil {
		return 1
	}
	o := options{startup: true}
	quiet := flag.Bool("quiet", false, "install without a window; the exit code is 0 if everything works")
	noStartup := flag.Bool("no-startup", false, "do not start StreamCatch at sign-in")
	flag.StringVar(&o.dir, "InstallDir", filepath.Join(dir, "StreamCatch", "app"), "folder of the installation")
	passed := map[string]*string{}
	for _, n := range []string{"HostName", "Pipe", "DataDir", "DownloadDir"} {
		passed[n] = flag.String(n, "", "see install.ps1")
	}
	flag.Parse()
	o.startup = !*noStartup && (!o.updating() || o.startsAtSignIn())
	for n, v := range passed {
		if *v != "" {
			o.extra = append(o.extra, "-"+n, *v)
		}
	}
	logs := []io.Writer{}
	logPath := filepath.Join(os.TempDir(), "StreamCatch-Setup.log")
	if f, err := os.Create(logPath); err == nil {
		defer f.Close()
		logs = append(logs, f)
	}
	if *quiet {
		logs = append(logs, quietOutput{os.Stdout})
	}
	i := &installer{options: o, log: io.MultiWriter(logs...)}
	name, _ := windows.UTF16PtrFromString("StreamCatch-Setup")
	if _, err := windows.CreateMutex(nil, false, name); err == windows.ERROR_ALREADY_EXISTS {
		if *quiet {
			fmt.Fprintln(i.log, "Another StreamCatch installer is running.")
		} else {
			notice("The installer is already running.", "Continue in its window.")
		}
		return 1
	}
	if !*quiet {
		return window(i, logPath)
	}
	r := i.run(context.Background())
	if r.err != nil || len(r.problems) > 0 {
		return 1
	}
	return 0
}

// quietOutput ignores a missing console: a program with a window has one only if its caller redirects the output.
type quietOutput struct{ f *os.File }

func (q quietOutput) Write(p []byte) (int, error) { q.f.Write(p); return len(p), nil }
