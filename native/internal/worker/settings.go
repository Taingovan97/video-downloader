package worker

import (
	"encoding/json"
	"log/slog"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/platform"
	"streamcatch/internal/protocol"
)

// settings can be changed by the user while the worker runs. The configuration file provides the first values.
type settings struct {
	DownloadDir   string `json:"downloadDir"`
	MaxConcurrent int    `json:"maxConcurrent"`
	MaxRetries    int    `json:"maxRetries"`
	SpeedLimit    int64  `json:"speedLimit"`  // bytes per second for all downloads together, 0 = unlimited
	HistoryDays   int    `json:"historyDays"` // finished entries older than this leave the list, 0 = never
}

const (
	settingsKey   = "settings"
	minSpeedLimit = 32 << 10
)

func (x settings) valid() bool {
	return x.MaxConcurrent >= 1 && x.MaxConcurrent <= 8 && x.MaxRetries >= 0 && x.MaxRetries <= 10 && (x.SpeedLimit == 0 || x.SpeedLimit >= minSpeedLimit) &&
		x.HistoryDays >= 0 && x.HistoryDays <= 3650
}

func (s *Service) loadSettings() {
	s.set = settings{DownloadDir: s.cfg.DownloadDir, MaxConcurrent: s.cfg.MaxConcurrent, MaxRetries: s.cfg.Policy.MaxRetries}
	if v := s.repo.Meta(settingsKey); v != "" {
		stored := s.set
		if err := json.Unmarshal([]byte(v), &stored); err != nil || !stored.valid() {
			slog.Warn("stored settings ignored", "error", err)
		} else {
			s.set = stored
		}
	}
	s.limit.Set(s.set.SpeedLimit)
}

func (s *Service) Settings() settings { s.mu.Lock(); defer s.mu.Unlock(); return s.set }

// ChangeSettings applies the given fields only. Running jobs keep their folder and number of retries.
func (s *Service) ChangeSettings(patch json.RawMessage) (settings, error) {
	var p struct {
		DownloadDir   *string `json:"downloadDir"`
		MaxConcurrent *int    `json:"maxConcurrent"`
		MaxRetries    *int    `json:"maxRetries"`
		SpeedLimit    *int64  `json:"speedLimit"`
		HistoryDays   *int    `json:"historyDays"`
	}
	if len(patch) == 0 || protocol.Strict(patch, &p) != nil {
		return settings{}, domain.Err("INVALID_MESSAGE", "Invalid UPDATE_SETTINGS payload")
	}
	dir := ""
	if p.DownloadDir != nil {
		var err error
		if dir, err = platform.LocalFolder(*p.DownloadDir); err != nil {
			return settings{}, &domain.Error{Code: "INVALID_SETTING", Message: "Enter the full path of a folder on this computer that can be written, for example D:\\Videos", Cause: err}
		}
	}
	s.mu.Lock()
	n := s.set
	if dir != "" {
		n.DownloadDir = dir
	}
	if p.MaxConcurrent != nil {
		n.MaxConcurrent = *p.MaxConcurrent
	}
	if p.MaxRetries != nil {
		n.MaxRetries = *p.MaxRetries
	}
	if p.SpeedLimit != nil {
		n.SpeedLimit = *p.SpeedLimit
	}
	if p.HistoryDays != nil {
		n.HistoryDays = *p.HistoryDays
	}
	if !n.valid() {
		s.mu.Unlock()
		return settings{}, domain.Err("INVALID_SETTING", "Allowed are 1 to 8 downloads at once, 0 to 10 retries, a speed limit of at least 32 KB/s or none, and up to 3650 days of history")
	}
	b, _ := json.Marshal(n)
	if err := s.repo.SetMeta(settingsKey, string(b)); err != nil {
		s.mu.Unlock()
		return settings{}, storageErr(err)
	}
	s.set = n
	s.limit.Set(n.SpeedLimit)
	s.mu.Unlock()
	if p.HistoryDays != nil {
		s.prune(time.Now())
	}
	s.schedule()
	return n, nil
}
