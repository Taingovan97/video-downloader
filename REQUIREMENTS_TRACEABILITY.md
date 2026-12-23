# Requirements traceability

Feature states follow section 14 of the specification. Nothing is VERIFIED yet: phase 1 results are prototype evidence, and final certification happens in the phase shown.

| ID | Components | Tests | Phase 1 result | State | Certified in |
| --- | --- | --- | --- | --- | --- |
| CRITICAL-01 | `internal/extractor`, `src/detection`, `src/content` | QD-01 to QD-05 | QD-01 to QD-04 pass; QD-05 discovery only | IN_PROGRESS | 3 |
| CRITICAL-02 | `internal/media`, `internal/worker` | AV-01 to AV-04 | pass on fixtures | IN_PROGRESS | 3 |
| CRITICAL-03 | `src/content`, `src/background`, `src/detection` | BL-01 to BL-04 | pass on fixtures | IN_PROGRESS | 4 |
| CRITICAL-04 | `extractor/hls.go`, `extractor/dash.go`, `internal/downloader` | HL-01, DS-01, HD-02, HD-03 | pass on fixtures | IN_PROGRESS | 4 |
| CRITICAL-05 | `cmd/worker`, `cmd/host`, `internal/worker`, `internal/ipc`, `internal/host` | LC-01 to LC-08 | pass on Windows | IN_PROGRESS | 5 |
| AC-01 | content script | gates (all pages) | automatic button on fixtures | IN_PROGRESS | 2 |
| AC-02, AC-03 | extractor, overlay | QD-01, QD-02 | pass | IN_PROGRESS | 3 |
| AC-04 | media, worker | AV-02, AV-03 | pass | IN_PROGRESS | 3 |
| AC-05 | `matchPlayer` | BL-03 | pass | IN_PROGRESS | 2 |
| AC-06 | content script | only source replacement tested | partial | IN_PROGRESS | 2 |
| AC-07 | worker | LC-01 to LC-05 | pass | IN_PROGRESS | 5 |
| AC-08 | extractor, overlay | BL-04 | pass | IN_PROGRESS | 4 |
| AC-09 | host, native client, worker | AC-09, AV-04, host unit tests | worker and tools covered; missing-host message untested | IN_PROGRESS | 6 |
| AC-10 | `withoutChildren` | unit, QD-01 | pass | IN_PROGRESS | 2 |
| AC-11 | extractor | QD-03 | pass | IN_PROGRESS | 3 |
| AC-12 | downloader, worker | retry tests | pass; recovery UI minimal | IN_PROGRESS | 5 |

Commands and evidence paths: `VERIFICATION_REPORT.md`.
