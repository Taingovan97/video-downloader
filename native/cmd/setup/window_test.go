package main

import (
	"os"
	"runtime"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The clipboard belongs to a window station. The test uses one of its own, so the user's clipboard is not touched.
func TestCopyText(t *testing.T) {
	runtime.LockOSThread()
	const all = 0x37F
	station, _, err := user32.NewProc("CreateWindowStationW").Call(0, 0, all, 0)
	if station == 0 {
		t.Fatal(err)
	}
	old, _, _ := user32.NewProc("GetProcessWindowStation").Call()
	set := user32.NewProc("SetProcessWindowStation")
	if ok, _, err := set.Call(station); ok == 0 {
		t.Fatal(err)
	}
	defer set.Call(old)
	want := `C:\Tải về\extension`
	if !copyText(0, want) {
		t.Fatal("nothing was copied")
	}
	user32.NewProc("OpenClipboard").Call(0)
	defer user32.NewProc("CloseClipboard").Call()
	h, _, _ := user32.NewProc("GetClipboardData").Call(13)
	if h == 0 {
		t.Fatal("the clipboard is empty")
	}
	buf := make([]uint16, len(want)+1)
	kernel32.NewProc("RtlMoveMemory").Call(uintptr(unsafe.Pointer(&buf[0])), lockMemory(h), uintptr(2*len(windows.StringToUTF16(want))))
	if got := windows.UTF16ToString(buf); got != want {
		t.Errorf("got %q", got)
	}
}

func lockMemory(h uintptr) uintptr { at, _, _ := kernel32.NewProc("GlobalLock").Call(h); return at }

func TestChromeIsFound(t *testing.T) {
	exe, err := chromePath()
	if err != nil {
		t.Skip("Chrome is not installed here")
	}
	if _, err := os.Stat(exe); err != nil {
		t.Error(err)
	}
}
