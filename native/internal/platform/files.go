package platform

import (
	"errors"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// MoveNew renames a file on the same volume and fails if the target exists.
func MoveNew(from, to string) error {
	a, err := windows.UTF16PtrFromString(from)
	if err != nil {
		return err
	}
	b, err := windows.UTF16PtrFromString(to)
	if err != nil {
		return err
	}
	return windows.MoveFileEx(a, b, windows.MOVEFILE_WRITE_THROUGH)
}

func AlreadyExists(err error) bool {
	return errors.Is(err, windows.ERROR_ALREADY_EXISTS) || errors.Is(err, windows.ERROR_FILE_EXISTS)
}

func FreeBytes(dir string) (n uint64, err error) {
	p, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return 0, err
	}
	err = windows.GetDiskFreeSpaceEx(p, &n, nil, nil)
	return
}

// Lock takes an exclusive lock that Windows releases when the process ends for any reason.
func Lock(dir string) (release func(), err error) {
	f, err := os.OpenFile(filepath.Join(dir, "worker.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{}); err != nil {
		f.Close()
		return nil, errors.New("another worker already uses this data directory")
	}
	return func() { f.Close() }, nil
}

// LocalFolder creates a folder on a drive of this computer and checks that files can be written there.
func LocalFolder(dir string) (string, error) {
	dir = filepath.Clean(dir)
	if v := filepath.VolumeName(dir); !filepath.IsAbs(dir) || len(v) != 2 || v[1] != ':' {
		return "", errors.New("not a full path on a local drive")
	}
	root, err := windows.UTF16PtrFromString(dir[:3])
	if err != nil {
		return "", err
	}
	if t := windows.GetDriveType(root); t == windows.DRIVE_REMOTE || t == windows.DRIVE_NO_ROOT_DIR {
		return "", errors.New("not a local drive")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(dir, ".streamcatch-*")
	if err != nil {
		return "", err
	}
	f.Close()
	return dir, os.Remove(f.Name())
}
