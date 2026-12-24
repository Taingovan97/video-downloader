//go:build !testfixtures

package platform

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

// Open shows a file in its default program, or selects it in Explorer. The caller must have checked the path.
func Open(_, path string, reveal bool) error {
	if reveal {
		cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "explorer.exe"))
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + path + `"`} // a Windows path cannot contain quotes
		if err := cmd.Start(); err != nil {
			return err
		}
		return cmd.Process.Release()
	}
	verb, _ := windows.UTF16PtrFromString("open")
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, file, nil, nil, windows.SW_SHOWNORMAL)
}
