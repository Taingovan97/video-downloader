<# Removes only what install.ps1 created. Downloaded files are kept. History and settings are kept unless -RemoveHistory is given.
   The extension itself is removed in Chrome, on chrome://extensions. #>
[CmdletBinding()] param([string]$InstallDir, [switch]$RemoveHistory)
. "$PSScriptRoot\common.ps1"
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
if (-not (Test-Path -LiteralPath "$InstallDir\install.json")) { throw "No StreamCatch installation found in $InstallDir" }
$install = Read-Json "$InstallDir\install.json"; $name = $install.hostName
$cfg = if (Test-Path -LiteralPath "$InstallDir\worker-config.json") { Read-Json "$InstallDir\worker-config.json" }
& "$PSScriptRoot\worker.ps1" -Action Unregister -InstallDir $InstallDir
Remove-Registration $InstallDir $name
Stop-Hosts $InstallDir
Stop-Worker $InstallDir
# Installations of early versions have no list of files.
$files = if ($install.files) { $install.files } else { 'streamcatch-host.exe','streamcatch-worker.exe','host-config.json','worker-config.json',"$name.json" }
Remove-AllPlaced $InstallDir $files
Remove-Placed "$InstallDir\install.json"
Remove-IfEmpty $InstallDir
$base = Join-Path $env:LOCALAPPDATA 'StreamCatch'
if ($RemoveHistory) {
  $data = if ($cfg.dataDir) { $cfg.dataDir } else { "$base\data" }
  foreach ($f in 'streamcatch.db','streamcatch.db-wal','streamcatch.db-shm','worker.log','worker.log.old','worker.lock') { Remove-Item -LiteralPath "$data\$f" -Force -ErrorAction SilentlyContinue }
  Remove-IfEmpty $data
}
Remove-IfEmpty $base
Write-Host 'Uninstalled. Downloaded files were not touched.'
