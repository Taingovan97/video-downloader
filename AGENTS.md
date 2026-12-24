# Instructions for agents working on StreamCatch

Before changing anything, read in this order:

1. `StreamCatch_Master_Prompt.md` – the specification. Use the mode the user names.
2. `CRITICAL_CONSTRAINTS.md` – five mandatory gates. No change may weaken them.
3. `IMPLEMENTATION_PLAN.md` – current phase, feature status, next executable step.
4. `VERIFICATION_REPORT.md` and `REQUIREMENTS_TRACEABILITY.md` – what has actually been observed.
5. `ARCHITECTURE.md` – process ownership and trust boundaries.

Rules:

- Only `VERIFIED` means complete, and it needs evidence from an executed run in `docs/evidence/`. Blocked or unrun is never a pass.
- Changing code invalidates the evidence that depended on it. Rerun, then update the report.
- Never delete, skip or loosen a test to hide a defect.
- The native host never owns jobs, SQLite or media processes. The worker does.
- Correlation rules live in `extension/src/detection/page.ts`. Change them with a failing unit test first; browser timing alone will not reproduce races reliably.
- yt-dlp only resolves formats, and only for addresses built by `CanonicalProviderURL`. Never hand it a page address or use it to download.
- Live tests use only videos with a Creative Commons licence, which the test checks.
- Timing across sections is decided in `native/internal/media/timeline.go` from measured timestamps. Never join sections by their nominal length alone.
- Test pages must also cover media on another host than the page (`localhost` instead of `127.0.0.1`).
- A runner changes its job only through `step`, which refuses once the runner was told to stop. Using `update` there brings back races between pause and resume.
- Removing history must never delete a finished file.
- Preferences change order and recommendation. They never hide a format or replace a chosen one.
- `install.ps1` must record every file it places; update and uninstall touch only recorded files.
- `StreamCatch-Setup.exe` only runs the scripts of the package. Put new installation steps into the scripts, so both ways stay the same.
- The `package` suite uses the real installation place. Never weaken its check for an existing installation.
- Never pass a `blob:` URL to the worker. Never list segments as videos.
- Loopback access exists only in binaries built with `-tags testfixtures`. Release builds must refuse it.
- Browser tests use an isolated profile. Never terminate the user's Chrome; stop only PIDs the test started.
- Never log or report signed URLs, cookies or tokens.
- No attempts to bypass DRM, paywalls or access controls.
