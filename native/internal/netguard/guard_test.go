package netguard

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestCheckIP(t *testing.T) {
	for _, s := range []string{"10.0.0.1", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
		"::", "fe80::1", "fc00::1", "ff02::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "198.18.0.1", "192.0.0.8", "240.0.0.1", "2002:0a00:0001::"} {
		if CheckIP(netip.MustParseAddr(s)) == nil {
			t.Errorf("%s must be blocked", s)
		}
	}
	for _, s := range []string{"1.1.1.1", "142.250.72.14", "2606:4700:4700::1111"} {
		if err := CheckIP(netip.MustParseAddr(s)); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
}

func TestCheckURL(t *testing.T) {
	for _, s := range []string{"file:///c:/x", "blob:https://a/1", "ftp://a/x", `\\server\share\x`, "data:text/plain,x", "https://user:pw@host/x", "http://", "javascript:1", "http://2130706433/x", "http://0x7f000001/", "http://0177.0.0.1/", "http://127.1/"} {
		if CheckURL(s) == nil {
			t.Errorf("%s must be rejected", s)
		}
	}
	for _, s := range []string{"https://cdn.example/v?id=1", "https://1.1.1.1/x", "https://[2606:4700:4700::1111]/x", "https://4.cdn9.example/x"} {
		if err := CheckURL(s); err != nil {
			t.Error(s, err)
		}
	}
	if err := CheckURL("https://cdn.example/v?id=1"); err != nil {
		t.Error(err)
	}
}

func TestLoopbackFollowsBuildTag(t *testing.T) {
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hits++ }))
	defer srv.Close()
	res, err := NewClient().Get(srv.URL)
	if err == nil {
		res.Body.Close()
	}
	if loopbackAllowed != (err == nil) || loopbackAllowed != (hits == 1) {
		t.Fatalf("loopbackAllowed=%v err=%v hits=%d", loopbackAllowed, err, hits)
	}
}
