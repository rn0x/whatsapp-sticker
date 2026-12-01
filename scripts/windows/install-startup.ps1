#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$TaskName = 'WhatsApp Sticker Bot',

    [ValidateRange(0, 600)]
    [int]$DelaySeconds = 30
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$vbs = Join-Path $PSScriptRoot 'run-bot.vbs'
$cmd = Join-Path $PSScriptRoot 'run-bot.cmd'

foreach ($path in @($vbs, $cmd)) {
    if (-not (Test-Path -LiteralPath $path)) {
        throw "Missing launcher: $path"
    }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js was not found in PATH. Install Node.js 22+ or add it to PATH.'
}

if (-not (Test-Path -LiteralPath (Join-Path $root '.env'))) {
    throw "No .env found in $root. Copy .env.example to .env and configure it first."
}

if (-not (Test-Path -LiteralPath (Join-Path $root 'node_modules'))) {
    throw "node_modules is missing in $root. Run 'npm ci' first."
}

New-Item -ItemType Directory -Force -Path (Join-Path $root 'logs') | Out-Null

$userId = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$trigger.Delay = "PT${DelaySeconds}S"
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description 'Runs the WhatsApp sticker bot hidden at user logon.' `
    -Force | Out-Null

$status = Join-Path $PSScriptRoot 'status-startup.ps1'
$stop = Join-Path $PSScriptRoot 'stop-startup.ps1'
$remove = Join-Path $PSScriptRoot 'uninstall-startup.ps1'

Write-Host "Registered task '$TaskName' for $userId." -ForegroundColor Green
Write-Host "Starts $DelaySeconds seconds after logon, with no console window."
Write-Host "Start now:  Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Stop:       & '$stop'"
Write-Host "Status:     & '$status'"
Write-Host "Remove:     & '$remove'"
