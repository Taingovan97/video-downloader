# Verification report

Run: 2026-12-24 01:45 +07:00 (18:45 UTC on 2026-12-23). Tree hash `7ca3ca646236123e` (computed by `tests/lib.mjs`; the project is not under version control). Environment as in `FEASIBILITY_REPORT.md`.
Command for every row: `scripts\test.ps1`. "Gates", "lifecycle", "recovery" and "release" refer to `docs/evidence/e2e-<name>.json`; "Go" to `go-fixture-build.log`; "unit" to `extension-unit.log`.

**Scope: phase 1 feasibility evidence on local fixtures.** Passing rows do not certify a gate. Editing this file or other documents does not change the tree hash.

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CRITICAL-01 | QD-01 | HLS and DASH at 480p, switch to 360p, refresh | 4 qualities, same IDs, no 1440p | As expected | gates | PASS | |
| CRITICAL-01 | QD-02 | Choose 1080p during 480p playback (HLS), 360p (DASH) | Same ID in worker, 1920x1080 file | As expected | gates | PASS | |
| CRITICAL-01 | QD-03 | Choose 360p; open a 720p-only file | 640x360; one 720p entry | As expected | gates | PASS | |
| CRITICAL-01 | QD-04 | 720p at 30/60 fps and VP9; links expiring after 40 uses | Exact variant; refresh to the same ID | As expected | gates, Go | PASS | Real CDNs may expire differently |
| CRITICAL-01 | QD-05 | List formats of one CC BY video on YouTube | Same heights as a direct yt-dlp listing | 144 to 2160, equal | release | PASS (discovery only) | Both sides use yt-dlp. Short and download NOT_RUN |
| CRITICAL-02 | AV-01 | Progressive MP4, extensionless MP4, audio-only | No merge, file byte-identical; correct tone | As expected | gates, Go | PASS | |
| CRITICAL-02 | AV-02 | Merge 1080p and 2160p with sound | Size, duration, sync, full decode | As expected | gates (1080p), Go (2160p) | PASS | 2160p not run through the browser |
| CRITICAL-02 | AV-03 | Choose Vietnamese (880 Hz) or English (440 Hz); silent source | Expected tone; silence disclosed | As expected | gates, Go | PASS | |
| CRITICAL-02 | AV-04 | Wrong container, missing ffmpeg, bad exit, corrupt input, full disk, cancel in merge | No published file, no COMPLETED | As expected | Go | PASS | Full disk was injected |
| CRITICAL-03 | BL-01 | Complete MP4 Blob | Browser save, tab dependency disclosed, no job | As expected | gates | PASS | |
| CRITICAL-03 | BL-02 | hls.js and dash.js players | Resolved; no blob address requested natively | As expected | gates | PASS | |
| CRITICAL-03 | BL-03 | Two players, replaced source, similar players | Separate menus; ambiguity shown in popup | As expected | gates | PASS | |
| CRITICAL-03 | BL-04 | Unresolvable stream; simulated protected stream | Clear message, no job | As expected | gates, unit | PASS | Protection simulated by manifest |
| CRITICAL-04 | HL-01, DS-01 | 102-segment HLS and DASH, nested BaseURL, timeline | One asset, four qualities, no segments | As expected | gates, Go | PASS | |
| CRITICAL-04 | HD-02 | 720p and 1080p from both protocols | Markers, 102 s, sound, decoding | As expected | gates, Go | PASS | HLS 720p in gates uses expiring links |
| CRITICAL-04 | HD-03 | Malformed manifests, 404, 503, 403, bad and empty segments, interruption | Retry only transient; reject incomplete | As expected | Go, gates | PASS | Gap inside valid segments not detected |
| CRITICAL-05 | LC-01 to LC-04 | Close popup, tab; kill service worker, host | Bytes advance; same PID, job, transfer | As expected | lifecycle | PASS | |
| CRITICAL-05 | LC-05 | Exit test Chrome fully, reopen | Bytes advance without Chrome; same job shown | 10 to 0 Chrome processes; completed in attempt 1 | lifecycle | PASS | User's own Chrome stayed open |
| CRITICAL-05 | LC-06 | Kill worker in transfer and in merge | Range resume; no orphan ffmpeg | As expected | recovery | PASS | Power loss not tested |
| CRITICAL-05 | LC-07 | 13 identical requests, one lost reply, one conflict | One job; conflict refused | As expected | recovery, Go | PASS | |
| CRITICAL-05 | LC-08 | Crash before and after the final rename | One valid file, COMPLETED | As expected | recovery | PASS | |
| Section 9 | SEC-01, SEC-02 | Release worker with local and private targets; artifact scan | Refused; no fixture hooks | As expected | release | PASS | |
| Section 16 | SETUP-01, SETUP-02 | Register and remove startup; uninstall | Reversible; downloads kept | As expected | recovery, all | PASS | Real sign-in NOT_RUN |
| Section 12 | RACE | `go test -race` | No races | No C compiler | none | BLOCKED | |

## Test-first evidence

`docs/evidence/red-*.txt` holds the failing runs recorded before implementation, including the regressions for bad segments, signed child playlists and numeric hosts.
Not test-first: the overlay, popup, scripts, repository and service worker wiring, which are covered by the browser suites written alongside them. The repository has no unit tests of its own;
the worker tests exercise it.
