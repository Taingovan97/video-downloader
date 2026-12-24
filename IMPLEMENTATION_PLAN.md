# Implementation plan

Living checklist. States: NOT_STARTED, IN_PROGRESS, IMPLEMENTED_UNVERIFIED, BLOCKED, FAILED_VERIFICATION, VERIFIED.

| Phase | Status | Notes |
| --- | --- | --- |
| 0. Research and design | Done | Records, fixtures, risk experiments |
| 1. Foundation and feasibility | Done | `FEASIBILITY_REPORT.md`; not a certification of any gate |
| 2. Detection | VERIFIED | AC-01, AC-05, AC-06 and AC-10 on local fixtures; see `VERIFICATION_REPORT.md` for what was not run |
| 3. Format selection and providers | VERIFIED | CRITICAL-01 and CRITICAL-02, AC-02, AC-03, AC-04, AC-11; YouTube with two real videos. See `VERIFICATION_REPORT.md` for what was not run |
| 4. Adaptive media | VERIFIED | CRITICAL-03 and CRITICAL-04, AC-08; one real HLS site. See `VERIFICATION_REPORT.md` for what was not run |
| 5. Durable manager | VERIFIED | CRITICAL-05, AC-07, AC-12; also with the installed release build. See `VERIFICATION_REPORT.md` for what was not run |
| 6. UI and coverage | VERIFIED | AC-09; settings, accessibility, themes, performance; four more real sources |
| 7. Release | VERIFIED, with open items | Clean install, update and uninstall of the package at the real place; `StreamCatch-Setup.exe`. Open: see below |

**Next executable step:** on a machine where signing out is no problem, run `install.ps1 -RegisterStartup`, sign out and in, then `doctor.ps1`. This is the only part of CRITICAL-05 that no run has covered.

## Open

- Needs a person or another machine: a fresh sign-in; Chrome's permission prompt; a really full disk; power loss; a screen reader; `go test -race` (needs a C compiler).
- Needs a decision of the owner: a licence for the project, a private contact in `SECURITY.md`, code signing.
- Not supported: AES-128, live streams, DASH with xlink, sections of different picture size (refused only after the transfer).
- Ideas: Windows notifications, several segments at a time for slow servers, more providers.
