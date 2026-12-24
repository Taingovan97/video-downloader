// Package worker owns jobs from acceptance to verified output. Clients can come and go without affecting it.
package worker

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"streamcatch/internal/domain"
	"streamcatch/internal/downloader"
	"streamcatch/internal/extractor"
	"streamcatch/internal/faults"
	"streamcatch/internal/media"
	"streamcatch/internal/netguard"
	"streamcatch/internal/platform"
	"streamcatch/internal/protocol"
	"streamcatch/internal/repository"
)

type Config struct {
	DataDir, DownloadDir         string
	FFmpeg, FFprobe, YtDlp, Node string
	Policy                       downloader.Policy
	MaxConcurrent                int
	FreeBytes                    func(dir string) (uint64, error)
}

type Service struct {
	cfg     Config
	repo    *repository.Repo
	reg     *extractor.Registry
	dl      *downloader.Downloader
	tools   media.Tools
	epoch   string
	release func()
	ctx     context.Context
	stop    context.CancelFunc
	wg      sync.WaitGroup

	mu     sync.Mutex // orders database writes and the events they cause
	active map[string]*running
	subs   map[*client]bool

	exMu    sync.Mutex
	cache   map[string]*extraction
	exSlots chan struct{}
}

type running struct {
	cancel     context.CancelCauseFunc
	publishing bool
}

type extraction struct {
	done    chan struct{}
	meta    *extractor.VideoMetadata
	err     error
	expires time.Time
}

var errCancelled = errors.New("cancelled by the user")

func newID() string { b := make([]byte, 12); rand.Read(b); return hex.EncodeToString(b) }

