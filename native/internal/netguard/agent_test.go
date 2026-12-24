//go:build testfixtures

package netguard

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Some sites refuse programs that do not say what they are (Wikimedia's policy, for example).
func TestRequestsNameTheProgram(t *testing.T) {
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.UserAgent())
		if r.URL.Path == "/a" {
			http.Redirect(w, r, "/b", 302)
		}
	}))
	defer srv.Close()
	res, err := NewClient().Get(srv.URL + "/a")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if len(seen) != 2 || !strings.HasPrefix(seen[0], "StreamCatch/") || seen[1] != seen[0] || strings.Contains(seen[0], "Mozilla") {
		t.Errorf("%q", seen)
	}
}
