# StreamCatch — Master Prompt for Codex

Build a Windows-first video downloader with a Chrome extension, a Go Native Messaging host and a separate Go download worker. Own the implementation, tests, installation scripts, packaging and documentation. Use English for project artifacts. Work in the current repository and preserve unrelated changes.

## 1. How to execute this prompt

Read this entire file before editing. Inspect the workspace, Git status, applicable AGENTS.md files, existing code, tests and tooling. If this prompt was supplied as an attachment, keep a copy in the project as StreamCatch_Master_Prompt.md for later sessions. Preserve any existing user edits.

Use the mode requested by the user. If no mode is supplied, use FULL. The examples in section 19 are separate invocations, never a sequence of additional instructions.

| Mode | Scope and stopping point |
| --- | --- |
| FULL | Start at the earliest unfinished milestone. Proceed through all phases, verification, packaging and self-review. Do not stop at a plan or scaffold. |
| FOUNDATION | Complete phases 0 and 1, including working feasibility prototypes of all five critical paths. Stop with a feasibility report and evidence before polishing the UI. |
| CONTINUE | Read project records, verify the current baseline and complete the next unfinished phase or the phase the user specifies. Stop with updated evidence. |
| AUDIT | Independently inspect and reproduce claims from the current repository, record findings, fix confirmed defects and rerun affected gates. |

Resolve failures before advancing work that depends on the failed behavior. When a real environment dependency blocks verification, record the exact blocker, continue independent work and supply a reproducible test command for the target environment. Never treat a blocked test as a pass.

## 2. Product outcome and scope

Recreate the useful interaction pattern of Internet Download Manager with an original design. Automatically detect videos on permitted sites. Attach a compact **Download this video** button to each reliably identified player. One click reveals actual available qualities. A second click chooses a format and starts a download or opens confirmation when configured. Never start a download merely because playback began.

A user watching at 480p should be able to download an available 1080p version without changing playback. The completed file must contain the selected picture and expected sound. A running worker-managed download must survive closing the tab, extension UI and Chrome itself.

Operate locally without cloud hosting, registration, subscriptions, telemetry or a production HTTP listener. Target Windows 10/11 x64 and unpacked Chrome installation first. Isolate OS-specific code for future ports. Limit downloads to authorized media. Respect platform restrictions, permissions and access controls. Classify protected, inaccessible and unsupported sources honestly. Never promise universal coverage.

| Priority | Sources and capabilities |
| --- | --- |
| MVP | YouTube watch pages and Shorts for permitted test media, direct MP4/WebM, HTML5, unencrypted HLS and DASH VOD, resolvable blob players, all five critical gates, audio-only, merging, progress, queue, history, concurrency, retry, cancel and settings |
| Extended coverage | Vimeo, Facebook and Reels, Instagram and Reels, TikTok, X, Reddit, Dailymotion and other supported providers. Exercise embedded players, JW Player, Video.js, Plyr and custom players where available. |
| Later enhancements | Batch and playlist downloads, subtitles, live recording, advanced pause/resume and bandwidth shaping, packaged GUI installer, macOS and Linux |

Implement basic pause/resume and speed controls where supported. Disable unsupported actions with a reason. Keep later enhancements outside MVP completion criteria. Track per-source results separately from local fixture coverage.

## 3. Fixed architecture and ownership

Implement three runtime components. The host and worker MUST be separate executables with different lifetimes.

~~~mermaid
flowchart TD
    A[Content scripts and overlay] --> B[MV3 service worker]
    C[Popup and manager] <--> B
    B <-->|Chrome Native Messaging| D[Go Native Host]
    D <-->|Windows named pipe| E[Independent Go Download Worker]
    E --> F[Provider registry and planner]
    E --> G[Queue and process manager]
    E <--> H[(SQLite)]
    F --> I[yt-dlp and manifest parsers]
    G --> J[HTTP downloader and yt-dlp]
    G --> K[FFmpeg and FFprobe]
    J --> L[Job staging directory]
    L --> K
    K --> M[Verified output]
~~~

| Component | Responsibility | Lifetime |
| --- | --- | --- |
| Extension | Observe permitted pages, correlate players, present formats, collect user actions, display snapshots and events | Disposable browser contexts |
| Native Host | Validate caller and frames, negotiate protocol, relay requests, responses and events, reconnect to worker | Chrome-managed connection |
| Download Worker | Own extraction, planning, scheduling, SQLite, settings affecting execution, child processes, cancellation, files, recovery and verification | Independent per-user process |

