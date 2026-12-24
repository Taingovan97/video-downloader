<# Removes only what install.ps1 created. Downloaded files are kept. History and settings are kept unless -RemoveHistory is given.
   The extension itself is removed in Chrome, on chrome://extensions.
   -Ask   asks in a window first. Windows' list of installed apps uses it. #>
[CmdletBinding()] param([string]$InstallDir, [switch]$RemoveHistory, [switch]$Ask)
. "$PSScriptRoot\common.ps1"
if ($Ask) {
  Add-Type -AssemblyName System.Windows.Forms
  function Show-Box([string]$Text, [string]$Buttons, [string]$Icon) { [string][Windows.Forms.MessageBox]::Show($Text, 'StreamCatch', $Buttons, $Icon) }
  trap { $null = Show-Box "StreamCatch could not be removed completely. $_" 'OK' 'Error'; exit 1 }
  if ((Show-Box 'Remove StreamCatch from this computer? Your downloaded videos are kept.' 'OKCancel' 'Question') -ne 'OK') { exit 0 }
  if ((Show-Box 'Also delete the list of downloads and the settings?' 'YesNo' 'Question') -eq 'Yes') { $RemoveHistory = $true }
}
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
if (-not (Test-Path -LiteralPath "$InstallDir\install.json")) { throw "No StreamCatch installation found in $InstallDir" }
$install = Read-Json "$InstallDir\install.json"; $name = $install.hostName
$cfg = if (Test-Path -LiteralPath "$InstallDir\worker-config.json") { Read-Json "$InstallDir\worker-config.json" }
& "$PSScriptRoot\worker.ps1" -Action Unregister -InstallDir $InstallDir
Remove-Registration $InstallDir $name
Remove-AppEntry $InstallDir $name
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
if ($Ask) { $null = Show-Box 'StreamCatch was removed. Last step: open chrome://extensions in Chrome and remove the extension there.' 'OK' 'Information' }
