// Command fakeytdlp stands in for yt-dlp in the browser suites. Test tooling only.
package main

import (
	"os"

	"streamcatch/internal/testmedia"
)

func main() { os.Exit(testmedia.FakeYtDlp(os.Args[1:])) }
