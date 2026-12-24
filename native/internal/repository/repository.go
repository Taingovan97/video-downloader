// Package repository stores jobs in SQLite, the only authority for job state.
package repository

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"

	"streamcatch/internal/domain"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Repo struct{ db *sql.DB }

func Open(path string) (*Repo, error) {
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)&_pragma=busy_timeout(5000)&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	r := &Repo{db}
	if err := r.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return r, nil
}

func (r *Repo) Close() error { return r.db.Close() }

func (r *Repo) migrate() error {
	files, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	var v int
	if err := r.db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > len(files) {
		return fmt.Errorf("the database was created by a newer version (%d)", v)
	}
	for i := v; i < len(files); i++ {
		b, _ := migrations.ReadFile(files[i])
		if err := r.tx(func(tx *sql.Tx) error {
			if _, err := tx.Exec(string(b)); err != nil {
				return err
			}
			_, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", i+1))
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repo) tx(f func(*sql.Tx) error) error {
	tx, err := r.db.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	if err := f(tx); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}

// row carries the fields that the job's public JSON deliberately omits.
type row struct {
	domain.Job
	Key   string `json:"_key"`
	Print string `json:"_print"`
}

func scan(s interface{ Scan(...any) error }) (*domain.Job, error) {
	var data string
	if err := s.Scan(&data); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, domain.Err("JOB_NOT_FOUND", "This download no longer exists")
		}
		return nil, err
	}
	var x row
	if err := json.Unmarshal([]byte(data), &x); err != nil {
		return nil, err
	}
	x.Job.IdempotencyKey, x.Job.Fingerprint = x.Key, x.Print
	return &x.Job, nil
}

// next raises the revision that numbers all changes without gaps.
func next(tx *sql.Tx, revision *int64) error {
	return tx.QueryRow("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'revision' RETURNING CAST(value AS INTEGER)").Scan(revision)
}

func save(tx *sql.Tx, j *domain.Job, insert bool) error {
	if err := next(tx, &j.Revision); err != nil {
		return err
	}
	b, err := json.Marshal(row{*j, j.IdempotencyKey, j.Fingerprint})
	if err != nil {
		return err
	}
	if insert {
		_, err = tx.Exec("INSERT INTO jobs (id, idempotency_key, fingerprint, state, created_at, data) VALUES (?,?,?,?,?,?)", j.ID, j.IdempotencyKey, j.Fingerprint, j.State, j.CreatedAt.UnixNano(), string(b))
	} else {
		_, err = tx.Exec("UPDATE jobs SET state = ?, data = ? WHERE id = ?", j.State, string(b), j.ID)
	}
	return err
}

// Create stores a job, or returns the existing job with the same key and fingerprint.
func (r *Repo) Create(j *domain.Job) (out *domain.Job, created bool, err error) {
	err = r.tx(func(tx *sql.Tx) error {
		old, err := scan(tx.QueryRow("SELECT data FROM jobs WHERE idempotency_key = ?", j.IdempotencyKey))
		if err == nil {
			if old.Fingerprint != j.Fingerprint {
				return domain.Err("IDEMPOTENCY_CONFLICT", "This request identifier was already used for a different download")
			}
			out = old
			return nil
		}
		var d *domain.Error
		if !errors.As(err, &d) {
			return err
		}
		var n int
		if err := tx.QueryRow("SELECT COUNT(*) FROM removed WHERE idempotency_key = ?", j.IdempotencyKey).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return domain.Err("DOWNLOAD_REMOVED", "This download was removed from the list")
		}
		out, created = j, true
		return save(tx, j, true)
	})
	return
}

func (r *Repo) Update(id string, f func(*domain.Job) error) (j *domain.Job, err error) {
	err = r.tx(func(tx *sql.Tx) error {
		if j, err = scan(tx.QueryRow("SELECT data FROM jobs WHERE id = ?", id)); err != nil {
			return err
		}
		if err := f(j); err != nil {
			return err
		}
		return save(tx, j, false)
	})
	return
}

func (r *Repo) Get(id string) (*domain.Job, error) {
	return scan(r.db.QueryRow("SELECT data FROM jobs WHERE id = ?", id))
}

// List returns running jobs first, then waiting ones, then finished ones, each newest first, with the revision and total count of the same moment.
func (r *Repo) List(limit, offset int) (jobs []domain.Job, total int, revision int64, err error) {
	err = r.tx(func(tx *sql.Tx) error {
		if err := tx.QueryRow("SELECT CAST(value AS INTEGER), (SELECT COUNT(*) FROM jobs) FROM meta WHERE key = 'revision'").Scan(&revision, &total); err != nil {
			return err
		}
		rows, err := tx.Query("SELECT data FROM jobs ORDER BY CASE WHEN state IN ('COMPLETED','FAILED','CANCELLED') THEN 2 WHEN state IN ('QUEUED','PAUSED','PENDING') THEN 1 ELSE 0 END, created_at DESC, id LIMIT ? OFFSET ?", limit, offset)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			j, err := scan(rows)
			if err != nil {
				return err
			}
			jobs = append(jobs, *j)
		}
		return rows.Err()
	})
	return
}

// Remove deletes jobs in one revision and remembers their keys for 30 days, much longer than any client repeats a request.
func (r *Repo) Remove(ids []string, now time.Time) (revision int64, err error) {
	err = r.tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec("DELETE FROM removed WHERE removed_at < ?", now.AddDate(0, 0, -30).UnixNano()); err != nil {
			return err
		}
		for _, id := range ids {
			if _, err := tx.Exec("INSERT OR REPLACE INTO removed SELECT idempotency_key, ? FROM jobs WHERE id = ?", now.UnixNano(), id); err != nil {
				return err
			}
			if _, err := tx.Exec("DELETE FROM jobs WHERE id = ?", id); err != nil {
				return err
			}
		}
		return next(tx, &revision)
	})
	return
}

// InStates returns oldest first.
func (r *Repo) InStates(states ...domain.JobState) (jobs []domain.Job, err error) {
	for _, s := range states {
		rows, err := r.db.Query("SELECT data FROM jobs WHERE state = ? ORDER BY created_at", s)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			j, err := scan(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			jobs = append(jobs, *j)
		}
		rows.Close()
	}
	return
}

func (r *Repo) Meta(key string) (v string) {
	r.db.QueryRow("SELECT value FROM meta WHERE key = ?", key).Scan(&v)
	return
}
func (r *Repo) SetMeta(key, v string) error {
	_, err := r.db.Exec("INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, v)
	return err
}
