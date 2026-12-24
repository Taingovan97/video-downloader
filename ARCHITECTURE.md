# Architecture

## Processes

| Process | Owns | Never does | Lifetime |
| --- | --- | --- | --- |
| Extension (content script, service worker, popup, manager page) | Detection, player correlation, menus, user intent | Hold job truth, move video bytes through messages | Disposable |
| `streamcatch-host.exe` | Caller check, frame and envelope validation, relay | Jobs, SQLite, media processes, starting the worker | Chrome's `connectNative` port |
| `streamcatch-worker.exe` | Extraction, planning, queue, SQLite, downloads, ffmpeg, verification, recovery | Depend on any client connection | Per-user, independent |

`content script -> service worker -> (stdio) host -> (named pipe) worker -> SQLite / HTTP / ffmpeg`

### Decisions

| Decision | Reason |
| --- | --- |
| The worker is started by a per-user `HKCU\...\Run` entry at sign-in, and by the install script through WMI (`Win32_Process.Create`) immediately | Neither is a child of Chrome or the host. A logon-triggered scheduled task usually needs elevation. |
| If the worker is absent, the host reports `WORKER_UNAVAILABLE` and does nothing else | A worker spawned by the host could share Chrome's fate |
| Go code downloads every playlist and segment; ffmpeg reads only local staging files (`-protocol_whitelist file`) | One guarded HTTP client enforces destination rules. ffmpeg would do its own unchecked fetches. |
| Maintained parsers: `Eyevinn/hls-m3u8`, `Eyevinn/dash-mpd` | Section 10, CRITICAL-04 |
| `modernc.org/sqlite` | No C toolchain required |
| Vite's build API directly, without CRXJS | Content scripts are registered dynamically per granted site and must be single classic scripts. Three small Vite builds do that without a plugin. |
| Puppeteer over a CDP pipe, driving installed Chrome | Branded Chrome no longer accepts `--load-extension`; this was probed successfully on Chrome 159. Playwright's Chromium cannot certify LC-05. |
| Fixed manifest `key` | Stable extension ID, so `allowed_origins` is deterministic |

## IPC

