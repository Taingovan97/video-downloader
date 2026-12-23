# Shared helpers. Dot-sourced by the other scripts.
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Identity = Get-Content -Raw "$Root\extension\identity.json" | ConvertFrom-Json
$DefaultInstall = Join-Path $env:LOCALAPPDATA 'StreamCatch\app'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Write-Utf8([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false)) }
function Get-HostKey([string]$HostName) { "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName" }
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
