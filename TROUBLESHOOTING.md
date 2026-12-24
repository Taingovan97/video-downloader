# Troubleshooting

Start with one of these. Both name what is missing and what to do:

- **All downloads and settings** in the popup, then **Diagnostics**, **Check now**
- `%LOCALAPPDATA%\StreamCatch\app\scripts\doctor.ps1`, which also works if the extension cannot connect

If Windows refuses to run scripts, start them with `powershell -ExecutionPolicy Bypass -File <script>`. This applies to that one run only.

## Connection

| Message | Cause | Remedy |
| --- | --- | --- |
| The StreamCatch helper is not installed | Chrome has no registration | Run `scripts\install.ps1` |
| The helper belongs to an extension with another ID | The extension was loaded in a way that changed its ID | Run `scripts\install.ps1 -ExtensionId <id>` with the ID from `chrome://extensions`. The message contains the full command |
| Windows could not start the helper | Program missing, or blocked by a virus scanner | Run `install.ps1` again; check the scanner's quarantine |
| The download worker is not running | It was stopped, or Windows was restarted without the sign-in entry | `worker.ps1 -Action Start`; for every sign-in `worker.ps1 -Action Register` |
| StreamCatch was updated. Reload this page | The extension was reloaded while the page was open | Reload the page |

## Finding videos

| Problem | Remedy |
| --- | --- |
| No button on a video | Allow the site in the popup. Check that **Find videos** and **Show the button on videos** are on and that the site is not excluded. Players smaller than 200×100 have no button; use the popup |
| The video has not loaded yet | Start playback, then open the menu again. Some sites create their player only then |
| Only one quality, with a note that others may exist | The playlist is on a host out of reach. Choose **Allow access** in the popup |
| Protected, live or encrypted | Not supported. There is no way around DRM |
| Sign-in required | StreamCatch does not use your account |

## Downloads

| Problem | Remedy |
| --- | --- |
| YouTube stopped working | YouTube changed. A newer yt-dlp usually helps: change its address and hash in `setup-tools.ps1`, then run `setup-tools.ps1 -Force` and `install.ps1` |
| YouTube reports a missing dependency | Install Node.js 24, then stop and start the worker |
| The chosen format is not available any more | The site changed its formats. Choose again; no other quality is taken without asking |
| Failed after several attempts | **Retry** continues with the data that is already there. If the link has expired, open the page and choose again |
| Pause is disabled | This server cannot continue a partial file |
| Slow at the beginning of a stream | Some servers deliver rarely used parts slowly. Check the speed limit in the settings |
| Disk full | Free some space, then **Retry** |
| The folder is refused | It must be a full path on a local drive |

## Recovery

- After a crash or restart, unfinished downloads continue as soon as the worker runs. Paused ones stay paused.
- Unfinished data is in `<download folder>\.streamcatch`. It is removed when you cancel the download or remove it from the list.
- Log: `%LOCALAPPDATA%\StreamCatch\data\worker.log`.
- To start over without losing files: `uninstall.ps1 -RemoveHistory`, then `install.ps1`.
