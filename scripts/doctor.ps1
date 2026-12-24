<# Checks an installation and names what is wrong together with the remedy. Changes nothing. Ends with code 1 if something is missing.
   -ExtensionId   the ID shown on chrome://extensions, to compare it with the registered one
   -Build         checks the programs needed to build and test instead of an installation #>
[CmdletBinding()] param([string]$InstallDir, [string]$ExtensionId, [switch]$Build)
. "$PSScriptRoot\common.ps1"
if (-not $InstallDir) { $InstallDir = $DefaultInstall }
$script:bad = 0
function Show-Check([string]$Name, [bool]$Ok, [string]$Good, [string]$Remedy) {
  if ($Ok) { Write-Host "OK       ${Name}: $Good" } else { $script:bad++; Write-Host "PROBLEM  ${Name}: $Remedy" }
}
function Get-Tool([string]$Name) { (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
function Test-Version([string]$Text, [version]$Least) { $Text -match '(\d+\.\d+(\.\d+)?)' -and [version]$Matches[1] -ge $Least }

Show-Check 'Windows' ([Environment]::OSVersion.Version.Major -ge 10 -and [Environment]::Is64BitOperatingSystem) ([Environment]::OSVersion.Version) 'Windows 10 or 11, 64 bit, is needed.'
$chrome = foreach ($k in 'HKCU:','HKLM:') { (Get-ItemProperty "$k\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" -ErrorAction SilentlyContinue).'(default)' }
$chrome = $chrome | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
$v = if ($chrome) { (Get-Item -LiteralPath $chrome).VersionInfo.ProductVersion }
Show-Check 'Chrome' ([bool]$v -and (Test-Version $v '127.0')) $v 'Install Google Chrome 127 or newer.'
$node = Get-Tool 'node.exe'; $v = if ($node) { & $node --version }
Show-Check 'Node.js' ([bool]$v -and (Test-Version $v '22.0')) $v 'Install Node.js 24 from nodejs.org. YouTube needs it; other sites work without it.'

if ($Build) {
  $go = Get-Tool 'go.exe'; $v = if ($go) { & $go env GOVERSION }
  Show-Check 'Go' ([bool]$v -and (Test-Version $v '1.25')) $v 'Install Go 1.25 or newer from go.dev.'
  foreach ($f in $ToolNames) { Show-Check $f (Test-Path "$Root\tools\$f") 'present' 'Run scripts\setup-tools.ps1.' }
  foreach ($d in 'extension','tests') { Show-Check "$d packages" (Test-Path "$Root\$d\node_modules") 'present' "Run npm ci --prefix $d" }
} elseif (-not (Test-Path -LiteralPath "$InstallDir\install.json")) {
  Show-Check 'Installation' $false '' "There is none in $InstallDir. Run scripts\install.ps1."
} else {
  $install = Read-Json "$InstallDir\install.json"; $name = $install.hostName
  $missing = @($install.files | Where-Object { $_ -and -not (Test-Path -LiteralPath "$InstallDir\$_") })
  Show-Check 'Files' (-not $missing) $InstallDir "Missing: $($missing -join ', '). Run scripts\install.ps1 again."
  $key = Get-HostKey $name; $to = if (Test-Path $key) { (Get-Item $key).GetValue('') }
  Show-Check 'Registration' ($to -eq "$InstallDir\$name.json") $name $(if ($to) { "Chrome uses another installation: $to. Run scripts\install.ps1 again." } else { 'Chrome does not know the helper. Run scripts\install.ps1 again.' })
  $manifest = if ($to -and (Test-Path -LiteralPath $to)) { try { Read-Json $to } catch {} }
  Show-Check 'Helper program' ($manifest -and (Test-Path -LiteralPath $manifest.path)) $manifest.path 'The registered program does not exist. Run scripts\install.ps1 again.'
  $id = if ("$($manifest.allowed_origins)" -match '^chrome-extension://([a-p]{32})/$') { $Matches[1] }
  $want = if ($ExtensionId) { $ExtensionId } else { $Identity.id }
  Show-Check 'Extension ID' ($id -and $id -ceq $want) $id "Registered for '$id', but the extension is '$want'. Run scripts\install.ps1 -ExtensionId $want"
  $w = Get-Worker $InstallDir
  Show-Check 'Worker' ([bool]$w) "running (PID $($w.ProcessId))" 'It is not running. Run scripts\worker.ps1 -Action Start'
  if ($w -and $id -and $manifest) {
    try {
      $status, $tools = Invoke-Host $InstallDir $id 'GET_STATUS','CHECK_DEPENDENCIES'
      Show-Check 'Connection' ([bool]$status.payload.worker.available -or [bool]$status.payload.worker.version) "worker $($status.payload.worker.version) answers through the helper" 'The worker does not answer. Run scripts\worker.ps1 -Action Stop, then -Action Start.'
      foreach ($d in $tools.payload.dependencies) { Show-Check $d.name $d.ok ($d.version -replace ' Copyright.*') $(if ($d.name -eq 'node') { 'Install Node.js 24 from nodejs.org, then restart the worker.' } else { 'It is missing or does not run. Run scripts\setup-tools.ps1, then scripts\install.ps1.' }) }
    } catch { Show-Check 'Connection' $false '' "$($_.Exception.Message)" }
  }
  $run = (Get-ItemProperty $RunKey -Name $name -ErrorAction SilentlyContinue).$name
  Write-Host "INFO     Start at sign-in: $(if ($run) { 'yes' } else { 'no. To change it, run scripts\worker.ps1 -Action Register' })"
}
if ($script:bad) { Write-Host "$($script:bad) problem(s) found."; exit 1 }
Write-Host 'Everything is in place.'
