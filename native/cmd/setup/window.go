package main

import (
	"context"
	"encoding/binary"
	"errors"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	taskDialog  = windows.NewLazySystemDLL("comctl32.dll").NewProc("TaskDialogIndirect")
	user32      = windows.NewLazySystemDLL("user32.dll")
	sendMessage = user32.NewProc("SendMessageW")
	kernel32    = windows.NewLazySystemDLL("kernel32.dll")
)

const (
	btnCancel = 2 // Windows' own number for Cancel, Esc and the X of the window
	btnClose  = 8
	btnGo     = 100 + iota
	btnChrome
	btnFolder

	commonCancel, commonClose                                                = 0x08, 0x20
	flagCancel, flagLinks, flagMarquee, flagTimer, flagChecked, flagMinimize = 0x8, 0x10, 0x400, 0x800, 0x100, 0x8000
	noteCreated, noteNavigated, noteButton, noteTimer, noteCheckbox          = 0, 1, 2, 4, 8
	msgNavigate, msgMarquee, msgText, msgEnable                              = 0x400 + 101, 0x400 + 107, 0x400 + 114, 0x400 + 111
	msgFooter                                                                = 2 // which text msgText changes; 0 is the main one
	iconError, iconWarning                                                   = 0xFFFE, 0xFFFF
)

type button struct {
	id   int32
	text string
}

// page is one state of the window: Windows' own task dialog, which screen readers and the keyboard can use.
type page struct {
	title, text, check, footer string
	buttons                    []button
	common, flags              uint32
	icon                       uintptr
	keep                       []any // memory that Windows reads
}

func (p *page) str(s string) uint64 {
	if s == "" {
		return 0
	}
	u := windows.StringToUTF16Ptr(s)
	p.keep = append(p.keep, u)
	return uint64(uintptr(unsafe.Pointer(u)))
}

// config builds a TASKDIALOGCONFIG. The structure has no gaps between its fields, unlike a Go struct.
func (p *page) config(callback uintptr) uintptr {
	le := binary.LittleEndian
	var bs []byte
	for _, b := range p.buttons {
		bs = le.AppendUint32(bs, uint32(b.id))
		bs = le.AppendUint64(bs, p.str(b.text))
	}
	c := make([]byte, 0, 160)
	u32 := func(v uint32) { c = le.AppendUint32(c, v) }
	ptr := func(v uint64) { c = le.AppendUint64(c, v) }
	var instance windows.Handle
	windows.GetModuleHandleEx(0, nil, &instance)
	u32(160)
	ptr(0)
	ptr(uint64(instance))
	u32(p.flags | flagTimer | flagMinimize)
	u32(p.common)
	ptr(p.str("StreamCatch Setup"))
	if p.icon != 0 {
		ptr(uint64(p.icon))
	} else {
		ptr(p.str("APP")) // the icon of winres.json
	}
	ptr(p.str(p.title))
	ptr(p.str(p.text))
	u32(uint32(len(p.buttons)))
	if bs != nil {
		p.keep = append(p.keep, bs)
		ptr(uint64(uintptr(unsafe.Pointer(&bs[0]))))
	} else {
		ptr(0)
	}
	u32(0) // the first button is the default
	u32(0)
	ptr(0)
	u32(0)
	ptr(p.str(p.check))
	ptr(0)
	ptr(0)
	ptr(0)
	ptr(0)
	ptr(p.str(p.footer))
	ptr(uint64(callback))
	ptr(0)
	u32(0)
	p.keep = append(p.keep, c)
	return uintptr(unsafe.Pointer(&c[0]))
}

func notice(title, text string) {
	runtime.LockOSThread()
	p := page{title: title, text: text, common: commonClose, flags: flagCancel}
	taskDialog.Call(p.config(0), 0, 0, 0)
	runtime.KeepAlive(p.keep)
}

