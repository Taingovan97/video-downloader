# Verification report

Run: 2026-12-25 02:11 +07:00, release 0.1.0. Source tree hash `7a192f40609084d6`, computed by `tests/lib.mjs` over working-copy bytes, so a checkout with other line endings gives another value.
Windows 11 Pro 10.0.26100, Chrome 159.0.8154.113, Go 1.25.5, Node 24.6.0, ffmpeg 9.1, yt-dlp 2026.12.12.
Command for every row: `scripts\test.ps1`. Suite names refer to `docs/evidence/e2e-<name>.json`; "Go" to `go-fixture-build.log`; "unit" to `extension-unit.log`.

| Part | Result |
| --- | --- |
| Go tests (fixture and release builds), `go vet` | PASS, except `TestCopyText`: **BLOCKED**, because Windows refuses the clipboard to every program while the screen is locked. It passed in the run before, with the same Go code |
| Extension unit tests, type check, lint | PASS, 127 of 127 tests |
| Fixtures in real Chrome | gates 31 of 31, detection 24 of 24, provider 17 of 17, adaptive 33 of 33, manager 12 of 12, lifecycle 7 of 7, recovery 8 of 8, release 4 of 4, ui 26 of 26 |
| Real sites, release build; need the internet | live 10 of 10, installed 9 of 9, coverage 9 of 9, setup 8 of 8 |
| Package at the real place | **BLOCKED in this run**: the owner now uses StreamCatch on this computer, and the suite refuses to touch that. Its last run was 11 of 11 with tree `48e6c748c377e57c`, before `install.ps1`, `uninstall.ps1` and `setup-tools.ps1` were changed for the installer. The `setup` suite runs the changed scripts at another place |

| Gate | State |
| --- | --- |
| CRITICAL-01 quality discovery | **VERIFIED**: fixtures, one real YouTube video and one Short, five other real streams |
| CRITICAL-02 picture and sound | **VERIFIED**: fixtures; real merges from YouTube and from streams, one with three languages |
| CRITICAL-03 Blob and MediaSource | **VERIFIED**: fixtures with five player libraries; PeerTube, Vimeo, Wikimedia Commons, DASH-IF player |
| CRITICAL-04 HLS and DASH | **VERIFIED**: fixtures; HLS on two and DASH on three real streams |
| CRITICAL-05 worker lifecycle | **VERIFIED**: LC-01 to LC-08 with the installed fixture build, LC-01 to LC-07 with the installed release build, LC-09 with the package. A fresh sign-in was not tested |

AC-01 to AC-12 are VERIFIED; the suites that show it are in `REQUIREMENTS_TRACEABILITY.md`.

## Installer: StreamCatch-Setup.exe

All rows: SETUP-05 and SETUP-06 in `e2e-setup.json`, plus unit tests in `native/cmd/setup`. The suite presses the real buttons of the windows.

| Steps | Expected and observed | Result | Remaining risk |
| --- | --- | --- | --- |
| New installation in the window | Tools downloaded and checked, every part answers, entry in Windows' list of apps, unpacked files removed; the worker downloads a real video | PASS | Not at the default place |
| Update, with and without a window | Tools used again, history kept, choice about the start at sign-in kept or changed | PASS | |
| Cancel during the download; no internet; damaged file | Reason shown, nothing changed, no running download left | PASS | |
| Remove through the entry in Windows | Asks first; only the downloads remain | PASS | |
| An installation at the default place beside it | Same files, registration and process as before | PASS | |
| Copying to the clipboard | Exact text, tested in a separate clipboard | PASS | |
| **Open Chrome** in the last window | Finding Chrome is tested. The button was not pressed, because it opens the user's own Chrome | NOT_RUN | |
| Loading the extension from the last window | Chrome allows it only by hand | NOT_RUN | |
| Windows SmartScreen for a downloaded copy | The file is not signed, so a warning is expected | NOT_RUN | |

| Defect found and fixed | Evidence |
| --- | --- |
| The checkbox for the start at sign-in could not be used, and an update ignored it | Seen in a picture of the window, which was not kept; SETUP-05 now checks both |
| Every build added the package to the installer once more | `red-setup.txt` |

The check that cancels a download once found the download finished before it could press Cancel. The suite now slows that download down.

In the first run with the installer, two checks failed that this change does not concern. A11Y-01 read the colours before the page had received the new setting; it now waits for the same colours. `TestPauseStopsTheTransferAndResumeContinuesIt` found 0.2 MB more on disk than shown: some data still arrives while a pause takes effect, more on a loaded computer. Resuming uses the data on disk. The test is unchanged; it passed 40 of 40 times alone and in this run.

