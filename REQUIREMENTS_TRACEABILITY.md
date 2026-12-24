# Requirements traceability

Feature states follow section 14 of the specification. Phase 2 verified AC-01, AC-05, AC-06 and AC-10; phase 3 verified CRITICAL-01, CRITICAL-02, AC-02, AC-03, AC-04 and AC-11; phase 4 verified CRITICAL-03, CRITICAL-04 and AC-08; phase 5 verified CRITICAL-05, AC-07 and AC-12. "Fixtures" means local test media; "YouTube" means two real videos; "PeerTube" means one.

| ID | Components | Tests | Result so far | State | Certified in |
| --- | --- | --- | --- | --- | --- |
| CRITICAL-01 | `internal/extractor`, `src/providers`, `src/detection`, `src/content` | QD-01 to QD-05 | pass | VERIFIED (fixtures, YouTube) | 3 |
| CRITICAL-02 | `internal/media`, `internal/worker`, `extractor/ytdlp.go` | AV-01 to AV-04 | pass | VERIFIED (fixtures; AV-02 also on YouTube) | 3 |
| CRITICAL-03 | `src/content`, `src/background`, `src/detection` | BL-01 to BL-04 (gates, adaptive, live) | pass | VERIFIED (fixtures, PeerTube) | 4 |
| CRITICAL-04 | `extractor/hls.go`, `extractor/dash.go`, `media/timeline.go`, `internal/downloader` | HL-01, DS-01, HD-02, HD-03 (Go, gates, adaptive, live) | pass | VERIFIED (fixtures; HLS also PeerTube) | 4 |
| CRITICAL-05 | `cmd/worker`, `cmd/host`, `internal/worker`, `internal/ipc`, `internal/host` | LC-01 to LC-08 (lifecycle, recovery, installed, Go) | pass on Windows | VERIFIED (installed builds; LC-08 only with the fixture build; sign-in NOT_RUN) | 5 |
| AC-01 | `src/content`, `src/background` | detection AC-01, PERF-01 | pass | VERIFIED (fixtures) | 2 |
| AC-02, AC-03 | extractor, overlay | QD-01, QD-02 | pass | VERIFIED (fixtures) | 3 |
| AC-04 | media, worker | AV-02, AV-03 | pass | VERIFIED (fixtures, YouTube) | 3 |
| AC-05 | `detection/page.ts`, `src/popup` | unit, detection AC-05, gates BL-03 | pass | VERIFIED (fixtures) | 2 |
| AC-06 | `detection/page.ts`, `src/content`, `src/background` | unit, detection AC-06 | pass | VERIFIED (fixtures) | 2 |
| AC-07 | worker | LC-01 to LC-05 | pass | VERIFIED (fixtures, PeerTube) | 5 |
| AC-08 | extractor, overlay, popup | BL-04, provider AC-08 | pass | VERIFIED (fixtures) | 4 |
| AC-09 | host, native client, worker | AC-09, AV-04, host unit tests | worker and tools covered; missing-host message untested | IN_PROGRESS | 6 |
| AC-10 | `detection/page.ts`, `withoutChildren` | unit, detection AC-10, QD-01 | pass | VERIFIED (fixtures) | 2 |
| AC-11 | extractor | QD-03 | pass | VERIFIED (fixtures) | 3 |
| AC-12 | downloader, worker, `src/downloads` | retry tests, manager AC-12, LT-01 | pass | VERIFIED (fixtures) | 5 |

Commands and evidence paths: `VERIFICATION_REPORT.md`.
