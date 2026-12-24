# Verification report

Run: 2026-12-24 20:36 +07:00 (13:36 UTC), after phase 4. Source tree hash `1a2d0a991dc7df13`, computed by `tests/lib.mjs` over working-copy bytes, so a checkout with other line endings gives another value.
Windows 11 Pro 10.0.26100, Chrome 159.0.8154.113, Go 1.25.5, Node 24.6.0, ffmpeg 9.1, yt-dlp 2026.12.12.
Command for every row: `scripts\test.ps1`. Suite names refer to `docs/evidence/e2e-<name>.json`; "Go" to `go-fixture-build.log`; "unit" to `extension-unit.log`.

| Part | Result |
| --- | --- |
| Go tests (fixture and release builds), `go vet` | PASS |
| Extension unit tests, type check, lint | PASS, 98 of 98 tests |
| gates, detection, provider, adaptive, lifecycle, recovery, release | PASS, 31, 24, 17, 33, 7, 8 and 4 checks |
| live (real YouTube and PeerTube, release build) | PASS, 10 checks |

| Gate | State |
| --- | --- |
| CRITICAL-01 quality discovery | **VERIFIED**: fixtures, one real video and one real Short |
| CRITICAL-02 picture and sound | **VERIFIED** on fixtures; merging also with both real videos |
| CRITICAL-03 Blob and MediaSource | **VERIFIED** on fixtures with five player libraries; also one real HLS site |
| CRITICAL-04 HLS and DASH | **VERIFIED** on fixtures; HLS also on one real site. No real DASH site was tested |
| CRITICAL-05 worker lifecycle | Not certified; tests pass as regression (phase 5) |

AC-08 is VERIFIED with this phase.

## Phase 4: adaptive media

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CRITICAL-04 | HL-01, DS-01 | Page requests 102 segments of one quality; open menu and popup | One asset, four qualities, no segment entries | As expected | adaptive | PASS | |
| CRITICAL-04 | HL-01, HD-02 | HLS with two discontinuities; every section has its own clock and encoder settings; MPEG-TS and fMP4 | 360p and 720p complete, chosen language, 12 s | 12.03 s; sound within 0.03 s of the picture at start and end | adaptive, Go | PASS | |
| CRITICAL-04 | DS-01, HD-02 | DASH with three periods | The same | The same | adaptive, Go | PASS | No real DASH site |
| CRITICAL-04 | HD-02 | Play the joined files in Chrome over both joints | No error, frames keep coming | 5 files | adaptive | PASS | Other players not tested |
| CRITICAL-04 | HL-01 | One file per quality with byte ranges; durations in whole seconds | Complete file | As expected | Go, live | PASS | |
| CRITICAL-04 | DS-01 | Periods with different qualities; SegmentList; inherited addresses | Only qualities that last to the end are offered | As expected | Go | PASS | Lists checked by address, not downloaded |
| CRITICAL-02 | AV-02 | Sound that starts 2 s after or before the picture; MPEG-TS clock overflow | Distance is kept | As expected | Go | PASS | |
| CRITICAL-04 | HD-03 | Repeated, halved or missing segments; quality shorter than the video; unrelated clocks; sections of different size | Rejected, nothing published | As expected | Go | PASS | Holes under 0.25 s are accepted |
| CRITICAL-04 | HD-03 | Failure in the second section, then retry | Finished sections are not fetched again | As expected | Go | PASS | |
| CRITICAL-03 | BL-02 | Video.js, Plyr and Shaka; Video.js inside a frame | Stream behind the blob address found; correct file | As expected; 4 files | adaptive | PASS | JW Player not tested (licence) |
| CRITICAL-03 | BL-02 | HLS and DASH from a media host without permission | Same menu and file | As expected | adaptive | PASS | |
| CRITICAL-03 | BL-03 | Stream that belongs to no player, chosen in the popup | Correct file | 720p at 60 fps | adaptive | PASS | |
| CRITICAL-03, CRITICAL-01 | BL-04, QD-01 | Playlist without a telling address on a host out of reach; only one quality visible | Host named in the popup; note that other qualities may exist | As expected | adaptive, unit | PASS | "Allow access" prompt NOT_RUN |
| AC-08 | BL-04 | AES-128 and live HLS | Clear message, no job | As expected | adaptive | PASS | |
| AC-10 | QD-04 | Playlist requested again with a new signature | One entry with the new link | As expected | adaptive, unit | PASS | Tokens inside the path give two entries |
| CRITICAL-03, CRITICAL-04 | BL-02, HD-02 | PeerTube page (CC BY 4.0), release build, access to the page only | Qualities as stated by the site; packets equal a separate copy | 3 qualities; 1080x1920, 43.91 s, hashes equal | live | PASS | One video |

