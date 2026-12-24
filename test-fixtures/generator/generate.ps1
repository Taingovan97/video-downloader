<# Generates deterministic fixture media into test-fixtures\media (not version controlled).
   Encodes run in parallel, limited to $Parallel processes. Existing output is kept unless -Force is given. #>
[CmdletBinding()] param([switch]$Force, [int]$Parallel = 4)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$ff = Join-Path $root 'tools\ffmpeg.exe'; $out = Join-Path $root 'test-fixtures\media'
if (-not (Test-Path $ff)) { throw 'Run scripts\setup-tools.ps1 first' }
$version = '2'   # raise it when assets are added or changed
if ((Test-Path "$out\.complete") -and (Get-Content "$out\.complete" -TotalCount 1) -eq $version -and -not $Force) { Write-Host 'Fixtures present (use -Force to rebuild)'; exit 0 }
foreach ($d in 'src','hls','dash','variants','uhd') { New-Item -ItemType Directory -Force "$out\$d" | Out-Null }

function Invoke-Batch([object[]]$jobs) {   # each: @{ N=name; A=argument string }
  $queue = [Collections.Queue]::new($jobs); $run = @()
  while ($queue.Count -or $run.Count) {
    while ($queue.Count -and $run.Count -lt $Parallel) {
      $j = $queue.Dequeue()
      $p = Start-Process $ff -ArgumentList "-hide_banner -v error -y $($j.A)" -WorkingDirectory $out -NoNewWindow -PassThru
      $null = $p.Handle; $run += @{ P = $p; N = $j.N }
    }
    foreach ($r in @($run | Where-Object { $_.P.HasExited })) { if ($r.P.ExitCode) { throw "ffmpeg failed for $($r.N): $($r.P.ExitCode)" } }
    $run = @($run | Where-Object { -not $_.P.HasExited }); Start-Sleep -Milliseconds 50
  }
}
function Get-VideoArgs($w, $h, $fps, $dur, $codec, $file, $dar = '16/9') {
  $end = $dur - 1
  $enc = if ($codec -eq 'vp9') { "-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 1M -g $fps -keyint_min $fps" }
         else { "-c:v libx264 -threads 4 -preset ultrafast -crf 30 -g $fps -keyint_min $fps -sc_threshold 0" }
  "-f lavfi -i testsrc2=s=${w}x${h}:r=${fps}:d=$dur -vf `"drawbox=c=red:t=fill:enable='lt(t,1)',drawbox=c=blue:t=fill:enable='gte(t,$end)',setdar=$dar,format=yuv420p`" $enc -fflags +bitexact $file"
}
function Get-AudioArgs($hz, $dur, $lang, $codec, $file) {
  $mid = $dur - 2
  "-f lavfi -i sine=f=1000:r=48000:d=1 -f lavfi -i sine=f=${hz}:r=48000:d=$mid -f lavfi -i sine=f=2000:r=48000:d=1 -filter_complex `"[0][1][2]concat=n=3:v=0:a=1`" -c:a $codec -b:a 128k -ac 2 -metadata:s:a:0 language=$lang -fflags +bitexact $file"
}
$v = @(@(640,360),@(854,480),@(1280,720),@(1920,1080))
$jobs = @($v | ForEach-Object { @{ N="v$($_[1])"; A=(Get-VideoArgs $_[0] $_[1] 30 102 h264 "src\v$($_[1]).mp4") } })
$jobs += @{ N='uhd'; A=(Get-VideoArgs 3840 2160 30 8 h264 'src\v2160.mp4') }
$jobs += @{ N='p30'; A=(Get-VideoArgs 1280 720 30 8 h264 'src\s30.mp4') }
$jobs += @{ N='p60'; A=(Get-VideoArgs 1280 720 60 8 h264 'src\s60.mp4') }
$jobs += @{ N='vp9'; A=(Get-VideoArgs 1280 720 30 8 vp9 'src\svp9.webm') }
$jobs += @{ N='prog'; A=(Get-VideoArgs 1280 720 30 12 h264 'src\p720.mp4') }
$jobs += @{ N='t640'; A=(Get-VideoArgs 360 640 30 12 h264 'src\t640.mp4' '9/16') }
$jobs += @{ N='t1920'; A=(Get-VideoArgs 1080 1920 30 12 h264 'src\t1920.mp4' '9/16') }
$jobs += @{ N='progvp9'; A=(Get-VideoArgs 1280 720 30 12 vp9 'src\p720.webm') }
foreach ($a in @(@('en',440,102),@('vi',880,102),@('en',440,8),@('en',440,12))) { $jobs += @{ N="a$($a[0])$($a[2])"; A=(Get-AudioArgs $a[1] $a[2] $a[0] aac "src\a_$($a[0])_$($a[2]).m4a") } }
$jobs += @{ N='opus'; A=(Get-AudioArgs 440 12 en libopus 'src\a_en_12.webm') }
Invoke-Batch $jobs

