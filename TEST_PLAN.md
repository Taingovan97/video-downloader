# Test plan

Expectations are fixed here, before implementation. `test-fixtures/expected-results.json` holds the machine-readable values. They come from the
generator's inputs, never from downloaded output.

## Tolerances

| Measure | Tolerance | Why |
| --- | --- | --- |
| Width, height, codec | exact | |
| FPS | ±0.01 | |
| Duration (container and each stream) | ±0.25 s | One 1/30 s frame, AAC priming (~0.046 s), TS start offset, with margin |
| Tone | expected frequency at least 10x the energy of every other fixture tone | Separates wrong track and silence |
| A/V sync | ±0.10 s between the video and audio transitions of the start marker and of the end marker | The end shows errors that add up over sections |

## Media design

Each asset starts with 1 s of red picture + 1000 Hz and ends with 1 s of blue picture + 2000 Hz. Between them is a moving test pattern and a
language tone: `en` 440 Hz, `vi` 880 Hz. A missing beginning, end, track or language is therefore measurable in decoded samples.

## Suites

| Suite | Covers |
| --- | --- |
| Go unit + integration | framing, URL guard, parsers, planning, state machine, idempotency, retries, AV-04, HD-03, LC-07 |
| Extension unit | classification, correlation, protocol contract |
| E2E in real Chrome | QD, AV, BL, HL, DS, HD through the real button, menu, host and worker |
| Detection in real Chrome | AC-01, AC-05, AC-06, AC-10, site access (SITE), scan cost (PERF) |
| Lifecycle in real Chrome | LC-01 to LC-08 with registered host |
| Provider in real Chrome | QD-05 rules without the provider: a page like YouTube's served under youtube.com addresses, a stand-in for yt-dlp, fixture media |
| Adaptive in real Chrome | HL, DS, HD, BL with sectioned media, Video.js, Plyr, Shaka, frames, other media hosts, refusals |
| Manager in real Chrome | PR, QU, HI, LT, OP, PG and AC-12 through the manager page |
| UI in real Chrome | AC-09, settings (SET), accessibility (A11Y), several files per player, MP3, fullscreen, cost on a changing page (PERF-02) |
| Coverage | BL-02, QD-05, HD-02, AV-03 on real pages without special rules; needs the internet |
| Package | Clean install, update, sign-in entry and uninstall of the release package at the real place; needs the internet |
| Setup | `StreamCatch-Setup.exe` and its windows, in a place of its own beside an existing installation; needs the internet |
| Installed | LC-01 to LC-07 and PR-01 with the installed release build on a real PeerTube video; needs the internet |
| Live | QD-05 against YouTube and BL-02, HD-02 against PeerTube with the release build; needs the internet and is recorded separately from local results |

## Phase 2 tests

| ID | Fixture | Pass condition |
| --- | --- | --- |
| AC-01 | `progressive`, `multi-quality`, `dynamic`, `offscreen` | Button within 20 px of the player's top right corner without a click, also after a layout shift and scrolling; inserted players and open or closed shadow roots; no worker request for an off-screen stream until it is in view |
| AC-05 | `iframe`, `duplicates` | Own menu and download per frame, checked on the output file; popup downloads the chosen entry; frames without permission are named |
| AC-06 | `spa`, `multi-quality`, `multiple` | After navigation, back, forward, a late response, a service worker restart, a cached page or a replaced source, the popup lists exactly the current videos and the badge matches |
| AC-10 | `duplicates` | Four players, repeated masters and variant playlists give two entries and badge 2 |
| SITE-01, SITE-02 | `progressive` | Switching a site off or revoking permission removes buttons and badge at once; both are reversible |
| PERF-01 | 50,000 inserted elements | Longest main-thread task under 1 s |

`/delay/{ms}/...` answers late. `iframe?foreign` embeds the server under `localhost`, for which the extension has no permission.

## Phase 3 tests

| ID | Fixture | Pass condition |
| --- | --- | --- |
| QD-05 (provider) | `provider` page, `fakeytdlp` | Exactly the provider's qualities at 480p playback; chosen picture and sound IDs reach the worker; a Short replaces the previous video at once; previews get no button; embedded players work; refusals create no job |
| QD-05 (live) | Caminandes 3 (`SkVqJ1SGeL0`), Blender Fundraiser Short (`ljj8nhLYt6A`), both CC BY | Offered resolutions equal a separate yt-dlp listing and every ID exists in one; the file has the chosen size, ±0.25 s length, decodes completely, is not silent, and its compressed packets equal a separate download |
| QD-04 (provider) | links that stop after 6 ranges | Same format continues; no range is fetched twice |
| AV-03 (provider) | track numbers that change language | Never another language; at worst RESELECT_REQUIRED |
| Ranges | server that sends less than asked | Retried; parts of files of different size are never mixed |

The live suite checks the licence first and stops if it is no longer Creative Commons. The next Short is only compared by address; no request is made for it.

## Phase 4 tests