The host must never own download jobs, SQLite writes or media subprocesses. Extension storage holds UI preferences and recoverable view state. SQLite is the authority for job state. Use the worker for direct HTTP downloads too, so the browser lifecycle guarantee is consistent.

### Windows process model

- Build streamcatch-host.exe and streamcatch-worker.exe. Start the worker independently of Chrome through a per-user startup mechanism, such as a user logon task, with explicit installer controls for starting, stopping and removing it. Document manual startup for development. Verify operation immediately after installation and after a fresh sign-in.
- Do not assume spawning a child of the Chrome-managed host provides independence. Prove that closing Chrome and killing the host do not terminate the worker or its active media processes.
- Use a per-user single-instance lock and a local named pipe restricted to the current user's SID. Reject remote clients, validate peer identity and limit requests. Handle concurrent host connections, startup races, stale connections, timeouts and backpressure.
- If the worker is unavailable, show an actionable diagnostic. Do not silently run downloads in the host. Disconnecting a subscriber must never cancel a durable job. Only explicit cancellation or worker shutdown may cancel its execution context.
- Manage media subprocesses as job-specific process trees. Prevent orphaned writers and overlapping attempts during cancellation, shutdown or crash recovery. Browser exit, worker crash, user sign-out and OS shutdown are distinct scenarios. Persist recovery state for the latter cases.

## 4. Stack and repository

Use React, strict TypeScript, Vite, CRXJS or a verified maintained equivalent, Tailwind CSS, shadcn/ui where useful, Lucide icons and optional Zustand. Use idiomatic Go, contexts, bounded concurrency, structured logs, SQLite migrations, yt-dlp, FFmpeg and FFprobe. Use Vitest, Go tests and Playwright with extension-capable Chromium, plus real Windows Chrome for lifecycle verification.

Check current official documentation and version compatibility before pinning dependencies. Record tested versions, lockfiles, runtime requirements, licensing and update instructions. Check supported JavaScript runtime and extraction components for yt-dlp. Do not assume a single executable will support every provider.

Suggested layout follows. Adapt to an existing project while preserving process boundaries.

~~~text
extension/
  src/
    background/ content/ detection/ providers/ messaging/ overlay/
    popup/ downloads/ options/ components/ hooks/ stores/ types/ utils/
  public/ tests/ manifest.config.ts vite.config.ts package.json
native/
  cmd/host/ cmd/worker/
  internal/
    domain/ application/ messaging/ ipc/ extractor/ planner/
    downloader/ media/ repository/ config/ platform/windows/
  migrations/ tests/ go.mod
shared/protocol/
scripts/
installer/
test-fixtures/
  generator/ server/ media/ pages/ expected-results.json
docs/
~~~

Keep domain rules independent of transport and process execution. Introduce adapters where they enable real substitutions or tests. Avoid empty packages, unrelated rewrites and unused frameworks.

## 5. Chrome extension and detection

- Use Manifest V3 with top-level event listeners and recoverable state. Support service worker restart without losing jobs. No artificial keepalive timer, remote executable code or dependency on webRequestBlocking.
- Evaluate runtime, storage, scripting, tabs, webRequest, action, permissions, nativeMessaging, notifications and downloads APIs. Declare only necessary permissions and explain each. Offer optional per-site and all-site access. Respect exclusions and permission revocation. Explain when page or CDN access is missing.
- Inspect video, source, currentSrc, media metadata, dynamic players and accessible frames. Observe relevant permitted media, fetch, XHR and manifest requests. Use URL patterns, MIME, Content-Disposition, Content-Length, Content-Range and identifiers. Support extensionless media. Avoid equating a partial response length with total size.
- Do not assume webRequest provides response bodies. Retrieve authorized manifests separately with appropriate permissions. Filter unrelated traffic, previews and ads where reliably identifiable. Never record unrelated browsing activity.
- Maintain per-tab, frame, document, navigation generation and player identity. Merge duplicate observations using provider asset IDs, source relationships and validated metadata. Preserve meaningful URL parameters. Never merge distinct videos merely because they share a resolution or CDN.
- Handle SPA navigation, history changes, infinite scroll, source replacement, player removal, tab closure and multiple simultaneous players. Cancel stale discovery and ignore late results from previous navigations. Clear obsolete overlays and badges without cancelling accepted jobs.
- Use debounced MutationObserver, ResizeObserver and IntersectionObserver. Prioritize visible, playing or selected videos. Defer expensive discovery for off-screen players. Bound extraction concurrency, cache with expiry, coalesce identical work and throttle progress events. Avoid polling, full-page rescans, one native process per request and buffering large files in browser memory.

