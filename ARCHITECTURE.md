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

## Trust boundaries

1. **Page -> content script.** Page data is untrusted. Overlay lives in a closed shadow root and ignores events with `isTrusted === false`.
2. **Content script -> service worker.** Sender must be this extension with a tab. Download requests name an asset and format the service worker already knows.
3. **Chrome -> host.** Origin argument must match the configured extension ID.
4. **Host -> pipe.** DACL allows only the current user's SID; remote clients are rejected; both ends compare the peer process owner's SID.
5. **Worker -> network.** http/https only. The destination IP is checked at connect time, after DNS, on each redirect. Private, loopback, link-local, CGNAT and multicast ranges are refused.
6. **Worker -> tools.** Absolute paths, argument arrays, no user configuration, one kill-on-close Windows job object per job.

yt-dlp makes its own requests, which boundary 5 cannot police. It is therefore only used for an explicit list of provider hosts.

## Fixture builds

`-tags testfixtures` compiles in loopback access and crash points (`internal/netguard/loopback_test_build.go`, `internal/faults/fixture.go`). The fixture extension adds a loopback host permission and uses the
host name `com.streamcatch.host.test`. The `release` suite checks that release artifacts contain none of this.

## Segment integrity

Demuxers skip unreadable data without an error. The downloader therefore checks that each segment starts like media before appending the next, and the finished file is decoded completely, one pass per stream.
