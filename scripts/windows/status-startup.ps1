#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$TaskName = 'WhatsApp Sticker Bot',

    [ValidateRange(1, 65535)]
    [int]$Port = 3000
)

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue

if ($null -eq $task) {
    Write-Host "Task '$TaskName' is not registered." -ForegroundColor Yellow
}
else {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName
    [pscustomobject]@{
        TaskName    = $task.TaskName
        State       = $task.State
        LastRunTime = $info.LastRunTime
        LastResult  = $info.LastTaskResult
        NextRunTime = $info.NextRunTime
        MissedRuns  = $info.NumberOfMissedRuns
    } | Format-List
}

$node = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'src[\\/]index\.mjs' }

if ($node) {
    $node | Select-Object ProcessId, CreationDate, CommandLine | Format-List
}
else {
    Write-Host 'No bot node process is running.' -ForegroundColor Yellow
}

try {
    $ready = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/readyz" -TimeoutSec 5
    Write-Host "readyz: $($ready | ConvertTo-Json -Compress)" -ForegroundColor Green
}
catch {
    Write-Host "readyz: not reachable ($($_.Exception.Message))" -ForegroundColor Yellow
}

$log = Join-Path $root 'logs\sticker-bot.log'
if (Test-Path -LiteralPath $log) {
    Write-Host ""
    Write-Host "--- $log (tail) ---"
    Get-Content -LiteralPath $log -Tail 15
}
