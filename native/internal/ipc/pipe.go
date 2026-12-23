// Package ipc connects host and worker over a named pipe that only the current Windows user can open.
package ipc

import (
	"context"
	"errors"
	"net"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func userSID(process windows.Handle) (string, error) {
	var t windows.Token
	if err := windows.OpenProcessToken(process, windows.TOKEN_QUERY, &t); err != nil {
		return "", err
	}
	defer t.Close()
	u, err := t.GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String(), nil
}

func currentSID() (string, error) { return userSID(windows.CurrentProcess()) }

func DefaultPipe() (string, error) {
	sid, err := currentSID()
	return `\\.\pipe\streamcatch-` + sid, err
}

// Listen creates the pipe exclusively. go-winio rejects remote clients and fails if the name already exists.
func Listen(name string) (net.Listener, error) {
	sid, err := currentSID()
	if err != nil {
		return nil, err
	}
	return winio.ListenPipe(name, &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;" + sid + ")", InputBufferSize: 64 << 10, OutputBufferSize: 64 << 10})
}

// Dial connects and confirms that the server process belongs to the current user.
func Dial(ctx context.Context, name string) (net.Conn, error) {
	c, err := winio.DialPipeContext(ctx, name)
	if err != nil {
		return nil, err
	}
	if err := samePeer(c, windows.GetNamedPipeServerProcessId); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

// AdmitClient confirms that a connected client process belongs to the current user.
func AdmitClient(c net.Conn) error { return samePeer(c, windows.GetNamedPipeClientProcessId) }

func samePeer(c net.Conn, peer func(windows.Handle, *uint32) error) error {
	f, ok := c.(interface{ Fd() uintptr })
	if !ok {
		return errors.New("not a pipe connection")
	}
	var pid uint32
	if err := peer(windows.Handle(f.Fd()), &pid); err != nil {
		return err
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	theirs, err := userSID(h)
	if err != nil {
		return err
	}
	if ours, err := currentSID(); err != nil || ours != theirs {
		return errors.New("the pipe peer belongs to another user")
	}
	return nil
}