### Failures found and fixed in this phase

| Defect | Evidence |
| --- | --- |
| **Streams from another host than the page were not found**, because Chrome hides those requests from the extension. All fixtures used one host; PeerTube revealed it | `red-phase4-media-host.txt` |
| **HLS with byte ranges in one file always failed.** The parser drops `EXT-X-MAP` with a quoted range without an error. Existed since phase 1; PeerTube revealed it | `red-phase4-byteranges.txt` |
| Sound with an unrelated clock was combined with the picture and reported as completed | `red-phase4-worker.txt` |
| Sound that starts later than the picture was moved to the beginning (then rejected by its length) | `red-phase4-worker.txt` |
| A re-signed master playlist gave two entries | `red-phase4-extension.txt` |
| Captions in only some sections blocked a download; unusable data stayed on disk (found in review) | `red-phase4-review.txt` |

Changes to existing tests: `media_test.go` calls the new two-step interface with the same assertions. Sync is now also measured at the end marker of every file, which is stricter.
A repeated or halved segment used to end in `MERGE_FAILED` and is now `VERIFICATION_FAILED` with the position of the gap.
`adaptive.mjs` was written after the section code; its cases for other hosts were recorded failing first.

### Not run

| Check | Result | Reason |
| --- | --- | --- |
| Real DASH site; real stream with inserted advertisements | NOT_RUN | No suitable source with a checkable licence has been looked for yet |
| HEVC, VP9 or AV1 across discontinuities | NOT_RUN | Only H.264 with AAC fixtures |
| AES-128, live, DASH with xlink, sections of different size | Not supported | Refused with a message |

## Phase 3: format selection and providers (repeated in this run)

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CRITICAL-01 | QD-05 | Real watch page and Short, release build: open the menu | Resolutions equal a separate listing; every ID exists | 6 and 7 resolutions, equal | live | PASS | Both sides use yt-dlp. Two videos |
| CRITICAL-01 | QD-05, QD-02 | Choose 1080p while 480p plays; 1080×1920 while 360×640 plays | Same ID in the worker, exact size on disk | 1920x1080 and 1080x1920 | live | PASS | |
| CRITICAL-02 | QD-05, AV-02 | Compare both files with separate downloads | Same compressed picture and sound, exact length, full decode, not silent | Packet hashes equal; 150.14 s and 17.02 s | live | PASS | |
| CRITICAL-01 | QD-05, AC-06 | Move to the next Short on the real site | Entry follows the address | As expected | live | PASS | |
| CRITICAL-01 | QD-01 to QD-03 | Imitated page: 480p playback, choose 1080p and 360p | 4 qualities, no HLS copies, exact files | As expected | provider, Go | PASS | |
| CRITICAL-01 | QD-04 | 720p in three variants; links that stop after 6 ranges | Exact variant; same format continues, no range twice | As expected | provider, Go | PASS | Expiry not observed on the real site |
| CRITICAL-01 | QD-03, AC-11 | Ask for a format that the video does not have | `RESELECT_REQUIRED`, no file | As expected | Go | PASS | |
| CRITICAL-02 | AV-01 | Complete provider file; sound only | File byte-identical; chosen language | As expected | Go | PASS | |
| CRITICAL-02 | AV-03 | Vietnamese (880 Hz) or original (440 Hz) sound, in button and popup | Expected tone | As expected | provider, Go | PASS | No real video with several languages |
| CRITICAL-02 | AV-03 | Track numbers change language between requests | Never the wrong language | As expected | Go | PASS | |
| AC-06 | QD-05 | Move to a Short without reload | Menu closes and entry changes before the player does | As expected | provider | PASS | |
| AC-05 | QD-05 | Hover preview; start page; embedded player | No button; no entry; own menu | As expected | provider | PASS | Not checked on the real site |
| AC-08 | AC-08 | Private, live, protected, age-restricted, removed, refused | Clear message, no job | As expected | provider (3), Go (8) | PASS | Wording may change with yt-dlp |
| Section 9 | none | Addresses of the site that are not a video | Refused before yt-dlp runs | As expected | Go, unit | PASS | |

### Failures found and fixed in this phase