## Phase 7: release

These rows are from the last run of the `package` suite, see above.

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Section 16 | SETUP-03 | Extract the zip | Checksum, licences; no development files, no paths of the build computer | As expected | package | PASS | Licence texts collected by script, not reviewed by a lawyer |
| Section 16, AC-09 | SETUP-04 | Install without tools; with a wrong ID | Refused with the remedy, nothing changed | As expected | package | PASS | |
| Section 16 | SETUP-01 | Download tools; install to the default place from a path with spaces and Vietnamese letters; move the extracted folder away | Everything works without it | As expected | package | PASS | This computer already had Chrome and Node.js |
| CRITICAL-05 | SETUP-02 | Load the installed extension unchanged | Expected ID; helper, worker and four tools answer; access to no site | As expected | package | PASS | |
| Section 16 | BL-02 | Download from a real page | Decodable file in the chosen folder | As expected | package | PASS | |
| Section 16 | SETUP-05 | Update with Chrome open; update an installation from phases 1 to 5 | History, settings and sign-in entry stay; outdated files go; foreign files stay | As expected | package | PASS | |
| CRITICAL-05 | LC-09 | Run the exact command of the sign-in entry from `System32` | Worker starts with its history | As expected | package | PASS | Windows itself ran no sign-in |
| Section 16 | SETUP-02 | Uninstall with Chrome open | Only the downloads remain | As expected | package | PASS | The extension is removed by hand in Chrome |

| Defect found and fixed | Evidence |
| --- | --- |
| Tools could not be downloaded into a folder with letters outside the system's code page | `red-phase7-package.txt` |
| Installations of phases 1 to 5 could not be updated; another host name left the old registration behind | `red-phase7-update.txt` |
| An unexpected error could write a complete media address to the log | `red-phase7-log.txt` |
| In a console that uses UTF-8, `doctor.ps1` reported a healthy installation as broken | `red-phase7-utf8-console.txt` |

## Phase 6: interface and coverage

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AC-09 | AC-09 | Helper missing, for another ID, without program; worker stopped; each tool missing | Own message and remedy for each; the rest works | As expected | ui, package | PASS | |
| Section 6 | SET-01 to SET-05 | Change every preference while pages are open | Applied at once and in the file; survives a restart of the service worker | As expected | ui, unit | PASS | |
| Section 6 | SET-06 | Change two settings, or exclude three sites, in the same moment on a slowed page | All kept; each control shows its change at once | As expected | ui, unit | PASS | |
| Section 6 | SITE-03, HI-03 | Exclude sites; limit the age of entries | As chosen; files stay | As expected | ui, Go | PASS | |
| Section 6 | A11Y-01 | axe on popup and manager, light and dark; 360 px | No violation | None. Contrast of a few elements in the manager could not be decided automatically | ui | PASS | No screen reader was used; the menu on pages was not checked with axe |
| Section 6 | A11Y-02, A11Y-03 | Keyboard only; buttons and rows that disappear | Focus stays in a sensible place; page gets no key | As expected | ui | PASS | |
| Section 5 | PERF-02 | 50 elements replaced per frame; 8 downloads | Below 5 % and 10 % of a core | 0.3 % (noise 0.4 %) and 0.5 % | ui | PASS | One machine |
| CRITICAL-01 | QD-01 to QD-03 | Several files stated for one player | One list before playback; the chosen file is fetched | As expected | ui, unit | PASS | |
| CRITICAL-02 | AV-01 | MP3 with Vietnamese sound | 880 Hz, labelled as converted | As expected | ui, Go | PASS | |
| AC-01, AC-05 | AC-01, AC-05 | Fullscreen inside a shadow root; a player in front of another | Button visible; only the front player has one | As expected | ui | PASS | |
| CRITICAL-03, CRITICAL-04 | BL-02, HD-02 | Vimeo, Commons, two DASH streams | Resolutions as in the playlist; packets equal a separate copy | Equal for all four | coverage | PASS | Smallest or small qualities only. The Commons copy was made once and is compared by hash |
| CRITICAL-02 | AV-03 | Third of three languages on a real page | Packets of that track | Equal | coverage | PASS | |

