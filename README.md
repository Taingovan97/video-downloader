# StreamCatch

A Windows video downloader: a Chrome extension, a small Native Messaging host and an independent download worker. Download only media you are allowed to save.

YouTube videos and Shorts, direct MP4/WebM and unencrypted HLS/DASH can be downloaded in the quality and sound language you choose. Downloads continue when Chrome is closed.
Tested sources: `COMPATIBILITY.md`. Problems: `TROUBLESHOOTING.md`. Access and data: `SECURITY.md`. State of the project: `VERIFICATION_REPORT.md`.

## Install from the package

Needs Windows 10/11 x64 and Chrome 127 or newer. YouTube also needs Node.js 24.

1. Extract `StreamCatch-<version>-windows-x64.zip` and open PowerShell in the extracted folder.
2. Run the two scripts. If Windows refuses to run them, put `powershell -ExecutionPolicy Bypass -File` in front of each.

   ```powershell
   scripts\setup-tools.ps1                  # downloads ffmpeg and yt-dlp from their publishers and checks them
   scripts\install.ps1 -RegisterStartup     # without -RegisterStartup the worker does not start at sign-in
   ```
3. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select `%LOCALAPPDATA%\StreamCatch\app\extension`. The extracted folder is no longer needed.

To update, run the same two scripts of the new package and press the reload button of StreamCatch on `chrome://extensions`. History and settings stay.

### Check both connections

Run `%LOCALAPPDATA%\StreamCatch\app\scripts\doctor.ps1`, or press **Check now** under Diagnostics in the manager. Both ask the worker through the host, as Chrome does.

The extension ID is fixed by a public key and must be the one in `extension\identity.json`; Chrome shows it on `chrome://extensions`. `install.ps1` writes it as `allowed_origins` into the registered manifest (`com.streamcatch.host.json` in the installation folder). If Chrome shows another ID, run `install.ps1 -ExtensionId <id>`.

### Update ffmpeg or yt-dlp

Only take them from the releases of `yt-dlp/yt-dlp` and `GyanD/codexffmpeg` on GitHub. Copy the address and the SHA-256 value from the release page into `scripts\setup-tools.ps1`, change both together, then run `setup-tools.ps1 -Force` and `install.ps1`.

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
scripts\package.ps1                # dist\package\StreamCatch-<version>-windows-x64.zip
scripts\test.ps1                   # everything; the last group needs the internet
scripts\test.ps1 -Suite unit       # without Chrome
```

Browser suites open a separate Chrome window with a temporary profile and remove their registrations afterwards. The `package` suite installs to the real place and removes everything again; it refuses to run if StreamCatch is installed already.

This project has no licence of its own yet. Licences of the parts it contains are in `THIRD_PARTY_LICENSES.txt` in the package.
