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
| Vimeo (HLS) | verified with 1 video | yes | equal to the page's playlist | smallest quality, H.264 + AAC | yes, equal to a separate copy |
| Wikimedia Commons (DASH) | verified with 1 video; slow | yes, after playback was started | equal to the site's playlist | 240p VP9 + Opus | yes, equal to a separate copy |
| DASH-IF reference player, Big Buck Bunny (DASH) | verified with 1 stream | yes | equal to the playlist | 180p at 254 kbps, H.264 + AAC | yes, equal to a separate copy |
| DASH-IF reference player, Tears of Steel (DASH, H.264 and HEVC) | verified with 1 stream | yes | equal to the playlist | 288p H.264 with the third of three languages | yes, equal to a separate copy |
| Several `<source>` files of one player | verified on fixtures | yes, before playback | yes, as one list | yes | yes |
| HLS and DASH, unencrypted, on demand | verified on fixtures | yes | yes | yes | yes |
| HLS with discontinuities, DASH with several periods | verified on fixtures, H.264 + AAC | yes | yes | yes, if size and codecs stay the same | yes, also played in Chrome |
| hls.js, dash.js, Video.js 8, Plyr, Shaka Player | verified on fixtures | yes | yes | yes | yes |
| JW Player | untested: needs a licence key | | | | |
| HLS with AES-128, live HLS or DASH, DASH with external periods | unsupported, with a message | | | | |
| Facebook, Instagram, TikTok, X, Reddit, Dailymotion | untested: no video found whose licence a test can check, or an account is needed | | | | |

Wikimedia limits requests to about one every two or three seconds. StreamCatch waits as asked, so a short video takes several minutes.
Vimeo is found through its player like any other site; there is no special support, and pages that need an account do not work.

YouTube changes often. If videos stop working, update yt-dlp first (`scripts\setup-tools.ps1`, URL and hash together).
