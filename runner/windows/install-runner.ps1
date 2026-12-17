# Install (or remove) build's Windows runner as a scheduled task that starts at logon, hidden, and restarts if it stops.
# The runner (build-runner.mjs beside this file) runs Claude Code as a normal Windows process for build in Docker Desktop
# ("host mode"): every chat then has full access as this Windows user, like a terminal.
#   powershell -ExecutionPolicy Bypass -File .\install-runner.ps1                 # install / update, and start it now
#   powershell -ExecutionPolicy Bypass -File .\install-runner.ps1 -Uninstall      # stop and remove it (the token file stays)
# Options: -Port 7339, -ClaudeBin <path to claude.exe>, -ExpectVersion <the image's claude version, for a warning in the log>.
# Files: %USERPROFILE%\.build-runner\token (the shared secret build's .env needs) and runner.log (one old log kept as .old).
param([int]$Port = 7339, [string]$ClaudeBin = "", [string]$ExpectVersion = "", [switch]$Uninstall)
$ErrorActionPreference = "Stop"
$TaskName = "build-runner"
$Dir = Join-Path $env:USERPROFILE ".build-runner"
$Script = Join-Path $PSScriptRoot "build-runner.mjs"

function Fail($m) { Write-Host "install-runner: $m" -ForegroundColor Red; exit 1 }
function Stop-Runner {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*build-runner.mjs*" } |
    ForEach-Object { taskkill /PID $_.ProcessId /T /F *> $null }  # the tree: claude.exe children too, not just node
}
function Test-Listening {
  try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect("127.0.0.1", $Port); $c.Close(); return $true } catch { return $false }
}
function Q($p) { $p -replace "'", "''" }  # for a path inside '...' in the task's -Command

if ($Uninstall) {
  Stop-Runner
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "install-runner: removed (token kept in $Dir)"; exit 0
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Fail "Node.js not found: install it (winget install OpenJS.NodeJS.LTS), open a new PowerShell, run this again" }
$major = [int]((& $node --version) -replace '^v(\d+).*', '$1')
if ($major -lt 18) { Fail "Node.js $major is too old: install 18 or newer (winget install OpenJS.NodeJS.LTS)" }
if (-not $ClaudeBin) { $ClaudeBin = Join-Path $env:USERPROFILE ".local\bin\claude.exe" }
if (-not (Test-Path $ClaudeBin)) { Fail "claude.exe not found at ${ClaudeBin}: install Claude Code for Windows (irm https://claude.ai/install.ps1 | iex), or pass -ClaudeBin" }
if ($ClaudeBin -match '\.(cmd|bat|ps1)$') { Fail "$ClaudeBin is a shim: use the claude.exe from the native installer (irm https://claude.ai/install.ps1 | iex)" }
if (-not (Test-Path $Script)) { Fail "build-runner.mjs is missing next to this script" }

New-Item -ItemType Directory -Force $Dir | Out-Null
$tokenFile = Join-Path $Dir "token"
if (-not (Test-Path $tokenFile) -or -not (Get-Content $tokenFile -Raw).Trim()) {
  $b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  Set-Content -Path $tokenFile -Value (($b | ForEach-Object { $_.ToString("x2") }) -join "") -Encoding ascii -NoNewline
  Write-Host "install-runner: made a token in $tokenFile"
}
$log = Join-Path $Dir "runner.log"

$runnerArgs = "--port $Port --claude-bin '$(Q $ClaudeBin)' --log '$(Q $log)'"
if ($ExpectVersion) { $runnerArgs += " --expect-version $ExpectVersion" }
# powershell -WindowStyle Hidden hosts node in a console nobody sees (a task running node.exe directly would show a window)
$sum = (Get-FileHash -Algorithm SHA256 $Script).Hash.Substring(0, 12)  # a new runner file = a changed task, so it restarts
$cmd = "& '$(Q $node)' '$(Q $Script)' $runnerArgs # runner $sum"
$taskArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"$cmd`""
# already installed the same way and running: leave it, so an update does not cut the chats running on Windows short
$have = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($have -and $have.Actions[0].Arguments -eq $taskArgs -and $have.Settings.Priority -eq 4 -and (Test-Listening)) {   # an older task at the default priority 7 is re-registered
  Write-Host "install-runner: already running on 127.0.0.1:$Port, unchanged (log: $log)" -ForegroundColor Green; exit 0
}
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $taskArgs
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -Priority 4
# -Priority 4 = normal: a task's default is 7 (below normal), which the runner and every chat it starts (node, claude.exe) inherit, so
# chats crawled whenever the PC was busy (David, 2026-12-16)
Stop-Runner
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

for ($i = 0; $i -lt 30; $i++) {
  if (Test-Listening) { break }; Start-Sleep -Milliseconds 500
}
if ($i -ge 30) { if (Test-Path $log) { Get-Content $log -Tail 20 }; Fail "the runner did not start listening on 127.0.0.1:$Port (log: $log)" }
Write-Host "install-runner: running on 127.0.0.1:$Port, starts at every logon (log: $log)" -ForegroundColor Green
