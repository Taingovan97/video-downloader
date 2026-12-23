package protocol

import (
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
)

func frame(n uint32, body string) []byte {
	return append(binary.LittleEndian.AppendUint32(nil, n), body...)
}

func TestFrameRoundTripWithOneByteReads(t *testing.T) {
	var buf bytes.Buffer
	for _, m := range []string{`{"a":1}`, `{"b":"é"}`} {
		if err := WriteFrame(&buf, []byte(m)); err != nil {
			t.Fatal(err)
		}
	}
	r := iotest.OneByteReader(&buf)
	for _, want := range []string{`{"a":1}`, `{"b":"é"}`} {
		got, err := ReadFrame(r)
		if err != nil || string(got) != want {
			t.Fatalf("got %q, %v", got, err)
		}
	}
	if _, err := ReadFrame(r); err != io.EOF {
		t.Fatalf("clean end must be io.EOF, got %v", err)
	}
}

func TestFrameRejectsInvalidInput(t *testing.T) {
	for name, in := range map[string][]byte{
		"oversized": frame(MaxMessage+1, "x"), "huge": frame(0xffffffff, "x"), "zero": frame(0, ""), "bad utf8": frame(2, "\xff\xfe"),
	} {
		if _, err := ReadFrame(bytes.NewReader(in)); err == nil {
			t.Errorf("%s: want a framing error, got %v", name, err)
		}
	}
	for name, in := range map[string][]byte{"short body": frame(10, "abc"), "short header": {1, 0}} {
		if _, err := ReadFrame(bytes.NewReader(in)); err != io.ErrUnexpectedEOF {
			t.Errorf("%s: want ErrUnexpectedEOF, got %v", name, err)
		}
	}
	var buf bytes.Buffer
	if err := WriteFrame(&buf, make([]byte, MaxMessage+1)); err == nil || buf.Len() != 0 {
		t.Error("oversized write must fail without output")
	}
}

// The same example files are validated against schema.json by the extension's tests.
func TestSharedContractExamples(t *testing.T) {
	files, _ := filepath.Glob("../../../shared/protocol/examples/*.json")
	if len(files) < 9 {
		t.Fatalf("found only %d examples", len(files))
	}
	for _, f := range files {
		b, _ := os.ReadFile(f)
		_, perr := ParseEnvelope(b)
		if valid := strings.HasPrefix(filepath.Base(f), "valid"); valid != (perr == nil) {
			t.Errorf("%s: error = %+v", filepath.Base(f), perr)
		}
	}
}
