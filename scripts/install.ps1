<# Installs StreamCatch for the current user: host, worker, extension, tools and these scripts go to one folder, the host is
   registered with Chrome and the worker is started. The folder this script came from is not needed afterwards.
   Running it again updates an installation and keeps history and settings. -RegisterStartup also starts the worker at every
   sign-in (HKCU Run entry). -ToolsDir uses the tools of another folder without copying them. Reverse with uninstall.ps1. #>
[CmdletBinding()] param(
  [ValidateSet('release','test')][string]$Variant = 'release', [string]$InstallDir, [string]$ExtensionId, [string]$HostName,
  [string]$Pipe, [string]$DataDir, [string]$DownloadDir, [string]$ToolsDir, [switch]$RegisterStartup, [switch]$NoStart)
. "$PSScriptRoot\common.ps1"
if ($Installed) { throw 'This is the installed copy. Run install.ps1 from the StreamCatch package or project folder.' }
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
if (-not $ExtensionId) { $ExtensionId = $Identity.id }
if (-not $HostName) { $HostName = $Identity.hostName }
if ($ExtensionId -cnotmatch '^[a-p]{32}$') { throw "Invalid extension ID '$ExtensionId'. Copy the ID shown on chrome://extensions." }
$own = -not $ToolsDir; $from = if ($own) { "$Root\tools" } else { $ToolsDir }
$src = "$Root\dist\$Variant"
foreach ($f in 'streamcatch-host.exe','streamcatch-worker.exe','extension\manifest.json') { if (-not (Test-Path -LiteralPath "$src\$f")) { throw "$src\$f is missing. Run scripts\build.ps1, or extract the package again." } }
foreach ($f in $ToolNames) { if (-not (Test-Path -LiteralPath "$from\$f")) { throw "$from\$f is missing. Run scripts\setup-tools.ps1." } }

# Every file below the installation, with its source. Files of an earlier version that are no longer needed are removed.
$files = [ordered]@{ 'streamcatch-host.exe' = "$src\streamcatch-host.exe"; 'streamcatch-worker.exe' = "$src\streamcatch-worker.exe"; 'extension\identity.json' = "$Root\extension\identity.json" }
$ext = (Get-Item -LiteralPath "$src\extension").FullName
Get-ChildItem -LiteralPath $ext -Recurse -File | ForEach-Object { $files['extension' + $_.FullName.Substring($ext.Length)] = $_.FullName }
foreach ($f in 'common','doctor','uninstall','worker') { $files["scripts\$f.ps1"] = "$PSScriptRoot\$f.ps1" }
if (Test-Path -LiteralPath "$Root\THIRD_PARTY_LICENSES.txt") { $files['THIRD_PARTY_LICENSES.txt'] = "$Root\THIRD_PARTY_LICENSES.txt" }
if ($own) { foreach ($f in $ToolNames + 'FFMPEG-LICENSE.txt') { if (Test-Path -LiteralPath "$from\$f") { $files["tools\$f"] = "$from\$f" } } }
# Installations of early versions have no list; their few files keep their names.
$old = @(); $before = if (Test-Path -LiteralPath "$InstallDir\install.json") { Read-Json "$InstallDir\install.json" }
if ($before) { $old = @(@($before.files) + "$($before.hostName).json" | Where-Object { $_ }) }
foreach ($f in $files.Keys) { if ($old -notcontains $f -and $f -notmatch '^streamcatch-' -and (Test-Path -LiteralPath "$InstallDir\$f")) { throw "$InstallDir\$f exists but was not put there by StreamCatch. Choose another -InstallDir." } }

if ($before) {
  Remove-Registration $InstallDir $before.hostName # otherwise Chrome could start the old helper again during the update
  if ($before.hostName -ne $HostName) { Remove-AppEntry $InstallDir $before.hostName; & "$PSScriptRoot\worker.ps1" -Action Unregister -InstallDir $InstallDir }
}
Stop-Hosts $InstallDir
Stop-Worker $InstallDir
$configs = 'host-config.json','worker-config.json',"$HostName.json"
New-Item -ItemType Directory -Force $InstallDir | Out-Null
Write-Utf8 "$InstallDir\install.json" (@{ hostName = $HostName; extensionId = $ExtensionId; files = @(@($files.Keys) + $configs + $old | Where-Object { $_ } | Select-Object -Unique) } | ConvertTo-Json)
Remove-AllPlaced $InstallDir @($old | Where-Object { $_ -notin $files.Keys -and $_ -notin $configs })
foreach ($f in $files.Keys) {
  $to = "$InstallDir\$f"; New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  Remove-Placed $to
  # The tools are large. A hard link needs no space and survives the removal of the source.
  if ($f -like 'tools\*') { try { New-Item -ItemType HardLink -Path $to -Target $files[$f] -ErrorAction Stop | Out-Null; continue } catch {} }
  Copy-Item -LiteralPath $files[$f] -Destination $to -Force
}
Write-Utf8 "$InstallDir\host-config.json" (@{ allowedOrigins = @("chrome-extension://$ExtensionId/"); pipe = $Pipe } | ConvertTo-Json)
Write-Utf8 "$InstallDir\worker-config.json" (@{ pipe = $Pipe; dataDir = $DataDir; downloadDir = $DownloadDir; toolsDir = $(if ($own) { "$InstallDir\tools" } else { $ToolsDir }) } | ConvertTo-Json)
Write-Utf8 "$InstallDir\$HostName.json" (@{ name = $HostName; description = 'StreamCatch helper'; path = "$InstallDir\streamcatch-host.exe"; type = 'stdio'; allowed_origins = @("chrome-extension://$ExtensionId/") } | ConvertTo-Json)
Write-Utf8 "$InstallDir\install.json" (@{ hostName = $HostName; extensionId = $ExtensionId; files = @(@($files.Keys) + $configs) } | ConvertTo-Json)
New-Item -Force (Get-HostKey $HostName) | Out-Null
Set-Item (Get-HostKey $HostName) "$InstallDir\$HostName.json"
Add-AppEntry $InstallDir $HostName
if ($RegisterStartup) { & "$PSScriptRoot\worker.ps1" -Action Register -InstallDir $InstallDir }
if (-not $NoStart) { $id = Start-Worker $InstallDir; Write-Host "Worker running (PID $id)" }
Write-Host "Installed to $InstallDir"
Write-Host "Registered $HostName for extension $ExtensionId"
Write-Host "Next: open chrome://extensions, turn on Developer mode, choose Load unpacked and select $InstallDir\extension"