func window(i *installer, logPath string) int {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	update := i.updating()
	first := &page{title: "Install StreamCatch", check: "&Start StreamCatch when I sign in to Windows", common: commonCancel, flags: flagCancel,
		text:    "StreamCatch downloads videos that you are allowed to save, from the page you are watching.\n\nThe installer also downloads ffmpeg and yt-dlp from their publishers. Administrator rights are not needed.",
		buttons: []button{{btnGo, "&Install"}}}
	if i.startup {
		first.flags |= flagChecked
	}
	if update {
		first.title, first.buttons[0].text = "Update StreamCatch", "&Update"
		first.text = "StreamCatch is installed already. Your history, settings and downloads stay as they are. A running download continues after the update."
	}
	working := &page{title: map[bool]string{false: "Installing StreamCatch", true: "Updating StreamCatch"}[update], text: "Unpacking…", common: commonCancel, flags: flagCancel | flagMarquee}
	var last *page // kept until the window closes
	var done chan result
	exit, running, locked := 1, false, false
	var callback uintptr
	callback = windows.NewCallback(func(hwnd windows.HWND, note uint32, w, _, _ uintptr) uintptr {
		send := func(msg uint32, w, l uintptr) { sendMessage.Call(uintptr(hwnd), uintptr(msg), w, l) }
		show := func(where uintptr, s string) {
			u := windows.StringToUTF16Ptr(s)
			send(msgText, where, uintptr(unsafe.Pointer(u)))
			runtime.KeepAlive(u)
		}
		copied := func(s string) {
			if copyText(hwnd, s) {
				show(msgFooter, "Copied: "+s)
			} else {
				show(msgFooter, "Another program holds the clipboard. Type this instead: "+s)
			}
		}
		switch note {
		case noteNavigated:
			if running {
				send(msgMarquee, 1, 0)
			}
		case noteCheckbox:
			i.startup = w != 0
		case noteTimer:
			if !running {
				return 0
			}
			if s, _ := i.status.Load().(string); s != "" {
				show(0, s)
			}
			if i.final.Load() && !locked {
				locked = true
				send(msgEnable, btnCancel, 0)
			}
			select {
			case r := <-done:
				running = false
				if errors.Is(r.err, context.Canceled) {
					r.err = errors.New("The installation was cancelled. Nothing was changed.")
				}
				if r.err == nil && len(r.problems) == 0 {
					exit = 0
				}
				last = finished(r, update, filepath.Join(i.dir, "extension"), logPath)
				send(msgNavigate, 0, last.config(callback))
			default:
			}
		case noteButton:
			switch w {
			case btnGo:
				running, done = true, make(chan result, 1)
				go func() { done <- i.run(ctx) }()
				send(msgNavigate, 0, working.config(callback))
				return 1
			case btnChrome:
				copied("chrome://extensions")
				if err := openChrome(); err != nil {
					notice("Chrome could not be opened.", err.Error())
				}
				return 1
			case btnFolder:
				copied(filepath.Join(i.dir, "extension"))
				return 1
			case btnCancel, btnClose:
				if running {
					cancel() // the window closes when the work has stopped, so nothing is left behind
					if !i.final.Load() {
						i.status.Store("Stopping…")
					}
					return 1
				}
			}
		}
		return 0
	})
	var checked int32 // Windows disables the checkbox unless it can report the final state
	hr, _, _ := taskDialog.Call(first.config(callback), 0, 0, uintptr(unsafe.Pointer(&checked)))
	runtime.KeepAlive([]*page{first, working, last})
	runtime.KeepAlive(&checked)
	if hr != 0 {
		return 1
	}
	return exit
}

// finished is the last page. Chrome accepts an extension from a folder only from the user's own hand, so it explains how.
func finished(r result, update bool, extension, logPath string) *page {
	if r.err != nil {
		return &page{title: "StreamCatch was not installed", text: r.err.Error(), footer: "Details: " + logPath, icon: iconError, common: commonClose, flags: flagCancel}
	}
	p := &page{common: commonClose, flags: flagCancel | flagLinks, footer: "Folder of the extension: " + extension, buttons: []button{
		{btnChrome, "&Open Chrome\nThe address chrome://extensions is copied. Press Ctrl+V, then Enter."},
		{btnFolder, "Copy the &folder of the extension\nChoose Load unpacked, press Ctrl+V, then Select Folder."},
	}}
	p.title = "One step is left, in Chrome"
	p.text = "1. Open Chrome with the first button and go to the extensions page.\n2. Turn on Developer mode, at the top right.\n3. Copy the folder with the second button, choose Load unpacked in Chrome and paste it."
	if update {
		p.title = "StreamCatch was updated"
		p.text = "Open the extensions page in Chrome and press the reload button of StreamCatch.\n\nIf StreamCatch is not listed there: turn on Developer mode, choose Load unpacked and paste the folder of the extension."
	}
	if r.noNode {
		p.text += "\n\nFor YouTube, also install Node.js 24 from nodejs.org. Other sites work without it."
	}
	if len(r.problems) > 0 {
		p.icon, p.title = iconWarning, "StreamCatch is installed, but something needs attention"
		p.text = strings.Join(r.problems, "\n") + "\n\n" + p.text
		p.text += "\n\nDetails: " + logPath
	}
	return p
}

func chromePath() (string, error) {
	for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
		k, err := registry.OpenKey(root, `SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe`, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		exe, _, err := k.GetStringValue("")
		k.Close()
		if err == nil && filepath.IsAbs(exe) {
			return exe, nil
		}
	}
	return "", errors.New("Install Google Chrome 127 or newer, then open chrome://extensions in it.")
}

// openChrome opens an empty tab: Chrome does not show its own pages if another program asks for them.
func openChrome() error {
	exe, err := chromePath()
	if err != nil {
		return err
	}
	return exec.Command(exe, "--new-window", "chrome://extensions").Start()
}

// copyText puts text on the clipboard, unless another program holds it.
func copyText(hwnd windows.HWND, text string) bool {
	u, err := windows.UTF16FromString(text)
	if err != nil {
		return false
	}
	if ok, _, _ := user32.NewProc("OpenClipboard").Call(uintptr(hwnd)); ok == 0 {
		return false
	}
	defer user32.NewProc("CloseClipboard").Call()
	user32.NewProc("EmptyClipboard").Call()
	h, _, _ := kernel32.NewProc("GlobalAlloc").Call(2, uintptr(len(u)*2)) // movable
	at, _, _ := kernel32.NewProc("GlobalLock").Call(h)
	if at == 0 {
		return false
	}
	kernel32.NewProc("RtlMoveMemory").Call(at, uintptr(unsafe.Pointer(&u[0])), uintptr(len(u)*2))
	kernel32.NewProc("GlobalUnlock").Call(h)
	ok, _, _ := user32.NewProc("SetClipboardData").Call(13, h) // Unicode text; Windows owns the memory now
	return ok != 0
}
