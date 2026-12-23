# Critical constraints

Copied in full from section 10 of `StreamCatch_Master_Prompt.md`, which stays authoritative. Test IDs here are the same IDs used in
`TEST_PLAN.md`, `REQUIREMENTS_TRACEABILITY.md`, `VERIFICATION_REPORT.md` and in test names.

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