func New(c Config) (*Service, error) {
	if c.FreeBytes == nil {
		c.FreeBytes = platform.FreeBytes
	}
	for _, d := range []string{c.DataDir, c.DownloadDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	release, err := platform.Lock(c.DataDir)
	if err != nil {
		return nil, err
	}
	repo, err := repository.Open(filepath.Join(c.DataDir, "streamcatch.db"))
	if err != nil {
		release()
		return nil, err
	}
	s := &Service{cfg: c, repo: repo, release: release, epoch: newID(), tools: media.Tools{FFmpeg: c.FFmpeg, FFprobe: c.FFprobe},
		reg:    extractor.NewRegistry(extractor.Options{FFprobe: c.FFprobe, YtDlp: c.YtDlp, Node: c.Node}),
		dl:     &downloader.Downloader{Client: netguard.NewClient(), Policy: c.Policy},
		active: map[string]*running{}, subs: map[*client]bool{}, cache: map[string]*extraction{}, exSlots: make(chan struct{}, 4)}
	s.ctx, s.stop = context.WithCancel(context.Background())
	if err := s.recover(); err != nil {
		s.Close()
		return nil, err
	}
	s.schedule()
	return s, nil
}

// Close stops transfers but leaves their jobs in an active state, so the next start recovers them.
func (s *Service) Close() {
	s.stop()
	s.mu.Lock()
	for c := range s.subs {
		c.conn.Close()
	}
	s.mu.Unlock()
	s.wg.Wait()
	s.repo.Close()
	s.release()
}

// --- commands ---

func (s *Service) Submit(ctx context.Context, r protocol.StartDownload) (*domain.Job, error) {
	if err := netguard.CheckURL(r.Source.URL); err != nil {
		return nil, err
	}
	if _, ok := extractor.CanonicalProviderURL(r.Source.URL); !ok && extractor.IsProviderURL(r.Source.URL) {
		return nil, extractor.NotAVideo()
	}
	norm := r
	norm.IdempotencyKey = ""
	b, _ := json.Marshal(norm)
	sum := sha256.Sum256(b)
	if e := s.cached(r.Source.URL); e != nil {
		if _, err := e.Plan(r.FormatID, r.AudioFormatID, r.Container); err != nil {
			return nil, err
		}
	}
	now := time.Now().UTC()
	j := &domain.Job{ID: newID(), IdempotencyKey: r.IdempotencyKey, Fingerprint: hex.EncodeToString(sum[:]), FormatID: r.FormatID, AudioFormatID: r.AudioFormatID, Container: r.Container,
		Source: domain.VideoSource{URL: r.Source.URL, Kind: domain.SourceKind(r.Source.Kind), PageURL: r.Source.PageURL, Title: r.Source.Title}, State: domain.Queued, CreatedAt: now, UpdatedAt: now}
	s.mu.Lock()
	out, created, err := s.repo.Create(j)
	if created && err == nil {
		s.publishLocked("DOWNLOAD_STATUS_CHANGED", out)
	}
	s.mu.Unlock()
	if err != nil {
		return nil, storageErr(err)
	}
	if created {
		s.schedule()
	}
	return out, nil
}

func storageErr(err error) error {
	var d *domain.Error
	if errors.As(err, &d) {
		return err
	}
	return &domain.Error{Code: "STORAGE_ERROR", Message: "The job database cannot be used", Cause: err}
}

func (s *Service) Job(id string) (*domain.Job, error) { return s.repo.Get(id) }
func (s *Service) Jobs() ([]domain.Job, error)        { j, _, _, err := s.repo.List(1000, 0); return j, err }

var errState = domain.Err("INVALID_STATE", "This action is not possible in the current state")

func (s *Service) update(id, event string, f func(*domain.Job) error) (*domain.Job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.updateLocked(id, event, f)
}
func (s *Service) updateLocked(id, event string, f func(*domain.Job) error) (*domain.Job, error) {
	j, err := s.repo.Update(id, func(j *domain.Job) error { j.UpdatedAt = time.Now().UTC(); return f(j) })
	if err != nil {
		return nil, storageErr(err)
	}
	s.publishLocked(event, j)
	return j, nil
}
func to(state domain.JobState, f func(*domain.Job)) func(*domain.Job) error {
	return func(j *domain.Job) error {
		if !domain.CanTransition(j.State, state) {
			return errState
		}
		j.State = state
		if f != nil {
			f(j)
		}
		return nil
	}
}

const statusEvent = "DOWNLOAD_STATUS_CHANGED"

func (s *Service) Cancel(id string) (*domain.Job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.active[id]
	if r != nil && r.publishing {
		return nil, domain.Err("TOO_LATE", "The verified file is already being saved")
	}
	j, err := s.updateLocked(id, statusEvent, to(domain.Cancelled, nil))
	if err != nil {
		return nil, err
	}
	if r != nil {
		r.cancel(errCancelled) // the runner removes staging once its writers have stopped
	} else {
		os.RemoveAll(s.staging(id))
	}
	return j, nil
}

func (s *Service) Retry(id string) (*domain.Job, error) {
	j, err := s.update(id, statusEvent, to(domain.Queued, func(j *domain.Job) { j.ErrorCode, j.ErrorMessage, j.Retryable = "", "", false }))
	if err == nil {
		s.schedule()
	}
	return j, err
}

// --- extraction for menus ---

func (s *Service) cached(url string) *extractor.VideoMetadata {
	s.exMu.Lock()
	defer s.exMu.Unlock()
	if e := s.cache[url]; e != nil && e.err == nil && e.meta != nil && time.Now().Before(e.expires) {
		return e.meta
	}
	return nil
}

// Extract joins identical requests in flight and remembers success for a minute.
func (s *Service) Extract(ctx context.Context, src domain.VideoSource, refresh bool) (*extractor.VideoMetadata, error) {
	s.exMu.Lock()
	for u, e := range s.cache {
		if !e.expires.IsZero() && time.Now().After(e.expires) {
			delete(s.cache, u)
		}
	}
	e := s.cache[src.URL]
	if e == nil || refresh && !e.expires.IsZero() {
		e = &extraction{done: make(chan struct{})}
		s.cache[src.URL] = e
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			s.exSlots <- struct{}{}
			meta, err := s.reg.Extract(s.ctx, src)
			<-s.exSlots
			s.exMu.Lock()
			e.meta, e.err, e.expires = meta, err, time.Now().Add(time.Minute)
			if err != nil {
				e.expires = time.Now().Add(2 * time.Second)
			}
			s.exMu.Unlock()
			close(e.done)
		}()
	}
	s.exMu.Unlock()
	select {
	case <-e.done:
		return e.meta, e.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// --- queue ---

func (s *Service) schedule() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil || len(s.active) >= s.cfg.MaxConcurrent {
		return
	}
	queued, err := s.repo.InStates(domain.Queued)
	if err != nil {
		slog.Error("queue unavailable", "error", err)
		return
	}
	for _, j := range queued {
		if len(s.active) >= s.cfg.MaxConcurrent {
			return
		}
		if s.active[j.ID] != nil {
			continue
		}
		ctx, cancel := context.WithCancelCause(s.ctx)
		s.active[j.ID] = &running{cancel: cancel}
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			s.execute(ctx, j.ID)
			cancel(nil)
			s.mu.Lock()
			delete(s.active, j.ID)
			s.mu.Unlock()
			s.schedule()
		}()
	}
}

