# Compatibility

Tested 2026-12-24 on Windows 11 Pro 10.0.26100, Chrome 159.0.8154.113, yt-dlp 2026.12.12, ffmpeg 9.1, without signing in. Each column is a separate result.

| Source | Status | Detection | Format list | Download | Output checked |
| --- | --- | --- | --- | --- | --- |
| YouTube watch page | verified with 1 video | yes | equal to a separate listing | 1080p H.264 + AAC | yes |
| YouTube Shorts | verified with 1 Short | yes, also after moving to the next | equal to a separate listing | 1080×1920 H.264 + AAC | yes |
| YouTube, embedded player | partial | imitated page only | imitated page only | fixture media | yes |
| YouTube, several sound languages; HDR; 1440p and higher | untested on the real site | | rules tested with fixtures | | |
| YouTube live, private, age-restricted, members-only, DRM | unsupported, with a message | messages tested with fixtures | | | |
| Direct MP4 and WebM | verified on fixtures | yes | yes | yes | yes |
| PeerTube (peertube.tv, HLS) | verified with 1 video | yes, media on another host | equal to the site's own list | 1080×1920 H.264 + AAC | yes |
| HLS and DASH, unencrypted, on demand | verified on fixtures | yes | yes | yes | yes |
| HLS with discontinuities, DASH with several periods | verified on fixtures, H.264 + AAC | yes | yes | yes, if size and codecs stay the same | yes, also played in Chrome |
| hls.js, dash.js, Video.js 8, Plyr, Shaka Player | verified on fixtures | yes | yes | yes | yes |
| JW Player | untested | | | | |
| HLS with AES-128, live HLS or DASH, DASH with external periods | unsupported, with a message | | | | |
| Vimeo, Facebook, Instagram, TikTok, X, Reddit, Dailymotion | untested | | | | |

YouTube changes often. If videos stop working, update yt-dlp first (`scripts\setup-tools.ps1`, URL and hash together).
