# Implementation plan

Living checklist. States: NOT_STARTED, IN_PROGRESS, IMPLEMENTED_UNVERIFIED, BLOCKED, FAILED_VERIFICATION, VERIFIED.

| Phase | Status | Notes |
| --- | --- | --- |
| 0. Research and design | Done | Records, fixtures, risk experiments |
| 1. Foundation and feasibility | Done | `FEASIBILITY_REPORT.md`; not a certification of any gate |
| 2. Detection | VERIFIED | AC-01, AC-05, AC-06 and AC-10 on local fixtures; see `VERIFICATION_REPORT.md` for what was not run |
| 3. Format selection and providers | VERIFIED | CRITICAL-01 and CRITICAL-02, AC-02, AC-03, AC-04, AC-11; YouTube with two real videos. See `VERIFICATION_REPORT.md` for what was not run |
| 4. Adaptive media | VERIFIED | CRITICAL-03 and CRITICAL-04, AC-08; one real HLS site. See `VERIFICATION_REPORT.md` for what was not run |
| 5. Durable manager | NOT_STARTED | Next |
| 6. UI and coverage | NOT_STARTED | |
| 7. Release | NOT_STARTED | |

**Next executable step (phase 5):** write failing tests for pause and resume, removing history without deleting files, and the refresh limit on long transfers.
Then the manager page, and repeat CRITICAL-05 against installed binaries.

## Carried forward

- Phase 5: refresh limit (5 per stream) that resets after progress, for very long transfers with short-lived links; pause and resume, open file and folder, settings changes, history removal, full manager page, retry intent that survives a service worker restart.
- Phase 6: Tailwind and shared components, missing-host diagnostics test, accessibility review, overlay for fullscreen players inside shadow roots, exclusion list in settings, preferred quality, language and container, MP3 conversion (labelled), a real video with several sound languages, a real DASH site, sections of different picture size (refused only after the transfer today).
- Requests that answer `NOT_IMPLEMENTED` today: PAUSE_DOWNLOAD, RESUME_DOWNLOAD, UPDATE_SETTINGS, OPEN_FILE and OPEN_FOLDER.