- Framing on both hops: 32-bit little-endian length + UTF-8 JSON. Limit 1 MiB per message in each direction (Chrome's own limit from the host is 1 MB).
- Envelope: `{v, type, requestId, jobId?, revision?, payload?, error?}`. Definitions and examples: `shared/protocol/`.
- `error` is `{code, message, retryable}`.
- While the worker is away, the host tries to connect again after pauses of up to 5 s. A request ends the pause, so it works as soon as the worker runs.
- The host answers `GET_STATUS` itself when the worker is unreachable, so "host missing", "worker missing" and "healthy" are distinct.
- Every job change increments `revision`. A subscriber is registered *before* the snapshot is read, and drops events at or below the snapshot revision. A changed `workerEpoch` forces a new snapshot.

## Durable job creation

One user click creates one idempotency key. The worker stores key, request fingerprint, selected formats and job in one transaction with a
unique constraint, and replies only after commit. Same key + same fingerprint returns the original job; a different fingerprint is `IDEMPOTENCY_CONFLICT`.

The key is made at the click, in the page's content script. The service worker notes the request in session storage until the worker has answered. If Chrome stops the service worker in between, the content script asks again and the new service worker repeats noted requests up to 5 minutes old, all with the same key.

## Queue, pause and settings

- **Runner.** Each running job has one runner. A runner that was told to stop can no longer change its job, so a fast resume cannot collide with it. The next attempt starts only after the old one has released its files.
- **Pause** stops the transfer and keeps the data. It is possible while waiting, preparing and downloading. A job whose server cannot continue a file (no ranges or no validator) is marked `pauseBlocked`, and the worker refuses with `PAUSE_UNSUPPORTED`. Paused jobs stay paused after a restart.
- **Settings** (folder, downloads at once, retries, speed limit) belong to the worker and are stored in SQLite. `worker-config.json` gives the first values. Speed limit and number apply at once; a lower number does not interrupt anything. The folder must be on a local drive. Each job stores its folder, so staging and result stay on one volume.
- **Limits.** Retries count from zero after 1 MiB of new data, link renewals after any new data. Data fetched twice is not new.
- **Refusals.** If a server refuses repeatedly (429, 5xx), each pause is about twice as long, up to 30 s, and never shorter than its `Retry-After`.
- **History.** Entries of finished, failed and cancelled downloads can be removed after a number of days (`historyDays`, 0 = never). Removing entries never touches finished files. The key of a removed job is kept for 30 days, so a late repetition gets `DOWNLOAD_REMOVED` and starts nothing.
- **Lists.** `GET_DOWNLOADS` returns running, then waiting, then finished jobs. A page ends before the message limit; clients continue at the number of jobs received. If the order changes between two pages, the client starts again.
- **Open.** `OPEN_FILE` and `OPEN_FOLDER` take a job ID only. Fixture builds record the call instead of starting a program.

## Selection

Format IDs derive from manifest attributes (kind, size, fps, codec, bitrate, language), not from URLs. The chosen ID is stored on the job. The worker re-resolves
the source when it starts and again on 401/403/410. If the same ID is missing the job fails with `RESELECT_REQUIRED`; no substitute is chosen.

Formats or sounds whose labels are identical get a version number.

The menu has one row per resolution. The first variant of a row is the most widely playable one (SDR, highest frame rate, H.264 first); the others are behind "more". The best row up to the preferred height (1080p at first) is marked as recommended.

**Preferences** (quality, codec, file type, language, confirmation, button, colours, detection) belong to the extension and are kept in its local storage; `src/preferences.ts` checks every value when it is read. Changes of stored settings wait for each other (`inTurn`), so none is lost. Preferences change order and recommendation and never hide a format or replace a chosen one.

**File types.** For every format the worker names the types that fit without a conversion with every possible sound (`containers`). The menu shows the type that will be written, and the extension always sends it. MP3 is the only conversion and is labelled as one.

**Several files of one player.** `<source>` elements are alternatives of the same video, so their formats form one list. A file of another length is left out, and only the first playlist counts. The service worker keeps which file each format came from.

## Interface

React, Tailwind and Lucide icons for popup and manager; the menu on pages is plain DOM in a closed shadow root. Colours are `light-dark()` values, so `color-scheme` alone switches them. shadcn/ui is not used: the interface needs few controls, and native ones are accessible without help.
There are no Windows notifications. They would need another permission, and the badge, popup and manager show the state.

## Providers

YouTube is the only provider so far. The site is recognized by the address of the page or frame, never by what the player loads.

- **Identity.** `src/providers/youtube.ts` and `extractor.CanonicalProviderURL` reduce watch, Shorts, live and embed addresses to `https://www.youtube.com/watch?v=<id>`. Other pages of the site are refused, so yt-dlp never receives a free-form address.
- **On the page.** The player gets the ID in the address, also while an advertisement plays. Hover previews show other videos and get no button. Nothing is requested from the provider until the user opens a menu or asks in the popup.
- **Division of work.** yt-dlp only resolves formats, without user configuration or plugins and limited to its YouTube extractor. The worker's own downloader fetches the streams, so address checks, resume, expiry handling and disk rules are the same as for other sources.
- **Ranges.** Streams are requested in ranges of at most 10 MiB. A request for a whole stream was measured at 16 to 36 KB/s, ranges at full speed.
- **Exact lengths.** The page rounds the duration to seconds. The address of each stream states its exact length, which is checked separately for picture and sound. Without it the tolerance grows by 1 s.
- **Format IDs** are `ytdlp-<format>`. Sound adds the language (`ytdlp-140-vi`), because yt-dlp's track numbers may change between requests.
- **Left out of the menu:** HLS copies of a format that also exists as a file, sound with a compressed dynamic range, and formats with an unknown codec.
- **Default sound:** original language, then the codec that suits the container (AAC for MP4, Opus for WebM), stereo, bitrate.
- **Refusals** become `PROVIDER_SIGN_IN`, `PROVIDER_REFUSED`, `PROVIDER_UNAVAILABLE` or `PROVIDER_FAILED`. Only the last is retried. Cookies are never used.

## Sections and timing

A stream is divided into sections where its timeline or decoder settings change: at an HLS discontinuity, at new initialization data and at every DASH period. Each section is a file of its own in staging, with its own journal, so finished sections survive a retry.

- **Placement** (`internal/media/timeline.go`). After the transfer the worker reads the timestamps of all packets and places every section of picture and sound on one timeline. DASH states where a period starts. In HLS, picture and sound of a discontinuity share a clock, so their distance is kept. The overflow of the MPEG-TS clock is handled.
- **Joining.** ffmpeg reads the sections through a generated list with the calculated positions. Only the container types that were checked before may be opened, and only files in the staging folder. Nothing is converted.
- **Completeness.** Each section must have the length the manifest states (±0.5 s, plus rounding for playlists in whole seconds) and no hole above 0.25 s. Pictures at uneven intervals, such as slides, may pause for up to one segment longer.
- **Uneven ends.** Picture and sound may end up to 2 s apart, but only if the playlist of each track states exactly that length.
- **Refused:** `UNSUPPORTED_DISCONTINUITY` if size, codec or sound format change or if picture and sound are divided differently; `UNSUPPORTED_TIMELINE` if their clocks are unrelated.
- **DASH periods.** A quality is offered only if every period has a representation of the same size, frame rate, codec, language and role. The same ID is preferred, then the nearest bitrate; without a clear match the quality is left out.

## States

`PENDING -> QUEUED -> EXTRACTING -> DOWNLOADING -> [MERGING] -> VERIFYING -> COMPLETED`, with `PAUSED`, `FAILED`, `CANCELLED`. Transitions are checked in one place.
Only `VERIFYING` can reach `COMPLETED`.

## Files and publication

Staging lives in `<download dir>\.streamcatch\<job id>`, on the same volume as the result. After verification: record intended path, size and SHA-256 in SQLite; rename
without overwrite; mark `COMPLETED`. After a crash, a matching file at the intended path means the job is complete; a surviving staging file means publication is repeated.

| Outcome | Staging policy |
| --- | --- |
| Completed | Removed |
| Cancelled | Removed |
| Paused | Kept |
| Failed | Kept so retry can resume; removed when the job is cancelled or removed from the list, or at once if the data cannot become a good file |

## Detection

The content script reports players, the service worker observes manifest requests, and `src/detection/page.ts` combines them. That file has no browser dependencies and holds every rule below.

- **Registry.** One record per `documentId` in session storage: players, manifests, navigations, offered formats. A restarted service worker continues from it. Records of cached pages (back/forward cache) are kept inactive, at most 10 per tab.
- **Page eras.** A same-document navigation (Navigation API; a plain anchor does not count) starts a new page. A manifest belongs to the page during which it was *requested*, not answered, so late responses do not reach the next page.
- **Prefetch.** Sites may request the next manifest up to 2 s before changing the address. Such a manifest is used only if a player of the new page has its length, and no video of the previous page used it or had the same length. Within 50 ms of the navigation the length rule is dropped, because Chrome was measured to stamp both events within 0.4 ms in either order.
- **Surviving players** keep the manifests of the page on which they got their source.
- **Replaced sources.** A manifest whose only player is gone is retired: no longer listed, but found again if a player reattaches without a new request.
- **One entry per asset.** Variant playlists collapse into their master, and equal addresses merge across players and frames. Addresses that differ in a query parameter stay separate, because the parameter may identify the video. The exception are known signature parameters: such links merge if exact duration, all formats and the paths of the child playlists agree as well, and the latest link is used.
- **Media hosts.** Chrome shows requests only for hosts that the extension may access. For other hosts the content script reads playlist addresses from the page's resource timing, which needs no further permission. A playlist without a telling address stays hidden there. The popup then names the host and offers access, and a lone quality is marked as possibly incomplete. Host names are kept in session storage only, and only while a page has a MediaSource player.
- **Work ahead.** Manifests are examined without a click only when an unprotected player is in view, at most three at a time across all tabs. Failures are retried only when the user opens a menu or the popup.
- **Changing pages.** New elements are examined together every 60 ms, and only those that are still there. A button is moved once per frame at most.
- **Covered players.** A player that lies behind another one gets no button.
- **Fullscreen.** The button moves into the innermost fullscreen element, also through shadow roots.
- **Shadow roots** are read with `chrome.dom.openOrClosedShadowRoot`. Custom elements that receive a root later are checked again after 0.5, 2 and 7 s.
- **Site access.** Detection needs host permission for the frame and no exclusion for the site in the address bar (`disabledSites`, local storage), and detection must be on. All changes reach open pages at once.

The badge counts entries that can be downloaded.

## Trust boundaries

1. **Page -> content script.** Page data is untrusted. Overlay lives in a closed shadow root and ignores events with `isTrusted === false`.
2. **Content script -> service worker.** Sender must be this extension with a tab. Download requests name an asset and format the service worker already knows.
3. **Chrome -> host.** Origin argument must match the configured extension ID.
4. **Host -> pipe.** DACL allows only the current user's SID; remote clients are rejected; both ends compare the peer process owner's SID.
5. **Worker -> network.** http/https only. The destination IP is checked at connect time, after DNS, on each redirect. Private, loopback, link-local, CGNAT and multicast ranges are refused.
6. **Worker -> tools.** Absolute paths, argument arrays, no user configuration, one kill-on-close Windows job object per job.

yt-dlp makes its own requests, which boundary 5 cannot police. It therefore only receives video addresses that the worker built itself for a listed provider. The streams it returns are fetched under boundary 5.

## Installation

`StreamCatch-Setup.exe` (`native/cmd/setup`) is a small program with the release package behind it in the same file. It unpacks the package to a temporary folder and runs the package's own scripts there: tools, `install.ps1`, `doctor.ps1`. Nothing is changed before the tools are complete, so it can be cancelled until then. Its windows are Windows' task dialogs. Tools of an existing installation are used again if their SHA-256 is right.
Chrome opens an empty tab if a program asks for `chrome://extensions`, and it accepts unpacked extensions only by hand. The last window therefore copies the address and the folder.

`install.ps1` puts host, worker, extension, tools and the scripts for later use into one folder and records every file in `install.json`. Updating and uninstalling touch only recorded files. It also adds the entry in Windows' list of installed apps, which runs `uninstall.ps1 -Ask`. The package keeps the folder layout of the project, so one set of scripts serves both.
ffmpeg and yt-dlp are not in the package. `setup-tools.ps1` downloads them from their publishers: ffmpeg is under the GPL, which obliges whoever passes it on to offer its source.
The log keeps only the host of any address (`worker.LogHandler`).

## Fixture builds

`-tags testfixtures` compiles in loopback access and crash points (`internal/netguard/loopback_test_build.go`, `internal/faults/fixture.go`), and a recorder instead of opening files (`internal/platform/open_fixture.go`). The fixture extension adds a loopback host permission and uses the
host name `com.streamcatch.host.test`. The `release` suite checks that release artifacts contain none of this.

## Segment integrity

Demuxers skip unreadable data without an error. The downloader therefore checks that each segment starts like media before appending the next, that a range has its full length, and that a refreshed track still has the same size. Then the finished file is decoded completely, one pass per stream.
