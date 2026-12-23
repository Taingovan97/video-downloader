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
| A/V sync | ±0.10 s between the video and audio start-marker transitions | |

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
| Live probe | QD-05 discovery only; recorded separately from local results |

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

## Prerequisites

Windows 10/11 x64, Go 1.25+, Node 24, Chrome, and `scripts/setup-tools.ps1` for pinned ffmpeg, ffprobe and yt-dlp.

## Commands

| Suite | Command |
| --- | --- |
| Everything, in parallel | `scripts\test.ps1` |
| Go, types, lint, extension units | `scripts\test.ps1 -Suite unit` |
| Real Windows and Chrome suites | `scripts\test.ps1 -Suite e2e` |
| One suite | `node tests\gates.mjs`, `detection.mjs`, `lifecycle.mjs`, `recovery.mjs` or `release.mjs` after `scripts\build.ps1` |
| Regenerate media | `test-fixtures\generator\generate.ps1 -Force` |

Each browser suite uses its own folder (with spaces and non-ASCII letters), pipe, host name and Chrome profile, so suites can run together.
