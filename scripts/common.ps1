# Shared helpers. Dot-sourced by the other scripts.
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Identity = Get-Content -Raw "$Root\extension\identity.json" | ConvertFrom-Json
# The scripts are also copied into the installation, where they work on that installation.
$Installed = Test-Path -LiteralPath "$Root\install.json"
$DefaultInstall = if ($Installed) { $Root } else { Join-Path $env:LOCALAPPDATA 'StreamCatch\app' }
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$ToolNames = 'ffmpeg.exe','ffprobe.exe','yt-dlp.exe'
function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false)) }
function Read-Json([string]$Path) { Get-Content -Raw -LiteralPath $Path -Encoding UTF8 | ConvertFrom-Json }
function Get-HostKey([string]$HostName) { "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName" }
# Windows can hold an executable for a moment after its process ends (for example during a virus scan).
function Remove-Placed([string]$Path) {
  for ($try = 0; (Test-Path -LiteralPath $Path); $try++) {
    try { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop }
    catch { if ($try -ge 25) { throw "Could not remove $Path. Close Chrome and try again. $_" }; Start-Sleep -Milliseconds 200 }
  }
}
function Remove-IfEmpty([string]$Folder) { if ((Test-Path -LiteralPath $Folder) -and -not (Get-ChildItem -LiteralPath $Folder -Force)) { Remove-Item -LiteralPath $Folder } }
# Files below the installation that install.ps1 has put there. Nothing else is ever replaced or removed.
function Remove-AllPlaced([string]$InstallDir, [string[]]$Files) {
  foreach ($f in $Files) { if ($f -and $f -notmatch '(^|\\)\.\.(\\|$)|:') { Remove-Placed "$InstallDir\$f" } }
  foreach ($d in 'extension\assets','extension','scripts','tools') { Remove-IfEmpty "$InstallDir\$d" }
}
# Matches by full path, so workers of other installations are never touched.
function Get-Worker([string]$InstallDir) {
  $exe = Join-Path $InstallDir 'streamcatch-worker.exe'
  Get-CimInstance Win32_Process -Filter "Name='streamcatch-worker.exe'" | Where-Object { $_.ExecutablePath -eq $exe }
}
# WMI creates the process outside the caller's process tree and job objects.
function Start-Worker([string]$InstallDir) {
  $exe = Join-Path $InstallDir 'streamcatch-worker.exe'
  if (-not (Test-Path -LiteralPath $exe)) { throw "Worker executable missing: $exe. Run scripts\install.ps1." }
  $running = Get-Worker $InstallDir
  if ($running) { return $running.ProcessId }
  $r = Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$exe`""; CurrentDirectory = $InstallDir }
  if ($r.ReturnValue) { throw "The worker could not be started (WMI code $($r.ReturnValue))" }
  Start-Sleep -Milliseconds 400
  if (-not (Get-Worker $InstallDir)) { throw 'The worker stopped immediately. See worker.log in its data directory.' }
  $r.ProcessId
}
function Stop-Worker([string]$InstallDir) {
  foreach ($p in @(Get-Worker $InstallDir)) { if ($p) { Stop-Process -Id $p.ProcessId -Force; Wait-Process -Id $p.ProcessId -Timeout 10 -ErrorAction SilentlyContinue } }
}
# Chrome keeps the helper running and starts a new one when needed. It owns no downloads, so ending it loses nothing.
function Stop-Hosts([string]$InstallDir) {
  $exe = Join-Path $InstallDir 'streamcatch-host.exe'
  Get-CimInstance Win32_Process -Filter "Name='streamcatch-host.exe'" | Where-Object { $_.ExecutablePath -eq $exe } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
# The entry in Windows' list of installed apps.
function Get-AppKey([string]$HostName) { "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$HostName" }
function Add-AppEntry([string]$InstallDir, [string]$HostName) {
  $run = "`"$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$InstallDir\scripts\uninstall.ps1`""
  $values = @{ DisplayName = $(if ($HostName -eq $Identity.hostName) { 'StreamCatch' } else { "StreamCatch ($HostName)" }); DisplayVersion = (Read-Json "$InstallDir\extension\manifest.json").version
    Publisher = 'StreamCatch'; InstallLocation = $InstallDir; UninstallString = "$run -Ask"; QuietUninstallString = $run; NoModify = 1; NoRepair = 1 }
  $key = Get-AppKey $HostName; New-Item -Force $key | Out-Null
  foreach ($v in $values.Keys) { Set-ItemProperty $key -Name $v -Value $values[$v] }
}
function Remove-AppEntry([string]$InstallDir, [string]$HostName) {
  $key = Get-AppKey $HostName
  if ((Test-Path $key) -and (Get-Item $key).GetValue('InstallLocation') -eq $InstallDir) { Remove-Item $key }
}
function Remove-Registration([string]$InstallDir, [string]$HostName) {
  $key = Get-HostKey $HostName
  if ((Test-Path $key) -and (Get-Item $key).GetValue('') -eq "$InstallDir\$HostName.json") { Remove-Item $key }
}
# Talks to the worker through the installed host, exactly as Chrome does. Returns the answers in order.
function Invoke-Host([string]$InstallDir, [string]$ExtensionId, [string[]]$Types) {
  $i = [Diagnostics.ProcessStartInfo]::new("$InstallDir\streamcatch-host.exe", "chrome-extension://$ExtensionId/")
  $i.UseShellExecute = $false; $i.CreateNoWindow = $true; $i.RedirectStandardInput = $true; $i.RedirectStandardOutput = $true; $i.RedirectStandardError = $true
  # In a console that uses UTF-8, .NET would put a byte order mark before the first message.
  $encoding = [Console]::InputEncoding
  try { [Console]::InputEncoding = [Text.UTF8Encoding]::new($false) } catch {}
  try { $p = [Diagnostics.Process]::Start($i); $null = $p.StandardInput } finally { try { [Console]::InputEncoding = $encoding } catch {} }
  try {
    $in = $p.StandardInput.BaseStream; $out = $p.StandardOutput.BaseStream
    $read = { param($n) $b = [byte[]]::new($n); $at = 0
      while ($at -lt $n) { $t = $out.ReadAsync($b, $at, $n - $at); if (-not $t.Wait(60000)) { throw 'no answer within 60 seconds' }; if (-not $t.Result) { throw ('the helper ended. ' + $p.StandardError.ReadToEnd().Trim()) }; $at += $t.Result }
      , $b }
    foreach ($type in $Types) {
      $id = [guid]::NewGuid().ToString()
      $body = [Text.Encoding]::UTF8.GetBytes((@{ v = 1; type = $type; requestId = $id } | ConvertTo-Json -Compress))
      $in.Write([BitConverter]::GetBytes([uint32]$body.Length), 0, 4); $in.Write($body, 0, $body.Length); $in.Flush()
      do { $size = [BitConverter]::ToUInt32((& $read 4), 0); $m = [Text.Encoding]::UTF8.GetString((& $read $size)) | ConvertFrom-Json } until ($m.requestId -eq $id)
      $m
    }
  } finally { if (-not $p.HasExited) { try { $p.StandardInput.Close() } catch {}; if (-not $p.WaitForExit(3000)) { $p.Kill() } } }
}
