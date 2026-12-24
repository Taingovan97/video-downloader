# StreamCatch

A Windows video downloader: a Chrome extension, a small Native Messaging host and an independent download worker. Download only media you are allowed to save.

**Status: phase 5 of 7 (durable manager) is complete.** YouTube videos and Shorts, direct MP4/WebM and unencrypted HLS/DASH can be downloaded in the quality and sound language you choose, also from streams with inserted sections.
Tested sources: `COMPATIBILITY.md`. Open work: `IMPLEMENTATION_PLAN.md`.

## Build and test

Needs Windows 10/11 x64, Go 1.25+, Node 24 and Chrome.

```powershell
scripts\setup-tools.ps1                      # pinned ffmpeg, ffprobe, yt-dlp, checked by SHA-256
npm ci --prefix extension; npm ci --prefix tests
scripts\build.ps1                            # dist\release and dist\test
scripts\test.ps1                             # everything, about three minutes; live and installed need internet and download about 140 MB
scripts\test.ps1 -Suite unit                 # without Chrome
```

Browser suites open a separate Chrome window with a temporary profile and remove their registrations afterwards.

## First download

1. `scripts\install.ps1` copies host and worker to `%LOCALAPPDATA%\StreamCatch\app`, registers the host for your account and starts the worker. Add `-RegisterStartup` to start it at sign-in.
2. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select `dist\release\extension`. The ID must be the one in `extension\identity.json`; otherwise rerun `install.ps1 -ExtensionId <id>`.
3. Open a page with a video, click the StreamCatch icon and choose **Find videos on this site**.
4. The badge shows how many videos were found. Use **Download this video** on the player, or pick an entry in the popup. Each row is a resolution; **more** shows other codecs and frame rates. Files go to `Downloads\StreamCatch`.
5. **All downloads and settings** in the popup opens the manager: pause, resume, retry, open files, clear the list, and set folder, number at once, retries and speed limit. Downloads continue when Chrome is closed.
6. To stop detection on a site, clear **Find videos on …** in the popup or use **Turn off** in the button's menu. **Allow access** in the popup covers players embedded from another site.

`scripts\worker.ps1 -Action Status` shows worker, startup and registration. The log is `%LOCALAPPDATA%\StreamCatch\data\worker.log`.
`scripts\uninstall.ps1` reverses the installation and keeps your downloads; `-RemoveHistory` also deletes the history.
