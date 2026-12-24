<# Builds dist\package\StreamCatch-<version>-windows-x64.zip with a SHA-256 file next to it. The package keeps the folder layout
   of the project, so the same scripts install it. StreamCatch-Setup.exe is a small program (native\cmd\setup) with this package behind it. ffmpeg and yt-dlp are not included: setup-tools.ps1 downloads them from their
   publishers, because ffmpeg is under the GPL and would oblige whoever passes it on to offer its source. #>
[CmdletBinding()] param([switch]$SkipBuild)
. "$PSScriptRoot\common.ps1"
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (-not $SkipBuild) { & "$PSScriptRoot\build.ps1" -Variant release }
$version = (Read-Json "$Root\dist\release\extension\manifest.json").version
$name = "StreamCatch-$version-windows-x64"; $out = "$Root\dist\package"; $stage = "$out\$name"
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
foreach ($d in 'dist\release','extension','scripts') { New-Item -ItemType Directory -Force "$stage\$d" | Out-Null }
Copy-Item "$Root\dist\release\streamcatch-host.exe","$Root\dist\release\streamcatch-worker.exe" "$stage\dist\release"
Copy-Item "$Root\dist\release\extension" "$stage\dist\release\extension" -Recurse
Copy-Item "$Root\extension\identity.json" "$stage\extension"
foreach ($f in 'common','doctor','install','setup-tools','uninstall','worker') { Copy-Item "$PSScriptRoot\$f.ps1" "$stage\scripts" }
foreach ($f in 'LICENSE','README.md','COMPATIBILITY.md','SECURITY.md','TROUBLESHOOTING.md') { Copy-Item "$Root\$f" $stage }

# Licences of everything that is compiled or bundled into the package. A part without a licence text stops the build.
$parts = @()
Push-Location "$Root\native"
try {
  $mods = go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}}|{{.Version}}|{{.Dir}}{{end}}{{end}}' ./cmd/host ./cmd/worker ./cmd/setup; if ($LASTEXITCODE) { throw 'go list failed' }
  $parts += @{ Name = "Go standard library and runtime $(go env GOVERSION)"; Dir = go env GOROOT }
} finally { Pop-Location }
$parts += $mods | Where-Object { $_ } | Sort-Object -Unique | ForEach-Object { $n, $v, $d = $_ -split '\|'; @{ Name = "$n $v"; Dir = $d } }
$parts += 'react','react-dom','scheduler','lucide-react','tailwindcss' | ForEach-Object { $d = "$Root\extension\node_modules\$_"; @{ Name = "$_ $((Read-Json "$d\package.json").version)"; Dir = $d } }
$text = foreach ($p in $parts) {
  $l = @(Get-ChildItem -LiteralPath $p.Dir -File | Where-Object { $_.Name -match '^(LICEN[SC]E|COPYING|NOTICE)' })
  if (-not $l) { throw "No licence text found for $($p.Name) in $($p.Dir)" }
  "$('=' * 78)`n$($p.Name)`n$('=' * 78)"; foreach ($f in $l) { [IO.File]::ReadAllText($f.FullName).Trim() }; ''
}
Write-Utf8 "$stage\THIRD_PARTY_LICENSES.txt" (("StreamCatch contains the following third-party software.`nffmpeg (GPL 3) and yt-dlp (Unlicense) are not part of this package; setup-tools.ps1 downloads them from their publishers.`n`n" + ($text -join "`n")) -replace "`r`n", "`n")

$zip = "$out\$name.zip"; if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, 'Optimal', $true, [Text.Encoding]::UTF8)
Remove-Item -LiteralPath $stage -Recurse -Force

# The installer: the program, then the package. The resource file gives it an icon, a version and the modern look of windows.
$setup = "$out\StreamCatch-Setup.exe"
if (Test-Path -LiteralPath $setup) { Remove-Item -LiteralPath $setup } # go build would keep it, and the package would be added once more
Push-Location "$Root\native\cmd\setup"
try {
  go run github.com/tc-hib/go-winres@v0.3.3 make --in winres.json --arch amd64 --product-version $version --file-version $version; if ($LASTEXITCODE) { throw 'go-winres failed' }
  go build -trimpath -ldflags '-H=windowsgui -s -w' -o $setup .; if ($LASTEXITCODE) { throw 'Building the installer failed' }
} finally { Remove-Item *.syso -ErrorAction SilentlyContinue; Pop-Location }
$to = [IO.File]::Open($setup, 'Append'); try { $from = [IO.File]::OpenRead($zip); try { $from.CopyTo($to) } finally { $from.Dispose() } } finally { $to.Dispose() }
foreach ($f in $zip, $setup) {
  $sha = (Get-FileHash $f -Algorithm SHA256).Hash.ToLower(); Write-Utf8 "$f.sha256" "$sha  $(Split-Path $f -Leaf)`n"
  Write-Host "$f ($([math]::Round((Get-Item $f).Length / 1MB, 1)) MB)"; Write-Host "SHA-256 $sha"
}
Write-Host "$($parts.Count) third-party parts"