| Defect | Evidence |
| --- | --- |
| A server that answered a range with fewer bytes than asked was accepted, leaving a hole. This existed before phase 3 for HLS byte ranges | `red-phase3-provider-go.txt` |
| Picture and sound had to have the same length within 0.5 s, although streams may differ | `red-phase3-provider-go.txt` |
| yt-dlp's track number could have selected another language after a refresh (found in review) | `red-phase3-review.txt` |
| The size in the menu left out the sound (found in review) | `red-phase3-review.txt` |

`red-phase3-provider-go.txt` and `red-phase3-extension.txt` hold the failing runs recorded before implementation. The browser suites were written after the code they test.

Changes to existing tests: the popup test names the format list, because a sound list was added next to it; the popup helper focuses its window again when a parallel suite took the focus. Both had failed in the first full run.
The live test asks for a second independent listing when an ID is unknown: the provider once left format 18 out of an answer that contained it in six of six repetitions. The discovery-only check moved from `release` to `live` and became stricter.

### Not run

| Check | Result | Reason |
| --- | --- | --- |
| Release extension with Chrome's permission prompt | NOT_RUN | A person must answer it. The live suite grants access in a copy of the manifest |
| Real videos with several languages, HDR, 1440p or higher; real embedded players, previews and advertisements | NOT_RUN | Rules tested with fixtures or units only |
| Link expiry on the real site | NOT_RUN | Takes hours |
| MP3 conversion | Not implemented | Sound is saved in its original format |

## Phase 2: detection (repeated in this run)

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AC-01 | AC-01 | Open file and HLS pages; shift the layout; scroll | Button at the top right corner without a click; badge 1 | Within 20 px throughout | detection | PASS | Fullscreen not automated |
| AC-01 | AC-01 | Players added late, in open and closed shadow roots | Three buttons, badge 3 | As expected | detection | PASS | A plain element that gets its root long after insertion is missed |
| AC-01 | AC-01 | HLS player 6000 px below the view | No worker request until visible | 0, then 1 request | detection | PASS | |
| AC-01 | PERF-01 | Insert 50,000 elements and a player | Longest task under 1 s | 162 ms | detection | PASS | One machine |
| AC-05 | AC-05 | Same-site frame and inline frame | Own menu and correct file each | As expected; 2 files checked | detection | PASS | |
| AC-05 | AC-05 | Choose a file and a stream in the popup | Same format ID in the worker, correct file | As expected; 2 files checked | detection | PASS | |
| AC-05 | AC-05 | Frame from a site without permission | Named in the popup | `localhost` named | detection | PASS | "Allow access" prompt NOT_RUN |
| AC-06 | AC-06 | Navigate between HLS, file and empty pages without reload | Entry, menu and badge follow at once | As expected; file after navigation correct | detection | PASS | |
| AC-06 | AC-06 | Two 8 s videos in a row; address changed after rendering | Only the second is listed | As expected | detection, unit | PASS | |
| AC-06 | AC-06 | Back, forward, and return to a cached page | Entry of the shown page | As expected | detection | PASS | |
| AC-06 | AC-06 | Old response arrives 1.3 s after navigation | Not listed | As expected | detection, unit | PASS | See "Limits" |
| AC-06 | AC-06 | Player that stays open; replaced source; service worker killed | Entries follow the players | As expected | detection, unit | PASS | |
| AC-10 | AC-10 | 4 players, 4 master requests, variant playlists, segments | 2 entries, badge 2 | As expected | detection, unit | PASS | |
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

### Not run

| Check | Result | Reason |
| --- | --- | --- |
| Release extension on a public site, with Chrome's permission prompt | NOT_RUN | A person must answer the prompt; steps in README |
| Fullscreen and theater placement, prerendered pages | NOT_RUN | Implemented, not automated |

## Critical gates on fixtures (repeated in this run)

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CRITICAL-01 | QD-01 | HLS and DASH at 480p, switch to 360p, refresh | 4 qualities, same IDs, no 1440p | As expected | gates | PASS | |
| CRITICAL-01 | QD-02 | Choose 1080p during 480p playback (HLS), 360p (DASH) | Same ID in worker, 1920x1080 file | As expected | gates | PASS | |
| CRITICAL-01 | QD-03 | Choose 360p; open a 720p-only file | 640x360; one 720p entry | As expected | gates | PASS | |
| CRITICAL-01 | QD-04 | 720p at 30/60 fps and VP9; links expiring after 40 uses | Exact variant; refresh to the same ID | As expected | gates, Go | PASS | Real CDNs may expire differently |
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
| CRITICAL-04 | HD-03 | Malformed manifests, 404, 503, 403, bad and empty segments, interruption | Retry only transient; reject incomplete | As expected | Go, gates | PASS | See phase 4 for gaps inside valid segments |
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
