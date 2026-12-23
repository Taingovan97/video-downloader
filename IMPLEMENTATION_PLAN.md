# Implementation plan

Living checklist. States: NOT_STARTED, IN_PROGRESS, IMPLEMENTED_UNVERIFIED, BLOCKED, FAILED_VERIFICATION, VERIFIED.

| Phase | Status | Notes |
| --- | --- | --- |
| 0. Research and design | Done | Records, fixtures, risk experiments |
| 1. Foundation and feasibility | Done | `FEASIBILITY_REPORT.md`; not a certification of any gate |
| 2. Detection | VERIFIED | AC-01, AC-05, AC-06 and AC-10 on local fixtures; see `VERIFICATION_REPORT.md` for what was not run |
| 3. Format selection and providers | NOT_STARTED | Depends on 2 |
| 4. Adaptive media | NOT_STARTED | Depends on 3 |
| 5. Durable manager | NOT_STARTED | Depends on 1 |
| 6. UI and coverage | NOT_STARTED | |
| 7. Release | NOT_STARTED | |

**Next executable step (phase 3):** write failing worker tests for provider downloads by exact yt-dlp format ID (video, audio and merge), using the same plan and verification as other sources.
Then recognize YouTube watch pages and Shorts in the extension by video ID, and run QD-05.

## Carried forward

- Phase 3: yt-dlp downloads by exact ID, YouTube video and Short (QD-05).
- Phase 4: A/V start offsets, HLS discontinuities, multi-period DASH, timestamp gap check, expiry and reissue of a signed *master* playlist (can show two entries today).
- Phase 5: pause and resume, open file and folder, settings changes, history removal, full manager page, retry intent that survives a service worker restart.
- Phase 6: Tailwind and shared components, missing-host diagnostics test, accessibility review, overlay for fullscreen players inside shadow roots, exclusion list in settings.
- Requests that answer `NOT_IMPLEMENTED` today: PAUSE_DOWNLOAD, RESUME_DOWNLOAD, UPDATE_SETTINGS, OPEN_FILE, OPEN_FOLDER, and provider downloads.