## 6. User experience

### Overlay and selector

Place a small icon and **Download this video** near the top right of the associated player. Isolate styles with Shadow DOM. Follow scroll, resize, theater and supported fullscreen changes without obscuring controls. Offer temporary hide and site disable. Fall back to the popup when overlay placement or player association is uncertain.

Show thumbnail, title, duration, recommended option, grouped resolutions in descending order, FPS, container, audio availability, language, size and merge status. Expand a resolution to show codecs, HDR/SDR, bitrate and distinct variants. Separate audio-only formats and label conversions. Show loading skeletons, refresh, error and unsupported states. Mark estimates explicitly and display Unknown for unavailable metadata. Keep portrait dimensions accurate. Never imply that silent video includes audio.

### Popup, manager and settings

- Badge counts distinct assets in the current tab. Popup shows thumbnails, titles, sources, durations, formats, active progress, refresh, site toggle, host and worker health, manager and settings links, and useful empty states.
- Manager shows queued, active, paused, failed, cancelled and completed jobs with filename, source, thumbnail, quality, bytes, speed, ETA, stage and error details. Distinguish video, audio, merging and verification. Report indeterminate progress when totals are unknown.
- Provide supported pause/resume, cancel, retry, open file, reveal folder, remove history entry and clear completed history. Removing history must not delete files. Rebuild the view from authoritative snapshots after reconnect.
- Persist directory, preferred quality, codec, container, language, highest-quality and MP4 preferences, confirmation, concurrency, retry limit, speed limit where supported, overlay position and visibility, exclusions, detection toggle, theme and history retention. Include dependency diagnostics.
- Provide keyboard navigation, focus handling, accessible labels, light/dark themes, concise errors and responsive layouts. Use original styling with restrained motion and consistent typography.

## 7. Protocol and durable job creation

Use chrome.runtime.connectNative from the extension service worker. Implement length-prefixed UTF-8 JSON over stdin/stdout with the Chrome Native Messaging framing rules. Handle partial reads, invalid frames and size limits. Reserve stdout exclusively for protocol messages. Send redacted diagnostics to stderr or local logs.

Define versioned schemas in shared/protocol with cross-language contract tests. Include protocol version, message type, request ID, job ID where applicable, event revision, typed payload and structured errors with retryability. Page long lists and bound message sizes. Never transport video bytes or arbitrary process commands through this protocol.

Support the following operations and events.

~~~text
GET_STATUS  CHECK_DEPENDENCIES  EXTRACT_VIDEO  LIST_FORMATS
START_DOWNLOAD  PAUSE_DOWNLOAD  RESUME_DOWNLOAD  CANCEL_DOWNLOAD
RETRY_DOWNLOAD  GET_DOWNLOADS  GET_DOWNLOAD_DETAILS
DOWNLOAD_PROGRESS  DOWNLOAD_STATUS_CHANGED
GET_SETTINGS  UPDATE_SETTINGS  OPEN_FILE  OPEN_FOLDER
~~~

- Separate request correlation from idempotency. Generate one idempotency key per user intent and preserve it through retries. Persist the key, normalized request fingerprint, selected formats and job in one transaction with a unique constraint. Acknowledge only after commit. Identical retries return the original job. Reject conflicting reuse.
- On reconnect, negotiate versions and retrieve a snapshot with a revision. Subscribe without an event gap, ignore stale events and resync on missing revisions. Never depend on event replay alone. Separate an in-flight extraction cancellation from cancellation of an accepted job.
- Return actionable errors for missing permissions, unsupported media, expired metadata, unavailable formats, missing dependencies, IPC failure, storage failure, merge failure and verification failure. Distinguish host connectivity from worker availability.

## 8. Extraction and download engine

