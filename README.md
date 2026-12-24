# StreamCatch

A Windows video downloader: a Chrome extension, a small Native Messaging host and an independent download worker. Download only media you are allowed to save.

YouTube videos and Shorts, direct MP4/WebM and unencrypted HLS/DASH can be downloaded in the quality and sound language you choose. Downloads continue when Chrome is closed.
Tested sources: `COMPATIBILITY.md`. Problems: `TROUBLESHOOTING.md`. Access and data: `SECURITY.md`. State of the project: `VERIFICATION_REPORT.md`.

## Install

Needs Windows 10/11 x64, Chrome 127 or newer and the internet. YouTube also needs Node.js 24.

1. Download `StreamCatch-Setup.exe` from the [releases](https://github.com/Taingovan97/video-downloader/releases), run it and choose **Install**. It downloads ffmpeg and yt-dlp from their publishers and checks them, installs for the current user without administrator rights, and tests every part. The program is not signed: if Windows shows a blue warning, compare the file with its `.sha256`, then choose **More info** and **Run anyway**.
2. In its last window press **Open Chrome**, then Ctrl+V and Enter. Turn on **Developer mode**.
3. Press **Copy the folder of the extension**, choose **Load unpacked** in Chrome, press Ctrl+V and choose **Select Folder**. Chrome does not let any program do this step.

To update, run the newer `StreamCatch-Setup.exe` and press the reload button of StreamCatch on `chrome://extensions`. History and settings stay. To remove StreamCatch, use Windows' list of installed apps, then remove the extension in Chrome.

`StreamCatch-Setup.exe -quiet` installs without a window and ends with code 0 if everything works; `-no-startup` leaves out the start at sign-in. The log is `%TEMP%\StreamCatch-Setup.log`.

### Install with the scripts

The installer runs the scripts of `StreamCatch-<version>-windows-x64.zip`. They can also be run by hand, from the extracted folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-tools.ps1
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -RegisterStartup     # without -RegisterStartup the worker does not start at sign-in
```

Then load `%LOCALAPPDATA%\StreamCatch\app\extension` in Chrome as above. The extracted folder is no longer needed.

### Check both connections

Run `%LOCALAPPDATA%\StreamCatch\app\scripts\doctor.ps1`, or press **Check now** under Diagnostics in the manager. Both ask the worker through the host, as Chrome does.

The extension ID is fixed by a public key and must be the one in `extension\identity.json`; Chrome shows it on `chrome://extensions`. `install.ps1` writes it as `allowed_origins` into the registered manifest (`com.streamcatch.host.json` in the installation folder). If Chrome shows another ID, run `install.ps1 -ExtensionId <id>`.

### Update ffmpeg or yt-dlp

Only take them from the releases of `yt-dlp/yt-dlp` and `GyanD/codexffmpeg` on GitHub. Copy the address and the SHA-256 value from the release page into `scripts\setup-tools.ps1` and change both together. For ffmpeg also change the values of `ffmpeg.exe` and `ffprobe.exe` from that verified archive, then run `setup-tools.ps1 -Force` and `install.ps1`.

## Use

1. Open a page with a video, click the StreamCatch icon and choose **Find videos on this site**. **Allow on all sites** is in the settings.
2. Use **Download this video** on the player, or choose a format in the popup and press **Download**. Each row is a resolution; **more** shows other codecs and frame rates. Files go to `Downloads\StreamCatch`.
3. **All downloads and settings** in the popup opens the manager: pause, resume, retry, open files, clear the list; folder, number at once, retries, speed limit, how long entries are kept; preferred quality, file type, codec and sound language; confirmation, button, colours, excluded sites; diagnostics.

## Scripts

Installed copies are in `%LOCALAPPDATA%\StreamCatch\app\scripts`.

| Script | Purpose |
| --- | --- |
| `doctor.ps1` | Checks the installation and names remedies. `-Build` checks the programs needed for building |
| `worker.ps1 -Action Start, Stop, Status, Register, Unregister` | Controls the worker and its start at sign-in |
| `uninstall.ps1` | Reverses the installation and keeps downloads; `-RemoveHistory` also deletes history and settings. Remove the extension on `chrome://extensions` |

## Build and test

Needs also Go 1.25+ and Node.js 24.

```powershell
scripts\setup-tools.ps1
npm ci --prefix extension; npm ci --prefix tests
scripts\doctor.ps1 -Build
scripts\build.ps1                  # dist\release and dist\test
scripts\package.ps1                # dist\package\StreamCatch-Setup.exe and the zip; needs the internet the first time
scripts\test.ps1                   # everything; the last group needs the internet
scripts\test.ps1 -Suite unit       # without Chrome
```

Browser suites open a separate Chrome window with a temporary profile and remove their registrations afterwards. The `package` suite installs to the real place and removes everything again; it refuses to run if StreamCatch is installed already. The `setup` suite tests the installer in a place of its own and leaves an installation alone.

StreamCatch is under the [MIT licence](LICENSE). Licences of the parts it contains are in `THIRD_PARTY_LICENSES.txt` in the package. ffmpeg (GPL) and yt-dlp are not part of it; the installer downloads them from their publishers.

Download only videos that you are allowed to save. StreamCatch does not get around DRM, paywalls or access controls.
