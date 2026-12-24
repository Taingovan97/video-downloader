package repository

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"streamcatch/internal/domain"
)

// A database of an earlier version keeps its jobs. Such jobs have no folder of their own and use the configured one.
func TestUpgradeKeepsJobs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path))
	if err != nil {
		t.Fatal(err)
	}
	first, _ := migrations.ReadFile("migrations/001_init.sql")
	for _, q := range []string{string(first), "PRAGMA user_version = 1", "UPDATE meta SET value = '7'",
		`INSERT INTO jobs VALUES ('a','old-key-1','p','FAILED',5,'{"id":"a","source":{"url":"https://x/v.mp4","kind":"direct"},"state":"FAILED","bytesDone":9,"createdAt":"2026-12-24T00:00:00Z","updatedAt":"2026-12-24T00:00:00Z","revision":7,"_key":"old-key-1","_print":"p"}')`} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	for range 2 { // opening again must not repeat a migration
		r, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		j, err := r.Get("a")
		if err != nil || j.State != domain.Failed || j.BytesDone != 9 || j.Dir != "" || j.IdempotencyKey != "old-key-1" {
			t.Fatalf("%+v %v", j, err)
		}
		r.Close()
	}
	r, _ := Open(path)
	defer r.Close()
	if rev, err := r.Remove([]string{"a"}, time.Now()); err != nil || rev != 8 {
		t.Error(rev, err)
	}
	if _, _, err := r.Create(&domain.Job{ID: "b", IdempotencyKey: "old-key-1", Fingerprint: "p"}); err == nil {
		t.Error("a removed download was created again")
	}
	r.Remove(nil, time.Now().AddDate(0, 0, 31)) // old keys are forgotten
	if _, created, err := r.Create(&domain.Job{ID: "b", IdempotencyKey: "old-key-1", Fingerprint: "p"}); err != nil || !created {
		t.Error(created, err)
	}
}