Use a provider registry with explicit priority, fallback reasons and testable adapters for YtDlpExtractor, DirectMediaExtractor, HLSExtractor, DASHExtractor and GenericHTML5Extractor. Use structured provider JSON and supported progress templates. Avoid scraping unstable human-readable output. Treat protected-content decisions as terminal.

~~~go
type VideoExtractor interface {
    Name() string
    CanHandle(source VideoSource) bool
    Extract(ctx context.Context, source VideoSource) (*VideoMetadata, error)
}
~~~

Keep source identity separate from short-lived URLs. On expiry, refresh authorized metadata and re-resolve the exact choice. If equivalence cannot be proven, require a new selection. Do not silently switch variants, codecs, languages or quality.

Use bounded workers, streaming I/O, per-job temporary directories, sanitized paths, disk checks, collision-safe output naming and atomic finalization. Respect Retry-After, use bounded exponential backoff with jitter for transient failures and avoid retrying permanent errors. Resume only after validating range support, response status, byte offsets and source validators. Safely restart or offer recovery if the source changed.

Persist state, attempts, progress checkpoints, plan identity and errors. Define and test valid transitions for PENDING, EXTRACTING, QUEUED, DOWNLOADING, PAUSED, MERGING, VERIFYING, COMPLETED, FAILED and CANCELLED. Permit skipping MERGING for complete files. Require VERIFYING before COMPLETED. Track video/audio substeps. Retry and recovery must preserve job identity and prevent concurrent writers. Reconcile crashes between file publication and database commit. Clean up verified successful staging files and apply a documented cleanup policy to failed or cancelled jobs.

## 9. Security and privacy

Treat website input, metadata, manifests, filenames and messages as untrusted. Validate extension sender, allowed Native Messaging origins, schema, action, path and source. Keep privileged operations in extension-controlled contexts. Reject synthetic page-triggered download requests. Open files or folders by verified job ID only.

Use trusted absolute tool paths and explicit argument arrays with Go exec.CommandContext. Disable untrusted external configuration and arbitrary command or output-template injection. Validate redirects, DNS destinations, nested playlists, media resources and external-tool access. Restrict protocols and block local files, private/internal destinations and network shares from website-supplied input. Enforce equivalent restrictions on delegated fetches or decline unsafe sources. Isolate the loopback fixture allowlist to test builds.

Do not export credentials, collect cookies, log tokens or persist signed URLs in reports. Minimize stored personal data. Do not bypass DRM, paywalls or access controls. Do not weaken Chrome or Windows protections. Report limitations and dependency failures honestly.

## 10. Five mandatory verification gates

Copy the complete requirements and tests in this section into CRITICAL_CONSTRAINTS.md before implementing product features. Reference the same test IDs in the plan, tests, traceability matrix and reports. A visually correct menu, successful build or mock-only test cannot pass these gates.

### CRITICAL-01 — Quality discovery independent of playback

Separate detection, identity resolution, discovery, selection, planning, execution and output verification. Discover real variants using provider metadata, master playlists, DASH representations and available source information. A current request, videoHeight or the highest observed resolution is insufficient evidence of the complete set.

~~~typescript
interface VideoFormat {
  id: string
  sourceId: string
  width: number | null
  height: number | null
  fps: number | null
  container: string | null
  videoCodec: string | null
  audioCodec: string | null
  videoBitrate: number | null
  audioBitrate: number | null
  audioLanguage: string | null
  dynamicRange: string | null
  hasVideo: boolean
  hasAudio: boolean
  requiresMerge: boolean
  fileSize: number | null
  estimatedFileSize: number | null
  protocol: string
  available: boolean
}
~~~

Keep title, duration and thumbnail on the parent asset. Use an asset-scoped stable selector and preserve the selected ID end to end. Resolve it to a real provider format or representation. Never fabricate labels, duplicate a URL without a distinct valid selector, upscale, rename or silently downgrade to simulate a choice.

| ID | Required experiment and assertion |
| --- | --- |
| QD-01 | Start a controlled four-quality player at 480p. Expect exactly 360p, 480p, 720p and 1080p. Switch playback and rediscover the same set. Reject 1440p. |
| QD-02 | Select 1080p during 480p playback. Trace the ID through UI, IPC and worker. Verify 1920×1080 on disk. |
| QD-03 | Repeat for 360p and verify 640×360. A 720p-only asset must offer only 720p. |
| QD-04 | Exercise two variants sharing one height. Assert exact selected FPS and codec. Expire the URL and verify equivalent refresh or explicit reselection. |
| QD-05 | Repeat applicable checks on an authorized YouTube video and Short. Compare with independently inspected available formats. Record real platform coverage separately. |

