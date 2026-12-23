<# Controls the per-user download worker: Start, Stop, Status, Register (start at sign-in), Unregister. #>
[CmdletBinding()] param([Parameter(Mandatory)][ValidateSet('Start','Stop','Status','Register','Unregister')][string]$Action, [string]$InstallDir)
. "$PSScriptRoot\common.ps1"
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
$name = (Get-Content -Raw -LiteralPath "$InstallDir\install.json" | ConvertFrom-Json).hostName
switch ($Action) {
  'Start' { Write-Host "Worker running (PID $(Start-Worker $InstallDir))" }
  'Stop' { Stop-Worker $InstallDir; Write-Host 'Worker stopped' }
  'Status' {
    $w = Get-Worker $InstallDir; $r = Get-ItemProperty $RunKey -Name $name -ErrorAction SilentlyContinue
    Write-Host "Worker: $(if ($w) { "running (PID $($w.ProcessId))" } else { 'not running' }); starts at sign-in: $([bool]$r); host registered: $(Test-Path (Get-HostKey $name))"
  }
  'Register' { Set-ItemProperty $RunKey -Name $name -Value "`"$InstallDir\streamcatch-worker.exe`""; Write-Host 'The worker will start at sign-in' }
  'Unregister' { Remove-ItemProperty $RunKey -Name $name -ErrorAction SilentlyContinue; Write-Host 'The worker will no longer start at sign-in' }
}
