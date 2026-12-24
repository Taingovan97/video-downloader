<# Downloads pinned external tools into .\tools and verifies their SHA-256 before use.
   To update a tool: change the URL and hash together, taking the hash from the publisher's release page. #>
[CmdletBinding()] param([switch]$Force)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$tools = Join-Path (Split-Path $PSScriptRoot -Parent) 'tools'
New-Item -ItemType Directory -Force $tools | Out-Null
$pins = @(
  @{ Name='yt-dlp.exe'; Url='https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe'; Sha='4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6' },
  @{ Name='ffmpeg.zip'; Url='https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip'; Sha='b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd' }
)
foreach ($p in $pins) {
  $dst = Join-Path $tools $p.Name
  if ($p.Name -eq 'ffmpeg.zip' -and -not $Force -and (Test-Path "$tools\ffmpeg.exe") -and (Test-Path "$tools\ffprobe.exe")) { Write-Host 'ffmpeg, ffprobe: present'; continue }
  # The name of the tool appears only after its content was checked. Moving also leaves an installation alone that links to the old file.
  $new = if ($Force -or -not (Test-Path $dst)) { "$dst.part" } else { $dst }
  if ($new -ne $dst) {
    # curl cannot write to a path with letters outside the system's code page, so it gets a name relative to the folder.
    Push-Location -LiteralPath $tools; try { & curl.exe -sSL --fail -o "$($p.Name).part" $p.Url } finally { Pop-Location }
    if ($LASTEXITCODE) { Remove-Item $new -Force -ErrorAction SilentlyContinue; throw "Download failed: $($p.Url)" } }
  $actual = (Get-FileHash $new -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $p.Sha) { Remove-Item $new -Force; throw "SHA-256 mismatch for $($p.Name): $actual" }
  if ($new -ne $dst) { Remove-Item $dst -Force -ErrorAction SilentlyContinue; Move-Item $new $dst }
  Write-Host "$($p.Name): SHA-256 verified"
  if ($p.Name -eq 'ffmpeg.zip') {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($dst)
    try { foreach ($e in $zip.Entries) { if ($e.Name -in 'ffmpeg.exe','ffprobe.exe','LICENSE') {
      $n = if ($e.Name -eq 'LICENSE') { 'FFMPEG-LICENSE.txt' } else { $e.Name }
      Remove-Item (Join-Path $tools $n) -Force -ErrorAction SilentlyContinue
      [IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $tools $n), $true) } } } finally { $zip.Dispose() }
    Remove-Item $dst -Force
  }
}