### CRITICAL-02 — Correct picture and sound

Use an explicit plan. Extend this minimum model for job identity, expected duration, output type and variant metadata.

~~~go
type DownloadPlan struct {
    VideoFormatID string
    AudioFormatID string
    RequiresMerge bool
    OutputFormat  string
    Width         int
    Height        int
    ExpectedAudio bool
    AudioLanguage string
}
~~~

Check for progressive, split, genuinely silent and audio-only sources. Prefer compatible original streams and requested language. When split, resolve and download both streams, map them explicitly, merge using FFmpeg, check exit status, probe and decode the result before publication. Prefer stream copy. Offer a compatible container or explicit conversion when needed. Label MP3 conversion. Never append raw files, rename containers, synthesize silence or report a failed merge as successful.

- **AV-01** Verify progressive MP4 with sound skips unnecessary merging. Verify an audio-only job contains the selected audio.
- **AV-02** Merge separate 1080p and 2160p fixtures with real audio. Check dimensions, duration, synchronization and decoding. Keep temporary inputs until verification succeeds.
- **AV-03** Select among languages using distinct known tones. Measure the expected signal in decoded samples to catch silence or the wrong track. Test genuinely silent sources separately from missing required audio.
- **AV-04** Test incompatible containers, missing FFmpeg, nonzero merge exit, corrupt inputs, disk exhaustion and cancellation during merge. No invalid final file or false COMPLETED state may remain.

### CRITICAL-03 — Blob and MediaSource handling

Classify direct HTTP(S), complete browser Blob, MediaSource object URL, HLS, DASH, provider source and unknown. Do not infer the underlying type from the blob prefix alone. Correlate player, frame, navigation, authorized manifests and provider identity. Never send a blob URL to the native HTTP downloader or list MSE segments as videos.

- **BL-01** Exercise direct MP4 and a genuine complete MP4 Blob. For a readable Blob, use a bounded browser-side export or staged handoff when feasible. Disclose any tab dependency before transfer. Never label a browser-only export as a durable worker job. If unrecoverable, report the limitation.
- **BL-02** Use real MSE-based HLS and DASH players. Resolve the underlying media and verify completed files. Inspect native requests for unexpected blob URLs.
- **BL-03** Exercise two simultaneous players and source replacement. Verify isolated menus and downloads. When ambiguous, show an unassigned popup entry.
- **BL-04** Exercise an unresolvable blob and a simulated protected source. Present clear feedback and create no invalid job. Avoid whole-video buffering.

### CRITICAL-04 — Complete HLS and DASH assets

Model assets, manifests, representations, variant playlists, audio renditions, initialization segments and media segments separately. Prefer maintained parsers and downloaders. Never expose a playlist, first fragment or raw concatenation as a finished video.

- HLS must handle master and media playlists, variants, separate audio groups, relative references resolved against the containing playlist, initialization maps, ordering and supported discontinuities.
- DASH must handle MPD, BaseURL inheritance, adaptation sets, representations, initialization, SegmentTemplate, SegmentTimeline, timestamps and matching audio/video tracks.
- Reject unsupported encryption, DRM and unsupported live streams explicitly. Keep selected representation and audio identity throughout execution.

| ID | Required experiment and assertion |
| --- | --- |
| HL-01 | Generate a four-resolution HLS master with at least 100 segments in a selected rendition. Show one asset, four qualities and zero segment entries. |
| DS-01 | Repeat with DASH and separate audio representations. Test nested relative paths, initialization and timelines. |
| HD-02 | Download 720p and 1080p from each protocol. Verify dimensions, sound, first and final content markers, full duration and successful decoding. |
| HD-03 | Test malformed manifests, missing segments, 404, expired URLs, interrupted transfers and multiple assets. Retry only recoverable failures. Reject incomplete output. |

### CRITICAL-05 — Independent worker lifecycle

Use a slow, deterministic download long enough to observe progress through each disruption. Record job ID, worker PID, timestamps, bytes before and after, attempt count and final verification. Use an independent observer while the browser is closed. Confirm the disruption actually occurred. A restarted download or a cached progress value does not prove continuity.

