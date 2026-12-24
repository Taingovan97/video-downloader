<# Installs host and worker for the current user, registers the host with Chrome and starts the worker.
   -RegisterStartup also starts the worker at every sign-in (HKCU Run entry). Reverse with uninstall.ps1. #>
[CmdletBinding()] param(
  [ValidateSet('release','test')][string]$Variant = 'release', [string]$InstallDir, [string]$ExtensionId, [string]$HostName,
  [string]$Pipe, [string]$DataDir, [string]$DownloadDir, [string]$ToolsDir, [switch]$RegisterStartup, [switch]$NoStart)
. "$PSScriptRoot\common.ps1"
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
if (-not $ExtensionId) { $ExtensionId = $Identity.id }
if (-not $HostName) { $HostName = $Identity.hostName }
if ($ExtensionId -notmatch '^[a-p]{32}$') { throw "Invalid extension ID '$ExtensionId'. Copy the ID shown on chrome://extensions." }
if (-not $ToolsDir) { $ToolsDir = "$Root\tools" }
$src = "$Root\dist\$Variant"
foreach ($f in 'streamcatch-host.exe','streamcatch-worker.exe') { if (-not (Test-Path "$src\$f")) { throw "$src\$f is missing. Run scripts\build.ps1." } }
foreach ($f in 'ffmpeg.exe','ffprobe.exe','yt-dlp.exe') { if (-not (Test-Path "$ToolsDir\$f")) { throw "$ToolsDir\$f is missing. Run scripts\setup-tools.ps1." } }

Stop-Worker $InstallDir
New-Item -ItemType Directory -Force $InstallDir | Out-Null
Copy-Item "$src\streamcatch-host.exe","$src\streamcatch-worker.exe" $InstallDir -Force
Write-Utf8 "$InstallDir\host-config.json" (@{ allowedOrigins = @("chrome-extension://$ExtensionId/"); pipe = $Pipe } | ConvertTo-Json)
Write-Utf8 "$InstallDir\worker-config.json" (@{ pipe = $Pipe; dataDir = $DataDir; downloadDir = $DownloadDir; toolsDir = $ToolsDir } | ConvertTo-Json)
Write-Utf8 "$InstallDir\$HostName.json" (@{ name = $HostName; description = 'StreamCatch helper'; path = "$InstallDir\streamcatch-host.exe"; type = 'stdio'; allowed_origins = @("chrome-extension://$ExtensionId/") } | ConvertTo-Json)
Write-Utf8 "$InstallDir\install.json" (@{ hostName = $HostName } | ConvertTo-Json)
New-Item -Force (Get-HostKey $HostName) | Out-Null
Set-Item (Get-HostKey $HostName) "$InstallDir\$HostName.json"
if ($RegisterStartup) { & "$PSScriptRoot\worker.ps1" -Action Register -InstallDir $InstallDir }
if (-not $NoStart) { $id = Start-Worker $InstallDir; Write-Host "Worker running (PID $id)" }
Write-Host "Installed to $InstallDir"
Write-Host "Registered $HostName for extension $ExtensionId"
