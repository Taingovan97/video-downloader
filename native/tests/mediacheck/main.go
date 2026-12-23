// Command mediacheck prints an independent JSON report about a downloaded file. Test tooling only.
package main

import (
	"fmt"
	"os"

	"streamcatch/internal/testmedia"
)

func main() {
	r, err := testmedia.Inspect(os.Args[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(r)
}