| ID | Action | Required result |
| --- | --- | --- |
| LC-01 | Close the popup during transfer | Worker advances the same job. |
| LC-02 | Close the source tab | Job finishes without its content script. |
| LC-03 | Terminate the MV3 service worker, then wake it | Progress continues and the UI restores the current snapshot. |
| LC-04 | Disconnect and terminate the Native Host, then reconnect | Same worker and job, no duplicate transfer. |
| LC-05 | Fully exit Chrome, confirm browser and host processes are gone, then reopen Chrome | Bytes advance while Chrome is absent. Original job and correct status reappear. |
| LC-06 | Kill the worker mid-transfer and restart it | Reconcile interrupted jobs. Resume verified ranges or offer explicit recovery. No corrupt completion or orphan writer. |
| LC-07 | Submit simultaneous identical requests and retry after a lost acknowledgement | Exactly one durable job. Reject a different payload using the same key. |
| LC-08 | Terminate the worker around final publication and restart | Reconcile final file and state without overwriting or duplicating a valid output. |

Use an isolated test profile, dedicated test processes and a disposable environment for destructive lifecycle tests. Never terminate unrelated browser sessions. Test LC-05 on Windows with the real registered host and installed worker. A simulated transport disconnect cannot certify browser shutdown.

## 11. Deterministic test laboratory

Build a test-only Go loopback server and a PowerShell generator using FFmpeg. Include fixture pages, manifests, expected-results.json, reproducible generation commands, seed, media dimensions, frame rates, durations, languages, tones and start/end markers. Keep large generated assets out of version control. Set explicit tolerances before testing, accounting for frame intervals and audio encoder delay. Use independently defined expectations rather than deriving expected values from the downloaded file.

| Local route | Scenario |
| --- | --- |
| /test/progressive | Direct MP4 and WebM, including extensionless URLs |
| /test/multi-quality | Four resolutions with 480p initial playback |
| /test/video-only and /test/separate-av | Silent source, split streams and multilingual audio |
| /test/blob | Genuine Blob, MSE players and unresolved URL |
| /test/hls and /test/dash | Adaptive VOD with deterministic variant and segment counts |
| /test/multiple and /test/iframe | Duplicate requests, distinct players and permitted frames |
| /test/spa | Dynamic insertion, navigation and delayed obsolete responses |
| /test/slow-download | Throttled long transfer with independent byte counters |
| /test/interrupted and /test/no-range | Partial response, connection failure and unsupported resume |
| /test/expired and /test/corrupted | Expiry, refresh, truncation and invalid output |

Include fault injection for missing dependencies, disk failure, missing segments and lost acknowledgements. Use controlled tests for blocked destinations and rejected messages. Prevent fixture-only privileges from entering release builds.

Execute these checks on actual output paths with the matching container extension. Parse results and assert expected values programmatically. Check command exit codes and decoder errors. Metadata alone cannot prove integrity.

~~~powershell
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,codec_name,avg_frame_rate -of json "output.mp4"
ffprobe -v error -show_entries stream=index,codec_type,codec_name,width,height,duration:format=duration,size -of json "output.mp4"
ffmpeg -v error -xerror -i "output.mp4" -map "0:v?" -map "0:a?" -f null -
~~~

## 12. TDD and regression workflow

1. Define requirement IDs, inputs, outcomes, failure cases, tolerances and architecture constraints before coding.
2. Write tests and run them against the initial state. Record failures caused by missing behavior. Broken setup or compilation is no substitute for a functional failure. For previously working code, record the passing baseline and add a meaningful regression case.
3. Implement the smallest complete production path. Use real components for critical integration assertions. Mocks are useful for unit tests and fault injection only.
4. Run affected unit, integration, end-to-end and output checks. Fix defects at their source. Refactor and rerun regressions.
5. Record exact evidence and update traceability. Never silently delete, skip, weaken or rewrite a test to conceal a defect.

Cover URL/MIME classification, deduplication, sorting, audio matching, path safety, IPC framing, schema versions, caches, error handling, state transitions, race conditions, retries and migrations. Test extension-to-host-to-worker integration, SQLite restart, child exit, cancellation and output validation. Run browser flows through the actual extension UI. Run Go race checks where supported. Distinguish local fixture evidence, Windows integration evidence and live provider evidence.

