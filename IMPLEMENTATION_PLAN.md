# Implementation plan

Living checklist. States: NOT_STARTED, IN_PROGRESS, IMPLEMENTED_UNVERIFIED, BLOCKED, FAILED_VERIFICATION, VERIFIED.

| Phase | Status | Notes |
| --- | --- | --- |
| 0. Research and design | Done | Records, fixtures, risk experiments |
| 1. Foundation and feasibility | Done | `FEASIBILITY_REPORT.md`; not a certification of any gate |
| 2. Detection | NOT_STARTED | Basic detection exists as a prototype |
| 3. Format selection and providers | NOT_STARTED | Depends on 2 |
| 4. Adaptive media | NOT_STARTED | Depends on 3 |
| 5. Durable manager | NOT_STARTED | Depends on 1 |
| 6. UI and coverage | NOT_STARTED | |
| 7. Release | NOT_STARTED | |

**Next executable step (phase 2):** add `/test/spa` and `/test/iframe` fixtures and failing browser tests for AC-06: inserted players, history navigation, late results from an earlier page,
removed players. Then add navigation generations to the background registry.

## Carried forward

- Phase 2: IntersectionObserver for off-screen players; videos inside open shadow roots; site exclusions.
- Phase 3: yt-dlp downloads by exact ID, YouTube video and Short (QD-05).
- Phase 4: A/V start offsets, HLS discontinuities, multi-period DASH, timestamp gap check, expiry of a signed *master* playlist.
- Phase 5: pause and resume, open file and folder, settings changes, history removal, full manager page, retry intent that survives a service worker restart.
- Phase 6: Tailwind and shared components, missing-host diagnostics test, accessibility review.
- Requests that answer `NOT_IMPLEMENTED` today: PAUSE_DOWNLOAD, RESUME_DOWNLOAD, UPDATE_SETTINGS, OPEN_FILE, OPEN_FOLDER, and provider downloads.