| ID | Fixture | Pass condition |
| --- | --- | --- |
| HL-01, HD-02 | `disc/ts`, `disc/mp4` | Three sections of 4 s with separate clocks and encoder settings give one asset and one complete file; Chrome plays it over both joints |
| DS-01, HD-02 | `periods` | The same with three DASH periods |
| AV-02 | `late` | Sound that starts 2 s late keeps its place |
| HD-03 | HLS and DASH with one altered segment | Repeated, halved, missing or foreign segments never give a file |
| BL-02 | `player`, `embedded` | Video.js, Plyr and Shaka, also in a frame; media from `localhost`, for which the extension has no permission |
| BL-04 | `refused`, `/stream/play` | AES-128 and live are refused; a playlist that cannot be recognized leads to a named host |
| QD-04, AC-10 | `reissued` | One entry with the newest signature |
| BL-02 (live) | PeerTube video `f8bb2a22`, CC BY | The site's own list of qualities; packets equal a separate copy |

## Phase 5 tests

| ID | Fixture | Pass condition |
| --- | --- | --- |
| PR-01 to PR-03 | `/slow`, `/norange` | No bytes while paused; the range continues after a crash of the worker and an exit of Chrome; Pause disabled with a reason without ranges |
| QU-01 to QU-03 | five slow files | Number at once, folder and speed limit apply as described in `ARCHITECTURE.md`; 1000 KB/s ±35 % |
| HI-01, HI-02 | 60 and 130 entries | Files kept; no page above the message limit; an old unfinished job is on the first page |
| LT-01 | links with 2 uses, connection that drops | Completes with progress; ends after the limit without |
| LT-02 | `progressive` | One job although service worker and download worker stopped after the click |
| OP-01 | | Path of the job only |
| PG-01 | 3 MB/s | Stage, size, speed, time left |
| LC-01 to LC-07 (installed) | PeerTube video `f8bb2a22`, CC BY, limited to 300 KB/s | Partial file on disk grows through each disruption |

## Phase 6 tests

| ID | Fixture | Pass condition |
| --- | --- | --- |
| AC-09 | registration removed, foreign ID, program missing; worker stopped; tools missing | Each case has its own message with the command that helps; the rest keeps working |
| A11Y-01 | popup and manager, light and dark | No violation of the automatic axe rules for WCAG 2.2 A and AA and best practice; no sideways scrolling at 360 px |
| A11Y-02 | `progressive` | Menu, choice and Escape with the keyboard only; focus stays in the menu; the page receives no key |
| A11Y-03 | two slow files | Focus stays in the row, or moves to the next one after removal; pause is announced |
| SET-01 to SET-05 | `progressive`, `multi-quality` | Every preference takes effect on open pages and in the file, and survives a restart of the service worker |
| SET-06 | manager page, slowed down six times | Settings and sites changed in the same moment are all kept; a control shows its change in the next frame |
| SITE-03, HI-03 | | Sites excluded and allowed again in the settings; entries removed after the chosen days, files kept |
| QD-01 to QD-03 | `sources` | Files stated for one player form one list before playback; a file of another length is left out; the chosen file is fetched |
| AV-01 | `multi-quality` | MP3 has the chosen language and is labelled as converted |
| AC-05 | a player in front of another | Only the front player has a button; the other gets it back afterwards |
| AC-01 | `fullscreen` | Chrome finds the button at its place in fullscreen inside a shadow root |
| PERF-02 | 50 elements replaced per frame; 8 downloads | Detection adds less than 5 % of a core, manager uses less than 10 % |
| Coverage | Wikimedia Commons, Vimeo, two DASH streams in the DASH-IF player | Licence CC BY stated by the publisher; resolutions as in the source; packets equal a separate copy |

## Phase 7 tests

| ID | Pass condition |
| --- | --- |
| SETUP-01 to SETUP-03 | The package holds licences and no development files; it installs at the default place, works after the extracted folder is gone, and leaves nothing but downloads |
| SETUP-04 | Without tools or with a wrong ID nothing is changed |
| SETUP-05 | Update with Chrome open keeps history, settings and sign-in entry; files that are no longer needed go |
| SETUP-06 | One file installs, updates and removes through its windows or without them; cancelled, offline or damaged it changes nothing; the choice about the start at sign-in is kept; an installation at the default place is not touched |
| LC-09 | The registered sign-in command starts the worker from Windows' own folder |

## Prerequisites

Windows 10/11 x64, Go 1.25+, Node 24, Chrome, and `scripts/setup-tools.ps1` for pinned ffmpeg, ffprobe and yt-dlp.

## Commands

| Suite | Command |
| --- | --- |
| Everything, in parallel | `scripts\test.ps1` |
| Go, types, lint, extension units | `scripts\test.ps1 -Suite unit` |
| Real Windows and Chrome suites | `scripts\test.ps1 -Suite e2e` |
| One suite | `node tests\gates.mjs`, `detection.mjs`, `provider.mjs`, `adaptive.mjs`, `manager.mjs`, `installed.mjs`, `live.mjs`, `lifecycle.mjs`, `recovery.mjs`, `release.mjs`, `ui.mjs`, `coverage.mjs`, `package.mjs` or `setup.mjs` (the last two after `scripts\package.ps1`) after `scripts\build.ps1` |
| Regenerate media | `test-fixtures\generator\generate.ps1 -Force` |

Each browser suite uses its own folder (with spaces and non-ASCII letters), pipe, host name and Chrome profile, so suites can run together.
