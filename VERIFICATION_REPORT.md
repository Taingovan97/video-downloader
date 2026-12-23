# Verification report

Run: 2026-12-24 02:31 +07:00 (19:31 UTC on 2026-12-23), after phase 2. Source tree hash `4e7b40f5b975dbdc`, computed by `tests/lib.mjs` over working-copy bytes, so a checkout with other line endings gives another value.
Windows 11 Pro 10.0.26100, Chrome 159.0.8154.113, Go 1.25.5, Node 24.6.0, ffmpeg 9.1, yt-dlp 2026.12.12.
Command for every row: `scripts\test.ps1`. "Gates", "detection", "lifecycle", "recovery" and "release" refer to `docs/evidence/e2e-<name>.json`; "Go" to `go-fixture-build.log`; "unit" to `extension-unit.log`.

| Part | Result |
| --- | --- |
| Go tests (fixture and release builds), `go vet` | PASS |
| Extension unit tests, type check, lint | PASS, 60 of 60 tests |
| gates, detection, lifecycle, recovery, release | PASS, 31, 24, 7, 8 and 5 checks |

**Verdict for phase 2: AC-01, AC-05, AC-06 and AC-10 are VERIFIED** on local fixtures with the fixture build in installed Chrome. No critical gate is certified by this phase; those rows are regression results.
The detection suite also passed four consecutive times on this source before the final run.

## Phase 2: detection

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AC-01 | AC-01 | Open file and HLS pages; shift the layout; scroll | Button at the top right corner without a click; badge 1 | Within 20 px throughout | detection | PASS | Fullscreen not automated |
| AC-01 | AC-01 | Players added late, in open and closed shadow roots | Three buttons, badge 3 | As expected | detection | PASS | A plain element that gets its root long after insertion is missed |
| AC-01 | AC-01 | HLS player 6000 px below the view | No worker request until visible | 0, then 1 request | detection | PASS | |
| AC-01 | PERF-01 | Insert 50,000 elements and a player | Longest task under 1 s | 169 ms | detection | PASS | One machine |
| AC-05 | AC-05 | Same-site frame and inline frame | Own menu and correct file each | As expected; 2 files checked | detection | PASS | |
| AC-05 | AC-05 | Choose a file and a stream in the popup | Same format ID in the worker, correct file | As expected; 2 files checked | detection | PASS | |
| AC-05 | AC-05 | Frame from a site without permission | Named in the popup | `localhost` named | detection | PASS | "Allow access" prompt NOT_RUN |
| AC-06 | AC-06 | Navigate between HLS, file and empty pages without reload | Entry, menu and badge follow at once | As expected; file after navigation correct | detection | PASS | |
| AC-06 | AC-06 | Two 8 s videos in a row; address changed after rendering | Only the second is listed | As expected | detection, unit | PASS | |
| AC-06 | AC-06 | Back, forward, and return to a cached page | Entry of the shown page | As expected | detection | PASS | |
| AC-06 | AC-06 | Old response arrives 1.3 s after navigation | Not listed | As expected | detection, unit | PASS | See "Limits" |
| AC-06 | AC-06 | Player that stays open; replaced source; service worker killed | Entries follow the players | As expected | detection, unit | PASS | |
| AC-10 | AC-10 | 4 players, 4 master requests, variant playlists, segments | 2 entries, badge 2 | As expected | detection, unit | PASS | Reissued signed master |
| Section 5 | SITE-01, SITE-02 | Switch site off and on; revoke and restore permission | Immediate, survives reload | As expected | detection | PASS | |

### Failures found and fixed in this phase

The suite was run against the phase 1 build first: 16 of 16 new browser checks failed (`red-phase2-detection.txt`). Later findings, each covered by a test that was seen to fail without the fix:

| Defect | Evidence |
| --- | --- |
| A surviving player could be linked to a stray manifest older than itself | `red-phase2-eras.txt` |
| A new video as long as the previous one was dropped if Chrome stamped its request up to 0.4 ms before the navigation (intermittent) | `red-phase2-same-instant.txt` |
| An open menu could outlive its player until the next frame (seen under load); the button ignored layout shifts | `red-phase2-layout.txt` holds the layout failure, recorded by temporarily removing the finished fix. The menu failure was seen in earlier runs whose logs were overwritten |
| The closed button wrapped onto three lines | `red-phase2-wrap.txt` |

Two tests were corrected, not loosened: the off-screen test now uses an address that the worker cannot have cached, and the late-response test leaves 200 ms between request and navigation. Requests and navigations
in the same millisecond were measured to be indistinguishable (-0.4 to +0.3 ms).

### Limits

- A manifest requested in the same instant as a navigation is treated as belonging to the new page.
- A site that reissues a signed master playlist address can show two entries. Merging by similarity was rejected because it could select the wrong video.

### Not run

| Check | Result | Reason |
| --- | --- | --- |
| Release extension on a public site, with Chrome's permission prompt | NOT_RUN | A person must answer the prompt; steps in README |
| Any real provider page | NOT_RUN | Phase 3 |
| Fullscreen and theater placement, prerendered pages | NOT_RUN | Implemented, not automated |

## Critical gates (regression)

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
