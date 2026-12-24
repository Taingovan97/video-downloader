# Architecture

## Processes

| Process | Owns | Never does | Lifetime |
| --- | --- | --- | --- |
| Extension (content script, service worker, popup) | Detection, player correlation, menus, user intent | Hold job truth, move video bytes through messages | Disposable |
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
- The host answers `GET_STATUS` itself when the worker is unreachable, so "host missing", "worker missing" and "healthy" are distinct.
- Every job change increments `revision`. A subscriber is registered *before* the snapshot is read, and drops events at or below the snapshot revision. A changed `workerEpoch` forces a new snapshot.

## Durable job creation

One user click creates one idempotency key. The worker stores key, request fingerprint, selected formats and job in one transaction with a
unique constraint, and replies only after commit. Same key + same fingerprint returns the original job; a different fingerprint is `IDEMPOTENCY_CONFLICT`.

## Selection

Format IDs derive from manifest attributes (kind, size, fps, codec, bitrate, language), not from URLs. The chosen ID is stored on the job. The worker re-resolves
the source when it starts and again on 401/403/410. If the same ID is missing the job fails with `RESELECT_REQUIRED`; no substitute is chosen.

The menu has one row per resolution. The first variant of a row is the most widely playable one (SDR, highest frame rate, H.264 first); the others are behind "more". The best row up to 1080p is marked as recommended.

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
| Failed | Kept so retry can resume; removed when the job is cancelled |

## Detection

The content script reports players, the service worker observes manifest requests, and `src/detection/page.ts` combines them. That file has no browser dependencies and holds every rule below.

- **Registry.** One record per `documentId` in session storage: players, manifests, navigations, offered formats. A restarted service worker continues from it. Records of cached pages (back/forward cache) are kept inactive, at most 10 per tab.
- **Page eras.** A same-document navigation (Navigation API; a plain anchor does not count) starts a new page. A manifest belongs to the page during which it was *requested*, not answered, so late responses do not reach the next page.
- **Prefetch.** Sites may request the next manifest up to 2 s before changing the address. Such a manifest is used only if a player of the new page has its length, and no video of the previous page used it or had the same length. Within 50 ms of the navigation the length rule is dropped, because Chrome was measured to stamp both events within 0.4 ms in either order.
- **Surviving players** keep the manifests of the page on which they got their source.
- **Replaced sources.** A manifest whose only player is gone is retired: no longer listed, but found again if a player reattaches without a new request.
- **One entry per asset.** Variant playlists collapse into their master, and equal addresses merge across players and frames. Addresses that differ in a query parameter stay separate, because the parameter may identify the video. A site that reissues a signed *master* address can therefore show two entries.
- **Work ahead.** Manifests are examined without a click only when an unprotected player is in view, at most three at a time across all tabs. Failures are retried only when the user opens a menu or the popup.
- **Shadow roots** are read with `chrome.dom.openOrClosedShadowRoot`. Custom elements that receive a root later are checked again after 0.5, 2 and 7 s.
- **Site access.** Detection needs host permission for the frame and no exclusion for the site in the address bar (`disabledSites`, local storage). Both changes reach open pages at once.

The badge counts entries that can be downloaded.

## Trust boundaries

1. **Page -> content script.** Page data is untrusted. Overlay lives in a closed shadow root and ignores events with `isTrusted === false`.
2. **Content script -> service worker.** Sender must be this extension with a tab. Download requests name an asset and format the service worker already knows.
3. **Chrome -> host.** Origin argument must match the configured extension ID.
4. **Host -> pipe.** DACL allows only the current user's SID; remote clients are rejected; both ends compare the peer process owner's SID.
5. **Worker -> network.** http/https only. The destination IP is checked at connect time, after DNS, on each redirect. Private, loopback, link-local, CGNAT and multicast ranges are refused.
6. **Worker -> tools.** Absolute paths, argument arrays, no user configuration, one kill-on-close Windows job object per job.

yt-dlp makes its own requests, which boundary 5 cannot police. It therefore only receives video addresses that the worker built itself for a listed provider. The streams it returns are fetched under boundary 5.

## Fixture builds

`-tags testfixtures` compiles in loopback access and crash points (`internal/netguard/loopback_test_build.go`, `internal/faults/fixture.go`). The fixture extension adds a loopback host permission and uses the
host name `com.streamcatch.host.test`. The `release` suite checks that release artifacts contain none of this.

## Segment integrity

Demuxers skip unreadable data without an error. The downloader therefore checks that each segment starts like media before appending the next, that a range has its full length, and that a refreshed track still has the same size. Then the finished file is decoded completely, one pass per stream.
