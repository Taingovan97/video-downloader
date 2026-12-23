<# Builds host, worker and extension. Release binaries contain no fixture privileges. #>
[CmdletBinding()] param([ValidateSet('release','test','all')][string]$Variant = 'all')
. "$PSScriptRoot\common.ps1"
function Invoke-Checked([scriptblock]$Command) { & $Command; if ($LASTEXITCODE) { throw "Build step failed: $Command" } }
foreach ($v in $(if ($Variant -eq 'all') { 'release','test' } else { $Variant })) {
  $out = "$Root\dist\$v"; New-Item -ItemType Directory -Force $out | Out-Null
  $tags = if ($v -eq 'test') { @('-tags','testfixtures') } else { @() }
  Push-Location "$Root\native"
  try {
    Invoke-Checked { go build @tags -trimpath -o "$out\streamcatch-host.exe" ./cmd/host }
    Invoke-Checked { go build @tags -trimpath -ldflags '-H=windowsgui' -o "$out\streamcatch-worker.exe" ./cmd/worker }
    if ($v -eq 'test') { Invoke-Checked { go build -o "$out\mediacheck.exe" ./tests/mediacheck } }
  } finally { Pop-Location }
  if ($v -eq 'test') { Push-Location "$Root\test-fixtures\server"; try { Invoke-Checked { go build -o "$out\fixture-server.exe" . } } finally { Pop-Location } }
  Push-Location "$Root\extension"
  try { if ($v -eq 'test') { Invoke-Checked { node build.mjs --fixture } } else { Invoke-Checked { node build.mjs } } } finally { Pop-Location }
}
Write-Host "Built: $Variant"
