// Package netguard provides the only HTTP client the worker may use for website-supplied URLs.
package netguard

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"streamcatch/internal/domain"
)

var blocked = func() (p []netip.Prefix) {
	for _, s := range []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24",
		"192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
		"::/96", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/32", "2001:db8::/32", "2002::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8"} {
		p = append(p, netip.MustParsePrefix(s))
	}
	return
}()

func refuse(msg string) error { return domain.Err("BLOCKED_DESTINATION", msg) }

// CheckIP refuses every address that is not public unicast.
func CheckIP(ip netip.Addr) error {
	ip = ip.Unmap().WithZone("")
	if loopbackAllowed && ip.IsLoopback() {
		return nil
	}
	for _, p := range blocked {
		if p.Contains(ip) {
			return refuse("The address is private, local or reserved")
		}
	}
	return nil
}

func CheckURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return refuse("Only plain http and https URLs are allowed")
	}
	// Resolvers may read hosts such as 2130706433, 0x7f000001 or 127.1 as addresses. No public name ends in a number.
	host := strings.TrimSuffix(u.Hostname(), ".")
	last := host[strings.LastIndexByte(host, '.')+1:]
	if _, err := netip.ParseAddr(host); err != nil && last != "" {
		if _, err := strconv.ParseUint(last, 0, 64); err == nil || strings.Trim(last, "0123456789") == "" {
			return refuse("Unusual numeric addresses are not allowed")
		}
	}
	return nil
}

// agent names the program honestly and says nothing about the user or the computer.
const agent = "StreamCatch/0.1 (Windows video downloader)"

type named struct{ http.RoundTripper }

func (n named) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("User-Agent", agent)
	return n.RoundTripper.RoundTrip(r)
}

// NewClient checks the resolved address of every connection, so DNS answers and redirects cannot bypass the rules.
func NewClient() *http.Client {
	d := &net.Dialer{Timeout: 15 * time.Second, ControlContext: func(_ context.Context, _, addr string, _ syscall.RawConn) error {
		ap, err := netip.ParseAddrPort(addr)
		if err != nil {
			return refuse("Unresolvable address")
		}
		return CheckIP(ap.Addr())
	}}
	return &http.Client{
		Transport: named{&http.Transport{Proxy: nil, DialContext: d.DialContext, DisableCompression: true, ForceAttemptHTTP2: true,
			ResponseHeaderTimeout: 30 * time.Second, TLSHandshakeTimeout: 15 * time.Second, IdleConnTimeout: 60 * time.Second, MaxIdleConnsPerHost: 4}},
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("too many redirects")
			}
			return CheckURL(r.URL.String())
		},
	}
}
