# Feasibility report: phases 0 and 1

**Conclusion: all five critical paths are feasible with the planned architecture.** Each was exercised through working code against local
fixtures, and paths 1 to 5 through installed Chrome with the registered host and an independent worker. No mandatory gate is certified yet: phase 1
evidence does not replace the phase 3 to 5 production tests, and provider downloads (part of QD-05) do not exist yet.

Run: 2026-12-24 01:45 +07:00 (18:45 UTC on 2026-12-23). Source tree hash `7ca3ca646236123e`. Windows 11 Pro 10.0.26100, Chrome 159.0.8154.113, Go 1.25.5, Node 24.6.0, ffmpeg 9.1, yt-dlp 2026.12.12.
Evidence: `docs/evidence/`. Reproduce with `scripts\test.ps1` (about one minute).

| Path | Prototype result | Observed |
| --- | --- | --- |
| CRITICAL-01 quality discovery | Works for HLS, DASH and direct files | While 480p played, exactly 360/480/720/1080 were offered; the 1080p choice kept its ID through menu and worker and produced 1920x1080. Playback quality did not change. |
| CRITICAL-02 picture and sound | Works | Separate streams merged by stream copy; 440 Hz and 880 Hz tracks told apart in decoded samples; A/V marker offset within 0.1 s. |
| CRITICAL-03 Blob and MediaSource | Works, with limits | MSE players resolve through observed manifests. Similar players are reported as ambiguous. Complete Blobs are saved by the browser and need the tab. |
| CRITICAL-04 HLS and DASH | Works for unencrypted single-period VOD | 102-segment renditions downloaded with start marker, end marker, full duration and complete decoding. |
| CRITICAL-05 lifecycle | Works | One transfer continued through closing popup and tab, killing the service worker and host, and a full exit of the test Chrome. Same worker PID, one attempt, one HTTP transfer. |

## CRITICAL-05 in detail

The fixture server counted bytes independently. With the test Chrome gone (10 processes before, 0 during; 0 host processes), the count kept rising; exact figures are in
`e2e-lifecycle.json`. The finished file matched the source SHA-256. After killing the worker mid-transfer, the restarted worker resumed with an HTTP range request.

"Chrome closed" means every process of the isolated test profile. The developer's own Chrome stayed open and was not touched.

## What the prototypes changed

| Finding | Consequence |
| --- | --- |
| ffmpeg silently skipped an HTML error page served as a segment, and the file still passed duration and decode checks | Every segment must begin like media (`CORRUPT_SEGMENT`) |
| Signed manifests give child playlists a new query on each request, so one video looked like three | Children are also matched by path when paths are unique in the master |
| The snapshot reply could be overtaken by an event | Reply is queued under the same lock |
| Hosts such as `2130706433` were stopped only by a DNS failure | Refused explicitly |
| `uninstall.ps1` hid a failure to delete a briefly locked executable | It retries and reports; every suite checks the result |
| Installed Chrome does not take extensions from the command line | Tests load them over the DevTools pipe |

## Limits and risks

| Risk | Effect | Mitigation or next step |
| --- | --- | --- |
| Provider downloads are not implemented; only YouTube format listing works | QD-05 incomplete, no Shorts test | Phase 3. yt-dlp must fetch by exact format ID, and its network access stays limited to listed hosts. |
| Verification cannot see a gap inside a stream if every segment looks valid | A server that omits data without an error could produce a file with a jump | Phase 4: compare packet timestamps with the plan |
| Audio and video that start at different times are both shifted to zero | Possible sync error on unusual sources | Phase 4: fixture with offset start times |
| HLS discontinuities and changing init data, multi-period DASH, SegmentList, AES-128 and live are refused | Clear error, no download | Phase 4 for discontinuities; live is a later enhancement |
| Players are matched to manifests by duration (within 1 s) | Equal durations are reported as ambiguous, not guessed | Popup selection exists |
| Sign-in startup: only the registry entry was tested, not a real sign-in | Unknown until tested | Manual check below |
| Go race detector needs a C compiler, which is absent | Data races not checked by tool | Install a C toolchain and run `go test -race` |
| Disk exhaustion was injected, not produced on a full volume | Real behaviour likely but unproven | Small virtual disk in phase 5 |
| Power loss was not tested | Partial file could contain stale data | Full decode before publication; corrupt staging is discarded |
| ffmpeg "essentials" is a GPL build | Bundling has licence duties | Review before phase 7; currently downloaded, not redistributed |

## Blocked or not run

| Check | Result | How to run it |
| --- | --- | --- |
| Worker starts after a fresh sign-in | NOT_RUN: would end the user's session | `install.ps1 -RegisterStartup`, sign out and in, then `worker.ps1 -Action Status` |
| Release extension on a public site, including the permission prompt | NOT_RUN: needs a person to answer the prompt | README, "First download" |
| YouTube Short; any YouTube download | NOT_RUN: not implemented | Phase 3 |
| Go race checks | BLOCKED: no C compiler | `go test -race -tags testfixtures ./...` |
