<# Removes only what install.ps1 created. Downloaded files are kept. History is kept unless -RemoveHistory is given. #>
[CmdletBinding()] param([string]$InstallDir, [switch]$RemoveHistory)
. "$PSScriptRoot\common.ps1"
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
if (-not (Test-Path -LiteralPath "$InstallDir\install.json")) { throw "No StreamCatch installation found in $InstallDir" }
$name = (Get-Content -Raw -LiteralPath "$InstallDir\install.json" | ConvertFrom-Json).hostName
$cfg = Get-Content -Raw -LiteralPath "$InstallDir\worker-config.json" -Encoding UTF8 | ConvertFrom-Json
& "$PSScriptRoot\worker.ps1" -Action Unregister -InstallDir $InstallDir
Stop-Worker $InstallDir
$key = Get-HostKey $name
if ((Test-Path $key) -and (Get-Item $key).GetValue('') -eq "$InstallDir\$name.json") { Remove-Item $key }
# Windows can hold an executable for a moment after its process ends (for example during a virus scan).
foreach ($f in 'streamcatch-host.exe','streamcatch-worker.exe','host-config.json','worker-config.json',"$name.json",'install.json') {
  for ($try = 0; (Test-Path -LiteralPath "$InstallDir\$f"); $try++) {
    try { Remove-Item -LiteralPath "$InstallDir\$f" -Force -ErrorAction Stop }
    catch { if ($try -ge 25) { throw "Could not remove $InstallDir\$f. Close Chrome and run uninstall.ps1 again. $_" }; Start-Sleep -Milliseconds 200 }
  }
}
if (-not (Get-ChildItem -LiteralPath $InstallDir -Force)) { Remove-Item -LiteralPath $InstallDir }
if ($RemoveHistory) {
  $data = if ($cfg.dataDir) { $cfg.dataDir } else { Join-Path $env:LOCALAPPDATA 'StreamCatch\data' }
  foreach ($f in 'streamcatch.db','streamcatch.db-wal','streamcatch.db-shm','worker.log','worker.log.old','worker.lock') { Remove-Item -LiteralPath "$data\$f" -Force -ErrorAction SilentlyContinue }
}
Write-Host 'Uninstalled. Downloaded files were not touched.'
