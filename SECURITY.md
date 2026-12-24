# Security

## What StreamCatch can access

| Part | Access | Why |
| --- | --- | --- |
| Extension | No site until you allow it: one site in the popup, or all sites in the settings | Finds videos and the playlists they use |
| Host | Nothing except one connection to the worker | Relays messages between Chrome and the worker |
| Worker | Your user account: reads and writes the download folder and its own data folder, fetches from the internet | Downloads continue without Chrome |

Everything runs as your user, without administrator rights. There is no account, no telemetry and no server of ours. Requests go to the site of the video and, for YouTube, through yt-dlp.

Permissions of the extension:

| Permission | Used for |
| --- | --- |
| `nativeMessaging` | Connection to the host |
| `scripting` | Runs detection on the sites you allowed, and nowhere else |
| `storage` | Preferences, excluded sites, videos of open pages |
| `webRequest` | Sees which playlists an allowed page requests. It cannot change or block anything, and nothing is recorded except playlists |
| `activeTab` | Tells the popup which site is open |
| Sites (optional) | Asked for when you choose it; can be withdrawn in the settings |

## Protections

- Web pages cannot start a download. Clicks made by scripts are ignored, and a request can name only a video that the extension has found itself.
- The host accepts only the extension ID it was installed for. The pipe to the worker accepts only your Windows user, not the network.
- The worker fetches `http` and `https` only. Addresses inside your computer or local network are refused, also after a redirect or a DNS answer.
- ffmpeg reads local files only. yt-dlp receives only addresses that the worker built from a video ID, without your configuration or plugins.
- File names are cleaned; existing files are not overwritten. **Open** works only for files of completed downloads.
- `setup-tools.ps1` checks ffmpeg and yt-dlp against fixed SHA-256 values.

## Data on your computer

- `%LOCALAPPDATA%\StreamCatch\data`: history, settings and log. The history contains titles, page addresses and media addresses, which can include temporary signatures. The log contains neither cookies nor full media addresses.
- Chrome's extension storage: preferences, excluded sites and, until Chrome closes, the videos of open pages.
- Cookies and passwords are never read. This is why videos that need an account cannot be downloaded.

`uninstall.ps1 -RemoveHistory` deletes the first folder. Removing the extension in Chrome deletes the second part.

## Limits

- StreamCatch does not bypass DRM, paywalls or other access controls and has no option for it.
- Another program that runs as your user can talk to the worker or change its files. Windows does not separate programs of one user.
- yt-dlp makes its own requests to YouTube, which the address check of the worker does not cover.
- The programs are not signed. Windows may warn about them. Compare the installer or the package with its `.sha256` file.
- ffmpeg reads untrusted media. Update it when a security release appears: change address and hash in `setup-tools.ps1` together.

## Reporting a problem

Describe the steps without real cookies, tokens or signed links. Until a private contact is named here, do not publish details of a vulnerability in an open issue; ask the maintainer for a private channel first.