| Defect found and fixed | Evidence |
| --- | --- |
| A real Vimeo video was refused because its sound lasts 0.76 s longer than its picture, as its playlists state | `red-phase6-vimeo.txt` |
| A server that limits requests was asked again too soon, so the download failed | `red-phase6-refusals.txt` |
| Of two settings changed in the same moment one could be lost, also for excluded sites; a checkbox showed the old value until it was stored | `red-phase6-settings.txt` |
| Go's default name in requests was refused by Wikimedia | `red-phase6-worker.txt` |
| After the worker was started, requests could fail for up to 5 s | `red-phase6-host.txt` |
| The button of a covered player lay over the player in front | `red-phase6-covered.txt` |
| Sounds that state no difference looked the same in the menu | `red-phase6-same-label.txt` |
| In the popup, moving through the formats with the arrow keys started downloads. There is a Download button now | `red-phase6-ui.txt` |

`red-phase6-ui.txt` holds the run of the new suite against the phase 5 extension: 16 of its 16 checks failed. The interface was written before that suite, but after the unit tests in `red-phase6-extension.txt`.

### Changes to existing tests

- Popup tests in `detection`, `provider` and `adaptive` press the new Download button. Two exact labels gained "joined", which the specification asks for.
- PERF-02 first included the start of the page's own player. It now alternates, uses medians of seven rounds with the player paused, fails if the noise is too high to judge, and its limit went from 10 % to 5 %. Before that, one run had passed with a cost below zero, which said nothing.
- The `coverage` suite first compared only a header line of ffmpeg's output, so its packet comparison could not fail. It now compares real SHA-256 values. For Big Buck Bunny this showed a wrong reference: the suite had copied another track of the same height, through ffmpeg's playlist reader, which changes the packets. The reference now consists of the original segments of the chosen track. The download itself was right.
- The Commons check was for a time a comparison with another encoding, with limits that proved unsuitable. It now requires equality of all packets.
- LT-02 in `manager` failed once in this phase: the click had created its one job, but the suite did not find the new service worker. 87 forced restarts did not show it again, so the cause is not proven. The suite now asks every listed service worker instead of the first; the condition is the same.
- The host test asks at once after the worker is back, without waiting for the notice.

### Not run, in all phases

| Check | Result | Reason |
| --- | --- | --- |
| Start of the worker at a fresh sign-in | NOT_RUN | Would end the user's session. Run `install.ps1 -RegisterStartup`, sign out and in, then `doctor.ps1` |
| Chrome's permission prompt | NOT_RUN | A person must answer it. Suites on real sites grant access in a copy of the manifest |
| Really full disk, power loss | NOT_RUN | Needs a disposable disk or machine; a full disk is injected |
| Computer without Chrome or Node.js; Windows 10 | NOT_RUN | Only one computer |
| `go test -race` | BLOCKED | No C compiler |
| Screen reader | NOT_RUN | Needs a person |
| LC-08 with the release build | NOT_RUN | Release builds contain no crash points; done with the fixture build |
| Facebook, Instagram, TikTok, X, Reddit, Dailymotion, JW Player | NOT_RUN | See `COMPATIBILITY.md` |

## Phase 5: durable manager (repeated in this run)

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CRITICAL-05, AC-07 | LC-01 to LC-04 | Release build, real site: close popup and tab, kill service worker and host | Partial file grows; same worker, job and attempt | As expected | installed | PASS | |
| CRITICAL-05, AC-07 | LC-05 | Release build: exit the test Chrome, observe, reopen | File grows without Chrome; job shown again | 11 to 0 Chrome processes, 0 hosts; 2.0, 2.3, 3.2 MB on disk | installed | PASS | |
| CRITICAL-05 | LC-06 | Release build: kill the worker during the transfer, restart | Continues; complete, decodable file | Continued from 3.3 MB | installed | PASS | Power loss not tested |
| CRITICAL-05 | LC-07 | Release build: 11 identical requests, one lost reply, one conflict | One job; conflict refused | As expected | installed | PASS | |
| CRITICAL-05 | LC-06, LC-08 | Kill during merging and around publication | See "Critical gates on fixtures" | As expected | recovery | PASS | Needs crash points, so only with the fixture build |
| CRITICAL-05 | LC-06 | Crash between the end of a job and its cleanup | Leftovers of finished jobs removed, other data kept | As expected | Go | PASS | |
| Section 8 | PR-01 | Pause, kill the worker, exit Chrome, resume | No bytes while paused; range continues; content identical | Paused at 9.1 MB; 130.1 MB served for 123.8 MB | manager, Go; installed (pause only) | PASS | |
| Section 8 | PR-02 | Pause while waiting; 60 fast pause and resume clicks; cancel while pausing | No lost or doubled job; data removed on cancel | As expected | Go | PASS | |
| Section 2 | PR-03 | Server without ranges | Pause disabled, reason shown | As expected | manager, Go | PASS | |
| Section 8 | QU-01, QU-02 | Change number at once and folder while jobs run | Applied at once; oldest first; running jobs keep their folder; survives restart | As expected | manager, Go | PASS | |
| Section 2 | QU-03 | 1000 KB/s for two transfers together, then none | Within 35 % over 4 s | 957 KB/s | manager, Go | PASS | |
| AC-12 | AC-12 | Server fails, retries run out, Retry in the manager | Reason and Retry shown; same job continues | `bytes=` range continued; attempt 2 | manager | PASS | |
| Section 8 | LT-01 | Links that expire after 2 uses; connection that drops every 1.5 MB | Limits count only without progress | As expected | Go | PASS | Not run for hours |
| Section 7 | LT-02 | Click, then stop service worker and download worker | One job once both are back | 1 job | manager, unit | PASS | |
| Section 6 | HI-01 | Remove one entry, clear completed | Files kept; a late repeated request does not restart | As expected | manager, Go | PASS | |
| Section 7 | HI-02 | 130 large entries; 69 entries in the browser | Pages below the message limit; unfinished jobs first | As expected | Go, manager, unit | PASS | |
| Section 9 | OP-01 | Open and Show in folder | File of the job only | Recorded by fixture builds. Release code: checked once by hand; Explorer selected the file and VLC played it | manager, Go | PASS | The by-hand check is not repeated automatically |
| Section 6 | PG-01 | Slow transfer | Stage, size, speed, time left | "Downloading · 1080p · 1.5 MB of 118.1 MB · 3.0 MB/s · 00:39 left" | manager, Go | PASS | Total unknown for HLS without sizes; shown as indeterminate |

