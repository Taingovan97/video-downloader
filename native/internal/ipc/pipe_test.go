package ipc

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestPipeIsPrivateAndExclusive(t *testing.T) {
	name := fmt.Sprintf(`\\.\pipe\streamcatch-test-%d`, os.Getpid())
	l, err := Listen(name)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if second, err := Listen(name); err == nil {
		second.Close()
		t.Error("a second server could take over the pipe name")
	}
	admitted := make(chan error, 1)
	go func() {
		c, err := l.Accept()
		if err == nil {
			err = AdmitClient(c)
			c.Write([]byte("x"))
		}
		admitted <- err
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := Dial(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.Read(make([]byte, 1))
	if err := <-admitted; err != nil {
		t.Error(err)
	}
	sd, err := windows.GetSecurityInfo(windows.Handle(c.(interface{ Fd() uintptr }).Fd()), windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	sid, _ := currentSID()
	if s := sd.String(); strings.Count(s, "(") != 1 || !strings.Contains(s, sid) || !strings.HasPrefix(s, "D:P") {
		t.Errorf("unexpected access list %s", s)
	}
}

// A client that arrives after the name exists but before the first Accept must not hang.
func TestDialDuringServerStartup(t *testing.T) {
	name := fmt.Sprintf(`\\.\pipe\streamcatch-test-early-%d`, os.Getpid())
	l, err := Listen(name)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	const delay = 200 * time.Millisecond
	go func() {
		time.Sleep(delay)
		if c, err := l.Accept(); err == nil {
			c.Write([]byte("x"))
		}
	}()
	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := Dial(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.Read(make([]byte, 1))
	if d := time.Since(start); d < delay || d > delay+500*time.Millisecond {
		t.Errorf("connected after %v", d)
	}
}
