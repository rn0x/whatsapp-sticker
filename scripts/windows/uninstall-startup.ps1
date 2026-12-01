#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$TaskName = 'WhatsApp Sticker Bot'
)

$ErrorActionPreference = 'Stop'

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($null -eq $task) {
    Write-Host "Task '$TaskName' is not registered."
    return
}

$stop = Join-Path $PSScriptRoot 'stop-startup.ps1'
if (Test-Path -LiteralPath $stop) {
    & $stop -TaskName $TaskName
}
else {
    if ($task.State -eq 'Running') {
        Stop-ScheduledTask -TaskName $TaskName
        Start-Sleep -Seconds 3
    }
}

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Host "Removed task '$TaskName'." -ForegroundColor Green
Write-Host 'Data, WhatsApp session and logs were left untouched.'
