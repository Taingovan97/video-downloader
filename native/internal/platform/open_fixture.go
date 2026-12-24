//go:build testfixtures

package platform

import (
	"fmt"
	"os"
	"path/filepath"
)

// Open records what would be opened, so that tests start no programs on the desktop.
func Open(dataDir, path string, reveal bool) error {
	f, err := os.OpenFile(filepath.Join(dataDir, "opened.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	verb := "open"
	if reveal {
		verb = "reveal"
	}
	_, err = fmt.Fprintf(f, "%s %s\n", verb, path)
	return err
}
