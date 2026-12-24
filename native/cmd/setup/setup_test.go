package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// packed returns a program with a package behind it, in the way package.ps1 builds the installer.
func packed(t *testing.T, names ...string) string {
	t.Helper()
	var b bytes.Buffer
	b.WriteString("MZ this stands for the program")
	z := zip.NewWriter(&b)
	z.SetOffset(int64(b.Len()))
	for _, n := range names {
		w, err := z.CreateHeader(&zip.FileHeader{Name: n})
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte("content of " + n))
	}
	z.Close()
	f := filepath.Join(t.TempDir(), "setup.exe")
	if err := os.WriteFile(f, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestUnpackTakesThePackageBehindTheProgram(t *testing.T) {
	to := filepath.Join(t.TempDir(), "giải nén")
	// Windows PowerShell writes the names with backslashes.
	if err := unpack(packed(t, `StreamCatch-1\scripts\install.ps1`, "StreamCatch-1/README.md"), to); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{`scripts\install.ps1`, "README.md"} {
		if _, err := os.Stat(filepath.Join(to, f)); err != nil {
			t.Error(err)
		}
	}
}

func TestUnpackStaysInItsFolder(t *testing.T) {
	for _, n := range []string{`p\..\..\out.txt`, "p/../../out.txt", `p\C:\out.txt`, `p\a:b`} {
		dir := t.TempDir()
		if err := unpack(packed(t, n), filepath.Join(dir, "in")); err == nil {
			t.Errorf("%q was accepted", n)
		}
		if _, err := os.Stat(filepath.Join(dir, "out.txt")); err == nil {
			t.Errorf("%q left the folder", n)
		}
	}
}

func TestUnpackWithoutPackage(t *testing.T) {
	f := filepath.Join(t.TempDir(), "setup.exe")
	os.WriteFile(f, []byte("MZ only the program"), 0o600)
	if err := unpack(f, t.TempDir()); err == nil {
		t.Error("an incomplete installer was accepted")
	}
}

func TestCommandKeepsArgumentsAsText(t *testing.T) {
	got := command(`C:\it's\a.ps1`, "-InstallDir", `C:\Tải về; exit $x`)
	want := `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & 'C:\it''s\a.ps1' -InstallDir 'C:\Tải về; exit $x'; exit $LASTEXITCODE`
	if got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
}

func TestProblems(t *testing.T) {
	text := "OK       Windows: 10\r\nPROBLEM  Node.js: Install Node.js 24.\r\nINFO     Start: yes\r\nPROBLEM  node: Install it, then restart the worker.\r\nPROBLEM  Worker: It is not running.\r\n2 problem(s) found.\r\n"
	serious, node := problems(text)
	if !node || !reflect.DeepEqual(serious, []string{"Worker: It is not running."}) {
		t.Errorf("serious %q, node %v", serious, node)
	}
}