func (s *Service) staging(id string) string {
	return filepath.Join(s.cfg.DownloadDir, ".streamcatch", id)
}

func (s *Service) execute(ctx context.Context, id string) {
	err := s.run(ctx, id)
	switch {
	case err == nil:
		os.RemoveAll(s.staging(id))
	case errors.Is(context.Cause(ctx), errCancelled):
		os.RemoveAll(s.staging(id))
	case s.ctx.Err() != nil: // shutdown: recovered on next start
	default:
		var d *domain.Error
		if !errors.As(err, &d) {
			d = &domain.Error{Code: "INTERNAL_ERROR", Message: "The download failed unexpectedly", Retryable: true, Cause: err}
		}
		slog.Warn("job failed", "job", id, "code", d.Code)
		switch d.Code {
		case "VERIFICATION_FAILED", "MERGE_FAILED", "UNSUPPORTED_DISCONTINUITY", "UNSUPPORTED_TIMELINE":
			os.RemoveAll(s.staging(id)) // a retry must not reuse data that cannot become a good file
		}
		if _, err := s.update(id, statusEvent, to(domain.Failed, func(j *domain.Job) { j.ErrorCode, j.ErrorMessage, j.Retryable = d.Code, d.Message, d.Retryable })); err != nil && !errors.Is(err, errState) {
			slog.Error("failure not recorded", "job", id, "error", err)
		}
	}
}

func (s *Service) extractWithRetry(ctx context.Context, src domain.VideoSource) (*extractor.VideoMetadata, error) {
	for try := 0; ; try++ {
		m, err := s.reg.Extract(ctx, src)
		var d *domain.Error
		if err == nil || !errors.As(err, &d) || !d.Retryable || try >= s.cfg.Policy.MaxRetries {
			return m, err
		}
		select {
		case <-ctx.Done():
			return nil, context.Cause(ctx)
		case <-time.After(min(s.cfg.Policy.Base<<try, s.cfg.Policy.Max)):
		}
	}
}

