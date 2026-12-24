<# Runs the regression suites. Independent parts run at the same time; logs and JSON results go to docs\evidence.
     test.ps1                everything
     test.ps1 -Suite unit    Go, extension, type and lint checks
     test.ps1 -Suite e2e     installed Chrome, host and worker (includes the Windows lifecycle suite)
   The 'package' suite installs StreamCatch to its real place and removes it again. It refuses to run if it is installed already.
   The 'setup' suite runs the installer with its own folder and names and operates its windows.
   Browser suites use temporary profiles and stop only processes they started. #>
[CmdletBinding()] param([ValidateSet('all','unit','e2e')][string]$Suite = 'all', [switch]$SkipBuild)
. "$PSScriptRoot\common.ps1"
$logs = "$Root\docs\evidence"; New-Item -ItemType Directory -Force $logs | Out-Null
$failed = @()
function Invoke-Parallel([object[]]$Jobs) {
  $run = foreach ($j in $Jobs) {
    $p = Start-Process cmd.exe -ArgumentList "/d /c $($j.C) > `"$logs\$($j.N).log`" 2>&1" -WorkingDirectory "$Root\$($j.D)" -NoNewWindow -PassThru
    $null = $p.Handle; @{ P = $p; N = $j.N; T = Get-Date }
  }
  foreach ($r in $run) {
    $r.P.WaitForExit(); $ok = $r.P.ExitCode -eq 0
    Write-Host ("{0}  {1}  ({2:n0} s)" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $r.N, ($r.P.ExitTime - $r.T).TotalSeconds)
    if (-not $ok) { $script:failed += $r.N; Get-Content "$logs\$($r.N).log" -Tail 30 | Write-Host }
  }
}
& "$Root\test-fixtures\generator\generate.ps1"
if (-not $SkipBuild) { & "$PSScriptRoot\build.ps1" }
if ($Suite -ne 'e2e') {
  Invoke-Parallel @(
    @{ N='go-fixture-build'; D='native'; C='go test -count=1 -tags testfixtures ./...' },
    @{ N='go-release-build'; D='native'; C='go test -count=1 ./internal/netguard ./internal/protocol ./internal/domain ./internal/host ./internal/ipc' },
    @{ N='go-vet'; D='native'; C='go vet ./... && go vet -tags testfixtures ./...' },
    @{ N='extension-unit'; D='extension'; C='npx vitest run' },
    @{ N='extension-typecheck'; D='extension'; C='npx tsc --noEmit' },
    @{ N='extension-lint'; D='extension'; C='npx eslint .' })
}
if ($Suite -ne 'unit') {
  & "$PSScriptRoot\package.ps1" -SkipBuild
  # Three groups, so that fourteen suites do not compete and disturb time-critical checks. The last group needs the internet.
  foreach ($group in @('gates','detection','recovery','provider','manager'), @('adaptive','lifecycle','release','ui'), @('live','installed','coverage','package','setup')) {
    Invoke-Parallel @($group | ForEach-Object { @{ N=$_; D='tests'; C="node $_.mjs" } })
  }
}
if ($failed) { Write-Host "FAILED: $($failed -join ', ')"; exit 1 }
Write-Host 'All suites passed'
