#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$TaskName = 'WhatsApp Sticker Bot',

    [ValidateRange(1, 65535)]
    [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task -and $task.State -ne 'Ready') {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

# The bot reports its own PID on /healthz. This is the most precise way to
# stop the exact process tree, including the Chromium child.
$botPid = $null
try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/healthz" -TimeoutSec 3
    if ($health.pid) {
        $botPid = [int]$health.pid
    }
}
catch {
    $botPid = $null
}

$attempted = $false

if ($botPid) {
    & taskkill.exe /PID $botPid /T /F 2>&1 | Out-Null
    $attempted = $true
}

# Fallback for when the HTTP server is disabled or bound to another port.
if (-not $attempted) {
    $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -match 'src[\\/]index\.mjs' }

    foreach ($proc in $procs) {
        & taskkill.exe /PID $proc.ProcessId /T /F 2>&1 | Out-Null
        $attempted = $true
    }
}

if ($attempted) {
    for ($i = 0; $i -lt 10; $i++) {
        $listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if (-not $listening) {
            break
        }
        Start-Sleep -Milliseconds 500
    }
    Write-Host 'Stopped the WhatsApp sticker bot.' -ForegroundColor Green
}
else {
    Write-Host 'The WhatsApp sticker bot was not running.'
}