### Failures found and fixed in this phase

| Defect | Evidence |
| --- | --- |
| A long history exceeded the message limit and cut the connection of the user interface | `red-phase5-worker.txt` |
| A long transfer failed after 5 link renewals or after a few interruptions, even if data had arrived in between | `red-phase5-worker.txt` |
| If Chrome stopped the service worker after a click, the page asked for a reload, and a second click could start a second download | `red-phase5-extension.txt` (client part) |
| Total number of downloads did not change with new jobs; old jobs were inserted at the top | `red-phase5-extension.txt` |
| A failed or paused job showed the count of up to half a second earlier, for example 0.0 MB | `red-phase5-review.txt` |

### Changes to existing tests

- `lifecycle.mjs` opens the popup with the shared helper, which waits for the focus. Beside other suites, its own helper failed once because another window had it.
- The `manager` suite hung twice in LT-02. The start time of a new host process showed that the service worker had been stopped and started again; the test tool still waited for the answer to its stop command. The wait is now limited, and a marker in memory proves the stop. The cause is inferred: about 130 repetitions did not reproduce the hang.
- A test ends after 120 s, so that a hang cannot leave processes behind.
- The fixture server no longer slows down the format inspection.

### Not run

| Check | Result | Reason |
| --- | --- | --- |
| Start of the worker at a fresh sign-in | NOT_RUN | See the list above |
| Really full disk, power loss | NOT_RUN | Needs a disposable disk or machine; a full disk is injected |

## Phase 4: adaptive media (repeated in this run)

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CRITICAL-04 | HL-01, DS-01 | Page requests 102 segments of one quality; open menu and popup | One asset, four qualities, no segment entries | As expected | adaptive | PASS | |
| CRITICAL-04 | HL-01, HD-02 | HLS with two discontinuities; every section has its own clock and encoder settings; MPEG-TS and fMP4 | 360p and 720p complete, chosen language, 12 s | 12.03 s; sound within 0.03 s of the picture at start and end | adaptive, Go | PASS | |
| CRITICAL-04 | DS-01, HD-02 | DASH with three periods | The same | The same | adaptive, Go | PASS | Real DASH streams in phase 6 have one period |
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
| Real stream with inserted advertisements | NOT_RUN | No source with a checkable licence was found. Real DASH streams: see phase 6 |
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
| CRITICAL-02 | AV-03 | Vietnamese (880 Hz) or original (440 Hz) sound, in button and popup | Expected tone | As expected | provider, Go | PASS | Not on the real YouTube; a real DASH stream in phase 6 |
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

## Phase 2: detection (repeated in this run)

| Requirement | Test ID | Steps | Expected | Actual | Evidence | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AC-01 | AC-01 | Open file and HLS pages; shift the layout; scroll | Button at the top right corner without a click; badge 1 | Within 20 px throughout | detection | PASS | Fullscreen: see phase 6 |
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
| Theater placement, prerendered pages | NOT_RUN | Implemented, not automated. Fullscreen: see phase 6 |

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