func (s *Service) run(ctx context.Context, id string) error {
	j, err := s.update(id, statusEvent, to(domain.Extracting, func(j *domain.Job) { j.Attempts++ }))
	if err != nil {
		return err
	}
	dir := s.staging(id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return &domain.Error{Code: "STORAGE_ERROR", Message: "The download folder cannot be written", Cause: err}
	}
	meta, err := s.extractWithRetry(ctx, j.Source)
	if err != nil {
		return err
	}
	plan, err := meta.Plan(j.FormatID, j.AudioFormatID, j.Container)
	if err != nil {
		return err
	}
	if err := s.checkSpace(meta, plan); err != nil {
		return err
	}
	if _, err := s.update(id, statusEvent, to(domain.Downloading, func(j *domain.Job) {
		if j.Plan = *plan; meta.Kind == domain.KindProvider && meta.Title != "" {
			j.Source.Title = meta.Title // a page title carries the site's name and counters
		}
	})); err != nil {
		return err
	}

	var ids []string
	for _, f := range []string{plan.VideoFormatID, plan.AudioFormatID} {
		if f != "" {
			ids = append(ids, f)
		}
	}
	lanes := map[string][]media.Section{}
	var base, planned int64
	for _, fid := range ids {
		size := meta.Size(fid)
		if size == 0 {
			planned = 0
			break
		}
		planned += size
	}
	var last time.Time
	for _, fid := range ids {
		track, err := meta.Track(ctx, fid)
		if err != nil {
			return err
		}
		name := "video"
		if fid == plan.AudioFormatID {
			name = "audio"
		}
		for k := 0; k < track.Pieces(); k++ {
			path := filepath.Join(dir, name+".part")
			if track.Pieces() > 1 {
				path = filepath.Join(dir, fmt.Sprintf("%s-%04d.part", name, k))
			}
			lanes[name] = append(lanes[name], media.Section{Path: path, Timing: track.Timing(k)})
			var done int64
			err = s.dl.Fetch(ctx, downloader.Request{Track: track.Piece(k), Path: path,
				Refresh: func(ctx context.Context) (*extractor.Track, error) {
					m, err := s.extractWithRetry(ctx, j.Source)
					if err != nil {
						return nil, err
					}
					fresh, err := m.Track(ctx, fid)
					if err != nil {
						return nil, err
					}
					if fresh.Pieces() != track.Pieces() {
						return nil, domain.Err("RESELECT_REQUIRED", "The source changed while downloading. Choose a format again")
					}
					track = fresh // later sections use the new links as well
					return fresh.Piece(k), nil
				},
				Progress: func(n, total int64) {
					done = n
					if time.Since(last) < 500*time.Millisecond {
						return
					}
					last = time.Now()
					if len(ids) > 1 {
						total = planned
					}
					s.update(id, "DOWNLOAD_PROGRESS", func(j *domain.Job) error {
						if j.State != domain.Downloading {
							return errState
						}
						j.BytesDone, j.BytesTotal = base+n, total
						return nil
					})
				}})
			if err != nil {
				return err
			}
			if st, err := os.Stat(path); err == nil {
				done = st.Size()
			}
			base += done
		}
	}
	final := filepath.Join(dir, "video.part")
	if plan.VideoFormatID == "" {
		final = filepath.Join(dir, "audio.part")
	}
	setBytes := func(j *domain.Job) { j.BytesDone, j.BytesTotal = base, base }
	if !plan.KeepOriginal {
		if _, err := s.update(id, statusEvent, to(domain.Merging, setBytes)); err != nil {
			return err
		}
		final = filepath.Join(dir, "final."+plan.OutputFormat)
		layout, err := s.tools.Arrange(ctx, lanes["video"], lanes["audio"])
		if err != nil {
			return err
		}
		if err := layout.Apply(plan, lanes["video"], lanes["audio"]); err != nil {
			return err
		}
		if err := s.tools.Mux(ctx, layout, plan, final); err != nil {
			return err
		}
	}
	if _, err := s.update(id, statusEvent, to(domain.Verifying, setBytes)); err != nil {
		return err
	}
	if err := s.tools.Verify(ctx, final, plan); err != nil {
		return err
	}
	return s.publishFile(ctx, id, final, plan)
}

func (s *Service) checkSpace(m *extractor.VideoMetadata, p *domain.DownloadPlan) error {
	need := int64(16 << 20)
	for _, f := range m.Formats {
		if f.ID == p.VideoFormatID || f.ID == p.AudioFormatID {
			if f.FileSize != nil {
				need += *f.FileSize
			} else if f.EstimatedFileSize != nil {
				need += *f.EstimatedFileSize
			}
		}
	}
	if !p.KeepOriginal {
		need *= 2 // streams and combined file exist together until verification succeeds
	}
	free, err := s.cfg.FreeBytes(s.cfg.DownloadDir)
	if err == nil && free < uint64(need) {
		return domain.Err("STORAGE_FULL", fmt.Sprintf("About %d MB are needed in the download folder", need>>20))
	}
	return nil
}

// --- publication and recovery ---