## 13. Acceptance criteria

| ID | Observable pass condition |
| --- | --- |
| AC-01 | HTML5 video is detected automatically and has an associated button on a supported page. |
| AC-02 | Playback at 480p reveals every available quality in the four-format fixture. |
| AC-03 | During 360p playback, choosing 1080p produces a verified 1920×1080 file. |
| AC-04 | Split streams produce complete, playable picture and selected sound. |
| AC-05 | Multiple players have correctly associated options and downloads. |
| AC-06 | SPA changes remove stale entries and discover the new asset without reload. |
| AC-07 | Accepted worker downloads survive popup, tab, service worker, host and Chrome closure. |
| AC-08 | Unsupported media gives a clear explanation without invalid options or crashes. |
| AC-09 | Missing host, worker, FFmpeg or provider dependencies show actionable diagnostics. |
| AC-10 | Duplicate observations and segments produce one entry per logical asset. |
| AC-11 | A 720p-only source never offers 1080p or higher. |
| AC-12 | Transient failures follow the configured retry policy and exhausted retries show recovery options. |

## 14. Definition of done and project records

Before main implementation, create or update these root files. Merge relevant instructions into existing files without erasing other guidance.

| File | Required contents |
| --- | --- |
| AGENTS.md | Direct future sessions to read this prompt, all five constraints, current plan and evidence before related changes. |
| ARCHITECTURE.md | Process ownership, lifecycle, IPC schemas, trust boundaries, persistence and recovery decisions. |
| IMPLEMENTATION_PLAN.md | Living phase checklist, dependencies, next executable step and feature status. |
| CRITICAL_CONSTRAINTS.md | Complete five gates, prohibitions, tests and expected results from section 10. |
| TEST_PLAN.md | Fixtures, test IDs, commands, expected outputs and prerequisites. |
| VERIFICATION_REPORT.md | Actual outcomes and evidence for every phase, including failures and blockers. |
| REQUIREMENTS_TRACEABILITY.md | Map every AC and CRITICAL ID to components, files, test IDs, commands, evidence and status. |

Use feature states NOT_STARTED, IN_PROGRESS, IMPLEMENTED_UNVERIFIED, BLOCKED, FAILED_VERIFICATION and VERIFIED. Only VERIFIED counts as complete. Test outcomes are PASS, FAIL, BLOCKED or NOT_RUN. Mark missing evidence accurately. Invalidate stale evidence when affected code or dependencies change.

A verified feature requires complete implementation, successful builds, type checking, linting, relevant unit/integration/end-to-end tests, applicable critical gates, output checks, failure tests, regression coverage and updated documentation. No critical placeholders or production mock data. The whole project cannot be reported verified while any mandatory gate remains unverified.

Use this report schema and populate it only from observed runs. Include run timestamp, code revision or working-tree identifier, OS, browser and tool versions. Redact secrets.

| Requirement | Test ID | Command or steps | Expected | Actual | Evidence path | Result | Remaining risk |
| --- | --- | --- | --- | --- | --- | --- | --- |

## 15. Implementation roadmap

| Phase | Work and exit evidence |
| --- | --- |
| 0. Research and design | Inspect repository, check official Chrome, Go, yt-dlp and FFmpeg documentation, identify platform limits, write project records, design fixtures and risk experiments. |
| 1. Foundation and feasibility | Build both Go executables and extension shell. Establish bidirectional IPC, diagnostics, durable job creation and fixture server. Prototype independent lifecycle, quality selection, split A/V merge, Blob/MSE resolution, HLS/DASH and FFprobe assertions. Write FEASIBILITY_REPORT.md with observed results, blockers and mitigation. |
| 2. Detection | Implement observer, dynamic pages, reliable deduplication, overlay, popup and direct MP4/WebM jobs. Verify AC-01, AC-05, AC-06 and AC-10. |
| 3. Format selection | Complete provider extraction, YouTube and Shorts tests, dropdown, exact selectors, language choice, merging and audio-only. Execute CRITICAL-01 and CRITICAL-02. |
| 4. Adaptive media | Complete HLS, DASH, Blob/MSE, iframe and generic player support. Execute CRITICAL-03 and CRITICAL-04. |
| 5. Durable manager | Complete queue, history, concurrency, progress, retry, cancellation, supported pause/resume and crash recovery. Repeat all CRITICAL-05 tests against installed binaries. |
| 6. UI and coverage | Finish settings, diagnostics, accessibility, dark mode, performance and extended provider checks. Update compatibility matrix. |
| 7. Release | Run clean-install and uninstall tests, full regression suite, all acceptance criteria, critical gates, packaging and documentation. Report every unverified item. |