$maps = '-map 0:v -map 1:v -map 2:v -map 3:v -map 4:a -map 5:a'
$ins = '-i src\v360.mp4 -i src\v480.mp4 -i src\v720.mp4 -i src\v1080.mp4 -i src\a_en_102.m4a -i src\a_vi_102.m4a'
$hls = "$ins $maps -c copy -f hls -hls_time 1 -hls_playlist_type vod -hls_flags independent_segments -hls_segment_filename hls/%v/seg_%04d.ts -master_pl_name master.m3u8 " +
  "-var_stream_map `"v:0,agroup:aud,name:v360 v:1,agroup:aud,name:v480 v:2,agroup:aud,name:v720 v:3,agroup:aud,name:v1080 a:0,agroup:aud,default:yes,language:en,name:a_en a:1,agroup:aud,language:vi,name:a_vi`" hls/%v/index.m3u8"
$dash = "$ins $maps -c copy -metadata:s:a:0 language=en -metadata:s:a:1 language=vi -f dash -seg_duration 1 -use_timeline 1 -use_template 1 -init_seg_name seg/init_`$RepresentationID`$.m4s -media_seg_name seg/chunk_`$RepresentationID`$_`$Number%05d`$.m4s " +
  "-adaptation_sets `"id=0,streams=0,1,2,3 id=1,streams=4 id=2,streams=5`" dash/manifest.mpd"
New-Item -ItemType Directory -Force "$out\dash\seg" | Out-Null
Invoke-Batch @(
  @{ N='hls'; A=$hls }, @{ N='dash'; A=$dash },
  @{ N='variants'; A="-i src\s30.mp4 -i src\s60.mp4 -i src\svp9.webm -i src\a_en_8.m4a -map 0:v -map 1:v -map 2:v -map 3:a -c copy -f hls -hls_time 1 -hls_playlist_type vod -hls_segment_type fmp4 -hls_fmp4_init_filename init_%v.mp4 -hls_segment_filename variants/%v/seg_%04d.m4s -master_pl_name master.m3u8 -var_stream_map `"v:0,agroup:aud,name:h30 v:1,agroup:aud,name:h60 v:2,agroup:aud,name:vp9 a:0,agroup:aud,default:yes,language:en,name:a_en`" variants/%v/index.m3u8" },
  @{ N='uhd'; A="-i src\v2160.mp4 -i src\a_en_8.m4a -map 0:v -map 1:a -c copy -f hls -hls_time 1 -hls_playlist_type vod -hls_segment_filename uhd/%v/seg_%04d.ts -master_pl_name master.m3u8 -var_stream_map `"v:0,agroup:aud,name:v2160 a:0,agroup:aud,default:yes,language:en,name:a_en`" uhd/%v/index.m3u8" },
  @{ N='progmp4'; A='-i src\p720.mp4 -i src\a_en_12.m4a -map 0:v -map 1:a -c copy -movflags +faststart progressive.mp4' },
  @{ N='progwebm'; A='-i src\p720.webm -i src\a_en_12.webm -map 0:v -map 1:a -c copy progressive.webm' },
  @{ N='silent'; A='-i src\p720.mp4 -c copy -movflags +faststart silent.mp4' },
  @{ N='slow'; A='-i src\v1080.mp4 -i src\a_en_102.m4a -map 0:v -map 1:a -c copy -movflags +faststart slow.mp4' })
Set-Content "$out\.complete" $version