func fileSHA(path string) (sum string, size int64, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	size, err = io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), size, err
}

func (s *Service) outputName(j *domain.Job, p *domain.DownloadPlan, n int) string {
	label := "audio"
	if p.ExpectedVideo && p.Width > 0 && p.Width < p.Height {
		label = fmt.Sprintf("%dx%d", p.Width, p.Height)
	} else if p.ExpectedVideo && p.Height > 0 {
		label = fmt.Sprintf("%dp", p.Height)
	} else if p.ExpectedVideo {
		label = "video"
	}
	if p.AudioLanguage != "" {
		label += " " + domain.SafeFileName(p.AudioLanguage)
	}
	if n > 0 {
		label += fmt.Sprintf(" (%d)", n+1)
	}
	return filepath.Join(s.cfg.DownloadDir, fmt.Sprintf("%s [%s].%s", domain.SafeFileName(j.Source.Title), label, p.OutputFormat))
}

// publishFile records the intended path and checksum before renaming, so a crash at any point can be reconciled.
func (s *Service) publishFile(ctx context.Context, id, staged string, p *domain.DownloadPlan) error {
	sum, size, err := fileSHA(staged)
	if err != nil {
		return &domain.Error{Code: "STORAGE_ERROR", Message: "The verified file cannot be read", Cause: err}
	}
	s.mu.Lock()
	if ctx.Err() != nil {
		s.mu.Unlock()
		return context.Cause(ctx)
	}
	s.active[id].publishing = true
	s.mu.Unlock()
	return s.moveIntoPlace(id, staged, p, sum, size)
}

func (s *Service) moveIntoPlace(id, staged string, p *domain.DownloadPlan, sum string, size int64) error {
	for n := range 10_000 {
		j, err := s.repo.Get(id)
		if err != nil {
			return err
		}
		target := s.outputName(j, p, n)
		if _, err := os.Lstat(target); err == nil {
			continue
		}
		if _, err := s.update(id, statusEvent, func(j *domain.Job) error { j.OutputPath, j.OutputSize, j.OutputSHA256 = target, size, sum; return nil }); err != nil {
			return err
		}
		faults.Point("before-publish")
		err = platform.MoveNew(staged, target)
		if platform.AlreadyExists(err) {
			continue
		}
		if err != nil {
			return &domain.Error{Code: "STORAGE_ERROR", Message: "The finished file could not be saved", Cause: err}
		}
		faults.Point("after-publish")
		_, err = s.update(id, statusEvent, to(domain.Completed, nil))
		return err
	}
	return domain.Err("STORAGE_ERROR", "Too many files with the same name")
}

func (s *Service) recover() error {
	jobs, err := s.repo.InStates(domain.Verifying, domain.Merging, domain.Downloading, domain.Extracting, domain.Pending)
	if err != nil {
		return err
	}
	for _, j := range jobs {
		if j.State == domain.Verifying && j.OutputSHA256 != "" {
			if s.matches(j.OutputPath, &j) {
				if _, err := s.update(j.ID, statusEvent, to(domain.Completed, nil)); err != nil {
					return err
				}
				os.RemoveAll(s.staging(j.ID))
				continue
			}
			names, _ := filepath.Glob(filepath.Join(s.staging(j.ID), "*.*"))
			done := false
			for _, f := range names {
				if !strings.HasSuffix(f, ".journal") && s.matches(f, &j) && s.moveIntoPlace(j.ID, f, &j.Plan, j.OutputSHA256, j.OutputSize) == nil {
					os.RemoveAll(s.staging(j.ID))
					done = true
					break
				}
			}
			if done {
				continue
			}
		}
		if _, err := s.update(j.ID, statusEvent, to(domain.Queued, func(j *domain.Job) { j.OutputPath, j.OutputSize, j.OutputSHA256 = "", 0, "" })); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) matches(path string, j *domain.Job) bool {
	st, err := os.Stat(path)
	if err != nil || st.Size() != j.OutputSize {
		return false
	}
	sum, _, err := fileSHA(path)
	return err == nil && sum == j.OutputSHA256
}