After every phase run builds, lint, type checks and relevant tests. Fix failures and update records before moving on. Phase 1 prototype evidence does not replace final production-path tests.

## 16. Windows installation and packaging

Provide documented PowerShell scripts for prerequisites, dependency setup, fixture generation, extension build, host build, worker build, per-user worker startup registration, host registration, diagnostics, tests, release packaging, unregister and uninstall. Include a single documented command to run the available regression suite and a separate real-Windows lifecycle suite.

Document how to load the unpacked build in chrome://extensions, identify the extension ID, generate the exact allowed_origins entry, register the host for the current user, start the independent worker, verify both connections and perform a first download. Detect incorrect IDs and missing executables. Test paths with spaces and non-ASCII characters. Explain how to update external tools and verify trusted releases.

Keep installation reversible. Remove only project-owned registrations and startup entries. Preserve user downloads. Make history cleanup explicit. Review third-party licenses before bundling binaries. Do not publish or assume Chrome Web Store eligibility.

## 17. Required deliverables

- Functional extension source and build output, two Go applications, shared protocol schemas, SQLite migrations and reproducible build configuration.
- Windows setup, diagnostics, test, release and uninstall scripts. Include release artifacts when buildable and report any missing platform validation.
- Unit, integration, browser and lifecycle suites, fixture generator, test server and expected results.
- All section 14 records, FEASIBILITY_REPORT.md, README.md, SECURITY.md, TROUBLESHOOTING.md and COMPATIBILITY.md. Include setup, dependency versions, common failures, recovery and limits.
- In COMPATIBILITY.md distinguish verified, partial, unsupported and untested sources. Record tested date, environment, detection, format enumeration, actual download and output validation separately.
- In AUDIT mode also produce INDEPENDENT_AUDIT_REPORT.md.

## 18. Final response for each run

Report the mode, work performed, runnable commands, artifact paths, test outcomes, five gate statuses, remaining risks and first unresolved step. Separate tested results from design intent. State clearly if Windows Chrome, a real provider or a dependency was unavailable. Never claim a browser test passed because a local mock passed. Continue all feasible work within the selected mode before returning.

## 19. Optional prompts for later Codex sessions

The following blocks are examples for the operator. Execute only the mode selected for this invocation.

### First session focused on feasibility

~~~text
Read StreamCatch_Master_Prompt.md in full and run FOUNDATION mode.
Prioritize working prototypes of the five critical paths, especially closing Chrome while an accepted download continues. Produce the project records, fixtures and feasibility report. Stop after phases 0 and 1 with actual evidence and unresolved risks.
~~~

### Resume one phase

~~~text
Read StreamCatch_Master_Prompt.md and run CONTINUE mode. Read AGENTS.md and all section 14 records. Inspect the working tree and current tests. Resolve prior failures, complete the next unfinished phase, run regressions and update all relevant evidence. Preserve previously verified behavior.
~~~

### Complete remaining work

~~~text
Read StreamCatch_Master_Prompt.md and run FULL mode. Resume from the earliest unfinished milestone. Continue through all remaining implementation, testing, packaging and documentation within the available environment. Distinguish verified results from outstanding target-platform checks.
~~~

### Independent review in a fresh session

~~~text
Read StreamCatch_Master_Prompt.md and run AUDIT mode. Treat prior status claims as unverified. Inspect production paths and test assertions independently. Reproduce all five critical gates, including exact selected format, real audio content, Blob resolution, full adaptive media duration and worker continuity after Chrome exits. Inspect mock leakage, hardcoded labels, false success states and tests that merely repeat implementation assumptions.

Write INDEPENDENT_AUDIT_REPORT.md. For each finding include severity, requirement ID, file and line, root cause, reproduction steps, expected and actual behavior, evidence and recommended fix. Record the pre-fix evidence first. Then fix confirmed defects, add regression tests, rerun affected gates and update project records. Identify anything that could not be independently verified.
~~~
